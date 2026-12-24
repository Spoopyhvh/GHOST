#include "Model.hpp"
namespace ghost {
void pe(Image &m) {
  auto r = m.file;
  U p = r.num(60, 4);
  require(r.num(p, 4) == 0x4550, "bad PE signature");
  U machine = r.num(p + 4, 2), count = r.num(p + 6, 2), len = r.num(p + 20, 2);
  m.arch = machine == 0x8664   ? "x86_64"
           : machine == 0x14c  ? "x86"
           : machine == 0xaa64 ? "arm64"
                               : "unknown";
  Reader h{r.range(p + 24, len)};
  U magic = h.num(0, 2);
  require(magic == 0x10b || magic == 0x20b, "invalid PE optional header");
  bool wide = magic == 0x20b;
  m.format = wide ? "PE32+" : "PE32";
  m.base = h.num(wide ? 24 : 28, wide ? 8 : 4);
  U rv = h.num(16, 4);
  require(rv <= UINT64_MAX - m.base, "PE address overflow");
  m.entry = m.base + rv;
  m.hasEntry = rv != 0;
  U table = p + 24 + len;
  r.range(table, count * 40);
  for (U i = 0; i < count; i++) {
    U s = table + i * 40, flags = r.num(s + 36, 4), va = r.num(s + 12, 4),
      fs = r.num(s + 16, 4);
    require(va <= UINT64_MAX - m.base, "PE section overflow");
    U vs = r.num(s + 8, 4);
    if (fs) r.range(r.num(s + 20, 4), fs);
    m.section({r.name(s, 8), "", m.base + va, vs ? vs : fs, r.num(s + 20, 4),
               std::min(fs, vs ? vs : fs), bool(flags & 0x20000000),
               unsigned(((flags >> 30) & 1) | ((flags >> 30) & 2) |
                        ((flags >> 27) & 4))});
  }
  // Resolve directory RVAs inside a single file-backed interval.
  std::map<U, const Section *> mapped;
  for (auto &s : m.sections)
    if (s.fileSize) {
      auto [it, ok] = mapped.emplace(s.va - m.base, &s);
      require(ok, "overlapping PE section addresses");
    }
  // Virtual sections also reserve their zero-filled tails. Sorting by start
  // makes adjacency legal while detecting intersections independent of table order.
  Vec<const Section *> occupied;
  for (const auto &section : m.sections)
    if (section.size) occupied.push_back(&section);
  std::sort(occupied.begin(), occupied.end(),
            [](const auto *a, const auto *b) { return a->va < b->va; });
  for (size_t i = 1; i < occupied.size(); ++i)
    require(occupied[i]->va - occupied[i - 1]->va >= occupied[i - 1]->size,
            "overlapping PE virtual sections");
  auto region = [&](U rva) {
    auto i = mapped.upper_bound(rva);
    require(i != mapped.begin(), "unmapped PE directory RVA");
    auto &s = *std::prev(i)->second;
    U delta = rva - (s.va - m.base);
    require(delta < s.fileSize, "PE directory outside file data");
    return Reader{r.range(s.offset + delta, s.fileSize - delta)};
  };
  U dirs = wide ? 112 : 96, available = h.num(dirs - 4, 4);
  require(available <= (len - dirs) / 8, "truncated PE directory array");
  auto directory = [&](U index) {
    if (index >= available)
      return Reader{};
    U rva = h.num(dirs + index * 8, 4), size = h.num(dirs + index * 8 + 4, 4);
    return rva && size ? Reader{region(rva).range(0, size)} : Reader{};
  };
  auto imports = directory(1);
  for (U pos = 0; pos < imports.data.size(); pos += 20) {
    imports.range(pos, 20);
    U lookup = imports.num(pos, 4), name = imports.num(pos + 12, 4),
      iat = imports.num(pos + 16, 4);
    if (!lookup && !name && !iat)
      break;
    require(m.libraries.size() < 4096, "PE library count limit");
    auto label = region(name);
    m.libraries.push_back(label.name(0, label.data.size()));
    auto items = region(lookup ? lookup : iat);
    unsigned word = wide ? 8 : 4;
    for (U off = 0;; off += word) {
      U val = items.num(off, word);
      if (!val)
        break;
      require(m.symbols.size() < 100000, "PE import limit");
      Str sym;
      std::optional<U> nameVA;
      if (val & (U(1) << (word * 8 - 1)))
        sym = "#" + std::to_string(val & 65535);
      else {
        auto d = region(val);
        d.range(0, 2);
        sym = d.name(2, d.data.size() - 2);
        nameVA = m.base + val + 2;
      }
      m.importSlots[m.base + iat + off] = m.libraries.back() + "!" + sym;
      m.symbols.push_back({m.libraries.back() + "!" + sym, "import", 0, Symbol::Code::excluded, nameVA});
    }
  }
  auto exports = directory(0);
  if (!exports.data.empty()) {
    U count = exports.num(20, 4), named = exports.num(24, 4);
    require(count <= 100000 && named <= count &&
                named <= 100000 - m.symbols.size(),
            "PE export count limit");
    if (named) {
      auto addresses = region(exports.num(28, 4)),
           names = region(exports.num(32, 4)), ord = region(exports.num(36, 4));
      for (U i = 0; i < named; i++) {
        U index = ord.num(i * 2, 2);
        require(index < count, "PE export ordinal out of range");
        U va = addresses.num(index * 4, 4);
        require(va <= UINT64_MAX - m.base, "PE export overflow");
        auto name = region(names.num(i * 4, 4));
        m.symbols.push_back(
            {name.name(0, name.data.size()), "export", va + m.base});
      }
    }
  }
  // The x64 exception directory lists every function that uses the stack.
  if (machine == 0x8664)
    try {
      auto table = directory(3);
      for (U pos = 0; pos + 12 <= table.data.size() && m.unwind.size() < 100000; pos += 12) {
        const U start = table.num(pos, 4), end = table.num(pos + 4, 4), info = table.num(pos + 8, 4);
        if (!start || end <= start) break;
        UnwindRange range{m.base + start, m.base + end, "PE exception directory"};
        // A chained record continues another function.
        range.functionStart = !(info & 1) && !((region(info).num(0, 1) >> 3) & 4);
        m.unwind.push_back(std::move(range));
      }
    } catch (const std::exception &) {
      m.unwind.clear();
    }
  auto fixups = directory(5);
  for (U pos = 0; pos < fixups.data.size();) {
    U page = fixups.num(pos, 4), size = fixups.num(pos + 4, 4);
    require(size >= 8 && !(size & 1), "invalid base relocation size");
    fixups.range(pos, size);
    for (U j = 8; j < size; j += 2) {
      U item = fixups.num(pos + j, 2);
      if (!(item >> 12))
        continue;
      require(m.relocations.size() < 65536, "PE relocation count limit");
      m.relocations.push_back({".reloc", page + (item & 4095), item >> 12});
    }
    pos += size;
  }
}
} // namespace ghost
