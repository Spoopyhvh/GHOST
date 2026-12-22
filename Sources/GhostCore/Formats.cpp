#include "Unwind.hpp"
#include <mach-o/fat.h>
#include <mach-o/loader.h>
namespace ghost {
static Str cpu(U n) {
  return n == 0x100000c   ? "arm64"
         : n == 0x1000007 ? "x86_64"
         : n == 7         ? "x86"
                          : "unknown";
}
// A zero starts-in-segment entry means dyld has no chained pointers to fix
// anywhere in this segment. Unknown or truncated tables provide no evidence.
static bool segmentWithoutChains(Reader payload, size_t segment, size_t count) {
  if (payload.data.size() < 28 || payload.num(0, 4) != 0) return false;
  U starts = payload.num(4, 4);
  if (starts < 28 || starts > payload.data.size() ||
      payload.data.size() - starts < 4 + 4 * count ||
      payload.num(starts, 4) != count) return false;
  return payload.num(starts + 4 + 4 * segment, 4) == 0;
}
static void macho(Image &m) {
  auto r = m.file;
  auto n = [&](U off) { return r.num(off, 4); };
  m.format = "Mach-O 64";
  m.arch = cpu(n(4));
  U count = n(16), length = n(20);
  r.range(32, length);
  require(count <= 65536, "load command count limit");
  U off = 32, sym = 0, entryOff = 0, starts = 0, indirect = 0, indirectCount = 0;
  U tables = 0, tablesSize = 0;
  m.relocatable = n(12) == MH_OBJECT;
  struct Pointers { U va, size, first, step; bool stubs; };
  Vec<Pointers> pointers;
  struct Fixup { U va, symbol; };
  Vec<Fixup> external;
  bool main = false;
  bool linked = n(12) == MH_EXECUTE || n(12) == MH_DYLIB;
  std::optional<Reader> chains;
  Vec<std::pair<size_t, size_t>> constantSections;
  for (U i = 0; i < count; i++) {
    require(off + 8 <= 32 + length, "missing load command");
    U cmd = n(off), len = n(off + 4);
    require(len >= 8 && len <= 32 + length - off, "invalid load command size");
    Reader c{r.range(off, len), r.big};
    if (cmd == LC_SEGMENT_64) {
      U va = c.num(24, 8), fo = c.num(40, 8), fs = c.num(48, 8),
        perms = c.num(60, 4), ns = c.num(64, 4);
      r.range(fo, fs);
      c.range(72, ns * 80);
      require(m.segments.size() < 4096, "segment count limit");
      m.segments.push_back({c.name(8, 16), "", va, c.num(32, 8), fo, fs,
                            bool(perms & 4), unsigned(perms)});
      if (c.name(8, 16) == "__TEXT")
        m.base = va;
      for (U j = 0; j < ns; j++) {
        U p = 72 + j * 80, flags = c.num(p + 64, 4), type = flags & 255;
        U size = c.num(p + 40, 8), offset = c.num(p + 48, 4);
        U ro = c.num(p + 56, 4), nr = c.num(p + 60, 4);
        require(nr <= 65536 - m.relocations.size(), "relocation limit");
        r.range(ro, nr * 8);
        for (U k = 0; k < nr; k++)
          m.relocations.push_back(
              {c.name(p, 16), r.num(ro + 8 * k, 4), r.num(ro + 8 * k + 4, 4)});
        if (n(12) == MH_OBJECT)
          for (U k = 0; k < nr; k++) {
            U rel = r.num(ro + 8 * k, 4);
            if (rel < size)
              m.pendingFixups.insert(m.sliceOffset + offset + rel);
            // r_extern: the low 24 bits index the symbol table.
            const U info = r.num(ro + 8 * k + 4, 4);
            if (rel < size && (info & 0x08000000))
              external.push_back({c.num(p + 32, 8) + rel, info & 0xffffff});
          }
        if (type == S_SYMBOL_STUBS || type == S_NON_LAZY_SYMBOL_POINTERS ||
            type == S_LAZY_SYMBOL_POINTERS)
          pointers.push_back({c.num(p + 32, 8), size, c.num(p + 68, 4),
                              type == S_SYMBOL_STUBS ? c.num(p + 72, 4) : 8, type == S_SYMBOL_STUBS});
        bool zero = type == 1 || type == 12 || type == 18;
        m.section({c.name(p, 16), c.name(p + 16, 16), c.num(p + 32, 8), size,
                   offset, zero ? 0 : size, bool(flags & 0x80000400),
                   unsigned(perms), type == S_16BYTE_LITERALS});
        const auto &section = m.sections.back();
        if (linked && section.name == "__const" && section.segment == "__TEXT" &&
            m.segments.back().name == "__TEXT" && (perms & 3) == 1 &&
            type == S_REGULAR && !section.exec && !nr && section.va >= va &&
            section.offset >= fo && section.va - va == section.offset - fo &&
            section.offset - fo <= fs && size <= fs - (section.offset - fo))
          constantSections.emplace_back(m.sections.size()-1, m.segments.size()-1);
      }
    } else if (cmd == LC_DYLD_INFO || cmd == LC_DYLD_INFO_ONLY) {
      // Rebase and bind opcode streams require a separate decoder.
      if (c.num(12,4) || c.num(20,4) || c.num(28,4) || c.num(36,4)) linked = false;
    } else if (cmd == LC_DYSYMTAB) {
      if (c.num(68,4) || c.num(76,4)) linked = false;
      indirect = c.num(56, 4);
      indirectCount = c.num(60, 4);
    } else if (cmd == LC_DATA_IN_CODE) {
      tables = c.num(8, 4);
      tablesSize = c.num(12, 4);
    } else if (cmd == LC_UUID) {
      const char *digits = "0123456789abcdef";
      auto bytes = c.range(8, 16);
      m.uuid.clear();
      for (size_t j = 0; j < 16; j++) {
        if (j == 4 || j == 6 || j == 8 || j == 10)
          m.uuid += "-";
        m.uuid += digits[bytes[j] >> 4];
        m.uuid += digits[bytes[j] & 15];
      }
    } else if (cmd == LC_SYMTAB) {
      c.range(0, 24);
      sym = off;
    } else if (cmd == LC_MAIN) {
      entryOff = c.num(8, 8);
      main = true;
    } else if (cmd == LC_FUNCTION_STARTS || cmd == LC_DYLD_CHAINED_FIXUPS ||
               cmd == LC_DYLD_EXPORTS_TRIE) {
      c.range(0, 16);
      U payloadOffset = c.num(8, 4), payloadSize = c.num(12, 4);
      r.range(payloadOffset, payloadSize);
      if (m.metadataCommands.size() < 32) {
        auto name = cmd == LC_FUNCTION_STARTS       ? "LC_FUNCTION_STARTS"
                    : cmd == LC_DYLD_CHAINED_FIXUPS ? "LC_DYLD_CHAINED_FIXUPS"
                                                    : "LC_DYLD_EXPORTS_TRIE";
        m.metadataCommands.push_back({name, payloadOffset, payloadSize});
      } else {
        m.metadataCommandsTruncated = true;
      }
      if (cmd == LC_DYLD_CHAINED_FIXUPS) {
        if (chains) linked = false;
        chains = Reader{r.range(payloadOffset, payloadSize), r.big};
      }
      if (cmd == LC_FUNCTION_STARTS)
        starts = off;
    } else if (cmd == LC_LOAD_DYLIB || cmd == LC_LOAD_WEAK_DYLIB ||
               cmd == LC_REEXPORT_DYLIB) {
      U s = c.num(8, 4);
      require(s < len, "invalid dylib name");
      m.libraries.push_back(c.name(s, len - s));
    }
    off += len;
  }
  require(off == 32 + length, "load command size mismatch");
  if (linked)
    for (auto [section, segment] : constantSections)
      m.sections[section].linkedConstant = !chains ||
          segmentWithoutChains(*chains, segment, m.segments.size());
  if (main)
    for (auto &s : m.sections)
      if (entryOff >= s.offset && entryOff - s.offset < s.fileSize) {
        m.entry = s.va + (entryOff - s.offset);
        m.hasEntry = true;
        break;
      }
  if (sym) {
    U table = n(sym + 8), count = n(sym + 12), strings = n(sym + 16),
      size = n(sym + 20);
    require(count <= 100000, "symbol count limit");
    r.range(table, count * 16);
    r.range(strings, size);
    for (U i = 0; i < count; i++) {
      U p = table + i * 16, idx = n(p), type = r.num(p + 4, 1),
        va = r.num(p + 8, 8);
      if (type & 0xe0 || !idx)
        continue;
      require(idx < size, "invalid symbol name offset");
      Str name = r.name(strings + idx, size - idx);
      Str kind = (type & 14) == 0                  ? "import"
                 : (type & 14) == 14 && (type & 1) ? "export"
                                                   : "local";
      auto code = Symbol::Code::excluded;
      U sectionIndex = r.num(p + 5, 1);
      if ((type & 14) == 14 && sectionIndex &&
          sectionIndex <= m.sections.size()) {
        const auto &owner = m.sections[sectionIndex - 1];
        if (owner.exec && va >= owner.va && va - owner.va < owner.fileSize)
          code = Symbol::Code::candidate;
      }
      m.symbols.push_back({name, kind, va, code});
    }
    // Optional evidence: an entry that does not resolve exactly is skipped.
    auto import = [&](U i) -> Str {
      if (i >= count) return {};
      const U p = table + i * 16, idx = n(p), type = r.num(p + 4, 1);
      return (type & 0xee) || !idx || idx >= size ? Str{} : r.name(strings + idx, size - idx);
    };
    for (const auto &fixup : external)
      if (auto name = import(fixup.symbol); !name.empty())
        m.importCalls[fixup.va] = name;
    if (indirectCount <= 100000 && indirect <= r.data.size() && indirectCount * 4 <= r.data.size() - indirect)
      for (const auto &s : pointers)
        for (U i = 0; s.step && i < s.size / s.step && s.first + i < indirectCount; i++)
          if (auto name = import(n(indirect + 4 * (s.first + i))); !name.empty())
            (s.stubs ? m.importStubs : m.importSlots)[s.va + i * s.step] = name;
  }
  // File offset, length, kind. An entry outside a code section, or overlapping
  // another one, is ignored. Object files use other offsets.
  if (!m.relocatable && tablesSize <= r.data.size() && tables <= r.data.size() - tablesSize)
    for (U at = tables; at + 8 <= tables + tablesSize && m.dataInCode.size() < 100000; at += 8) {
      const U from = n(at), bytes = r.num(at + 4, 2), step = m.arch == "arm64" ? 4 : 1;
      for (const auto &s : m.sections)
        if (s.exec && bytes && from >= s.offset && from - s.offset < s.fileSize &&
            bytes <= s.fileSize - (from - s.offset) && (from - s.offset) % step == 0 && bytes % step == 0) {
          const U va = s.va + (from - s.offset);
          const auto next = m.dataInCode.lower_bound(va);
          if ((next == m.dataInCode.end() || next->first >= va + bytes) &&
              (next == m.dataInCode.begin() || std::prev(next)->second <= va))
            m.dataInCode.emplace(va, va + bytes);
          break;
        }
    }
  if (starts) {
    auto data = r.range(n(starts + 8), n(starts + 12));
    U va = m.base, delta = 0;
    unsigned shift = 0;
    for (auto b : data) {
      require(shift < 64 && (shift != 63 || (b & 127) <= 1),
              "invalid function start");
      delta |= U(b & 127) << shift;
      if (b & 128) {
        shift += 7;
        continue;
      }
      if (!delta)
        break;
      require(delta <= UINT64_MAX - va && m.starts.size() < 100000,
              "function starts limit");
      va += delta;
      m.starts[va] = "LC_FUNCTION_STARTS";
      shift = 0;
      delta = 0;
    }
    require(shift == 0, "truncated ULEB");
  }
}
static void elf(Image &m) {
  auto &r = m.file;
  require(r.num(4, 1) == 2, "expected ELF64");
  auto order = r.num(5, 1);
  require(order == 1 || order == 2, "invalid ELF byte order");
  r.big = order == 2;
  m.format = "ELF64";
  const bool relocatable = r.num(16, 2) == 1;
  m.relocatable = relocatable;
  auto machine = r.num(18, 2);
  m.arch = machine == 183   ? "arm64"
           : machine == 62  ? "x86_64"
           : machine == 243 ? "riscv64"
                            : "unknown";
  m.entry = r.num(24, 8);
  m.hasEntry = m.entry != 0;
  U table = r.num(40, 8), stride = r.num(58, 2), count = r.num(60, 2),
    idx = r.num(62, 2);
  require(count && count <= 4096 && stride >= 64 && idx < count,
          "unsupported ELF section table");
  r.range(table, stride * count);
  U ph = r.num(32, 8), phsize = r.num(54, 2), phcount = r.num(56, 2);
  require(phcount <= 4096 && (!phcount || phsize >= 56),
          "invalid program header table");
  r.range(ph, phsize * phcount);
  for (U i = 0; i < phcount; i++) {
    U p = ph + i * phsize, flags = r.num(p + 4, 4), fo = r.num(p + 8, 8),
      fs = r.num(p + 32, 8);
    r.range(fo, fs);
    m.segments.push_back(
        {"PH_" + std::to_string(r.num(p, 4)), "", r.num(p + 16, 8),
         r.num(p + 40, 8), fo, fs, bool(flags & 1),
         unsigned(((flags & 4) >> 2) | (flags & 2) | ((flags & 1) << 2))});
  }
  U names = table + idx * stride, base = r.num(names + 24, 8),
    size = r.num(names + 32, 8);
  r.range(base, size);
  for (U i = 0; i < count; i++) {
    U p = table + i * stride, s = r.num(p, 4), flags = r.num(p + 8, 8),
      bytes = r.num(p + 32, 8);
    require(s < size, "invalid section name");
    U type = r.num(p + 4, 4);
    if (type == 2 || type == 11 || type == 6) {
      U link = r.num(p + 40, 4), step = r.num(p + 56, 8), fo = r.num(p + 24, 8);
      require(link < count && step >= (type == 6 ? 16 : 24) &&
                  bytes % step == 0,
              "invalid ELF symbol or dynamic table");
      r.range(fo, bytes);
      U sp = table + link * stride, st = r.num(sp + 24, 8),
        ss = r.num(sp + 32, 8);
      r.range(st, ss);
      require(bytes / step <= 100000 - m.symbols.size() &&
                  m.libraries.size() < 4096,
              "ELF table limit");
      for (U j = 0; j < bytes / step; j++) {
        U record = fo + j * step;
        if (type == 6 && r.num(record, 8) != 1)
          continue;
        U name = type == 6 ? r.num(record + 8, 8) : r.num(record, 4);
        if (!name)
          continue;
        require(name < ss, "invalid ELF name");
        Str label = r.name(st + name, ss - name);
        if (type == 6) {
          require(m.libraries.size() < 4096, "dependency limit");
          m.libraries.push_back(label);
          continue;
        }
        U info = r.num(record + 4, 1), index = r.num(record + 6, 2),
          va = r.num(record + 8, 8);
        auto code = Symbol::Code::excluded;
        if (index && index < count) {
          U owner = table + index * stride;
          U start = r.num(owner + 16, 8), length = r.num(owner + 32, 8);
          if (relocatable) {
            // ET_REL values are offsets within the symbol's own section.
            require(va <= UINT64_MAX - start, "ELF symbol address overflow");
            va += start;
          }
          if ((r.num(owner + 8, 8) & 4) && va >= start && va - start < length) {
            if ((info & 15) == 2) {
              code = Symbol::Code::function;
              m.starts.emplace(va, "ELF STT_FUNC");
            } else if ((info & 15) == 0 && (info >> 4) != 0) {
              code = Symbol::Code::candidate;
            }
          }
        }
        m.symbols.push_back({label,
                             index == 0    ? "import"
                             : (info >> 4) ? "export"
                                           : "local",
                             va, code});
      }
    }
    if (type == 4 || type == 9) {
      U step = r.num(p + 56, 8), fo = r.num(p + 24, 8);
      require(step >= (type == 4 ? 24 : 16) && bytes % step == 0 &&
                  bytes / step <= 65536 - m.relocations.size(),
              "invalid ELF relocation table");
      r.range(fo, bytes);
      if (relocatable) {
        U dest = r.num(p + 44, 4);
        require(dest < count, "invalid ELF relocation section");
        U header = table + dest * stride, offset = r.num(header + 24, 8),
          len = r.num(header + 32, 8);
        if (r.num(header + 4, 4) != 8) {
          r.range(offset, len);
          for (U j = 0; j < bytes / step; j++) {
            U rel = r.num(fo + j * step, 8);
            if (rel < len)
              m.pendingFixups.insert(m.sliceOffset + offset + rel);
          }
        }
      }
      // Names of undefined symbols that a relocation points at.
      if (type == 4 && (!relocatable || (r.num(table + r.num(p + 44, 4) * stride + 8, 8) & 4))) {
        const U link = r.num(p + 40, 4), linked = table + link * stride;
        const U target = relocatable ? table + r.num(p + 44, 4) * stride : 0;
        if (link < count && (r.num(linked + 4, 4) == 2 || r.num(linked + 4, 4) == 11)) {
          const U symbols = r.num(linked + 24, 8), total = r.num(linked + 32, 8) / 24;
          const U textual = r.num(linked + 40, 4);
          if (textual < count && symbols <= r.data.size() && total <= (r.data.size() - symbols) / 24) {
            const U strings = r.num(table + textual * stride + 24, 8), limit = r.num(table + textual * stride + 32, 8);
            for (U j = 0; j < bytes / step; j++) {
              const U s = r.num(fo + j * step + 8, 8) >> 32;
              if (!s || s >= total) continue;
              const U record = symbols + s * 24, label = r.num(record, 4);
              if (r.num(record + 6, 2) || !label || label >= limit || strings > r.data.size() ||
                  limit > r.data.size() - strings) continue;
              (relocatable ? m.importCalls : m.importSlots)[r.num(fo + j * step, 8) +
                  (relocatable ? r.num(target + 16, 8) : 0)] = r.name(strings + label, limit - label);
            }
          }
        }
      }
      for (U j = 0; j < bytes / step; j++)
        m.relocations.push_back({r.name(base + s, size - s),
                                 r.num(fo + j * step, 8),
                                 r.num(fo + j * step + 8, 8)});
    }
    m.section({r.name(base + s, size - s), "", r.num(p + 16, 8), bytes,
               r.num(p + 24, 8), type == 8 ? 0 : bytes, bool(flags & 4),
               unsigned(1 | ((flags & 1) ? 2 : 0) | ((flags & 4) ? 4 : 0))});
  }
}
void pe(Image &);
Image parse(Reader r, Str mode, unsigned slice) {
  Image m{r};
  U magic = r.data.size() >= 4 ? r.num(0, 4) : 0;
  if (mode != "auto") {
    require(slice == 0, "invalid raw slice");
    require(mode == "arm64" || mode == "x86_64" || mode == "x86" ||
                mode == "arm" || mode == "thumb" || mode == "riscv32" ||
                mode == "riscv64",
            "invalid raw architecture");
    m.format = "Raw";
    m.arch = mode;
    m.section({"code", "", 0, r.data.size(), 0, r.data.size(), true, 5});
    m.hasEntry = true;
  } else {
    if (magic == FAT_CIGAM || magic == FAT_CIGAM_64) {
      bool wide = magic == FAT_CIGAM_64;
      r.big = true;
      U count = r.num(4, 4), stride = wide ? 32 : 20;
      require(count <= 128 && slice < count, "invalid FAT slice");
      r.range(8, stride * count);
      for (U i = 0; i < count; i++) {
        U p = 8 + i * stride, off = r.num(p + 8, wide ? 8 : 4),
          size = r.num(p + (wide ? 16 : 12), wide ? 8 : 4);
        auto data = r.range(off, size);
        m.slices.push_back(cpu(r.num(p, 4)));
        if (i == slice) {
          m.file = {data};
          m.sliceOffset = off;
        }
      }
      magic = m.file.num(0, 4);
    } else
      require(slice == 0, "invalid slice index");
    if (magic == MH_MAGIC_64 || magic == MH_CIGAM_64) {
      m.file.big = magic == MH_CIGAM_64;
      macho(m);
    } else if (magic == 0x464c457f)
      elf(m);
    else if ((magic & 65535) == 0x5a4d)
      pe(m);
    else
      throw std::runtime_error(
          "unsupported format; choose a raw architecture explicitly");
  }
  if (m.slices.empty())
    m.slices.push_back(m.arch);
  unwind::load(m);
  return m;
}
} // namespace ghost
