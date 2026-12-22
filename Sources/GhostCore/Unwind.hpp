#pragma once
#include "Model.hpp"
// Function ranges and stack layout recorded by the compiler: Mach-O compact
// unwind, DWARF .eh_frame and the PE exception directory. This is evidence to
// check the engine against. A damaged table is dropped, never fatal.
namespace ghost::unwind {
constexpr size_t rangeLimit = 100000;
inline Reader sectionData(const Image &m, const Section &s) {
  return Reader{m.file.range(s.offset, s.fileSize), m.file.big};
}
inline void compact(Image &m, const Section &section) {
  const auto r = sectionData(m, section);
  auto word = [&](U off) { return r.num(off, 4); };
  auto half = [&](U off) { return r.num(off, 2); };
  if (word(0) != 1) return;
  const U commons = word(4), commonCount = word(8), index = word(20), indexCount = word(24);
  const bool arm = m.arch == "arm64";
  auto add = [&](U offset, U encoding) {
    if (m.unwind.size() >= rangeLimit) throw std::runtime_error("unwind range limit");
    UnwindRange range{m.base + offset, 0, "compact unwind"};
    // Bit 31 marks a range that starts inside a function. An entry without an
    // encoding covers everything the compiler said nothing about, even padding.
    range.functionStart = encoding && !(encoding & 0x80000000);
    const U mode = (encoding >> 24) & 15;
    auto row = [&](Str reg, int64_t cfa) { range.rows.push_back({range.start, reg, cfa}); };
    if (arm) {
      if (mode == 2) row("sp", ((encoding >> 12) & 0xfff) * 16);
      if (mode == 4) row("x29", 16);
    } else if (mode == 1)
      row("rbp", 16);
    else if (mode == 2)
      row("rsp", ((encoding >> 16) & 0xff) * 8);
    else if (mode == 3)
      // The size is the immediate of the SUB in the prologue.
      for (const auto &s : m.sections)
        if (const U at = range.start + ((encoding >> 16) & 0xff);
            s.exec && at >= s.va && at - s.va + 4 <= s.fileSize)
          row("rsp", m.file.num(s.offset + (at - s.va), 4) + ((encoding >> 13) & 7) * 8);
    range.dwarf = mode == (arm ? 3 : 4);
    m.unwind.push_back(std::move(range));
  };
  for (U i = 0; i + 1 < indexCount; i++) {
    const U first = word(index + 12 * i), page = word(index + 12 * i + 4);
    if (!page) continue;
    const U kind = word(page), entries = page + half(page + 4), count = half(page + 6);
    if (kind == 2)
      for (U k = 0; k < count; k++)
        add(word(entries + 8 * k), word(entries + 8 * k + 4));
    else if (kind == 3) {
      const U local = page + half(page + 8);
      for (U k = 0; k < count; k++) {
        const U entry = word(entries + 4 * k), code = entry >> 24;
        add(first + (entry & 0xffffff),
            code < commonCount ? word(commons + 4 * code) : word(local + 4 * (code - commonCount)));
      }
    }
  }
  std::sort(m.unwind.begin(), m.unwind.end(), [](auto &a, auto &b) { return a.start < b.start; });
  const U end = indexCount ? m.base + word(index + 12 * (indexCount - 1)) : 0;
  for (size_t i = 0; i < m.unwind.size(); i++)
    m.unwind[i].end = i + 1 < m.unwind.size() ? m.unwind[i + 1].start : end;
}
// Only the canonical frame address is tracked. Expressions make it unknown.
inline Vec<UnwindRange> dwarf(const Image &m, const Section &section) {
  const auto r = sectionData(m, section);
  const bool arm = m.arch == "arm64";
  struct Cursor {
    const Reader &r;
    U at;
    U fixed(unsigned n) { U v = r.num(at, n); at += n; return v; }
    U uleb() {
      U v = 0;
      for (unsigned shift = 0;; shift += 7) {
        const U b = fixed(1);
        require(shift < 63, "unwind number");
        v |= (b & 127) << shift;
        if (!(b & 128)) return v;
      }
    }
    int64_t sleb() {
      int64_t v = 0;
      for (unsigned shift = 0;;) {
        const U b = fixed(1);
        require(shift < 56, "unwind number");
        v |= int64_t(b & 127) << shift;
        shift += 7;
        if (!(b & 128)) return b & 64 ? v - (int64_t{1} << shift) : v;
      }
    }
  };
  auto pointer = [&](Cursor &c, U encoding) -> std::optional<U> {
    const U place = section.va + c.at;
    U v = 0;
    switch (encoding & 15) {
    case 0: case 4: case 12: v = c.fixed(8); break;
    case 2: v = c.fixed(2); break;
    case 3: v = c.fixed(4); break;
    case 10: v = U(int64_t(int16_t(c.fixed(2)))); break;
    case 11: v = U(int64_t(int32_t(c.fixed(4)))); break;
    default: return {};
    }
    if ((encoding & 0x70) == 0x10) v += place;
    else if (encoding & 0x70) return {};
    return encoding & 0x80 ? std::nullopt : std::optional<U>(v);
  };
  struct State { U reg = ~U{0}; int64_t offset = 0; bool known = false; };
  struct Common { U encoding = 0; U align = 1; int64_t dataAlign = 1; bool augmented = false; State state; bool usable = false; };
  auto execute = [&](U begin, U end, State state, const Common &cie, U pc, auto emit) {
    Vec<State> saved;
    const State initial = state;
    for (Cursor c{r, begin}; c.at < end;) {
      const U op = c.fixed(1), low = op & 63;
      auto advance = [&](U by) { emit(pc, state); pc += by * cie.align; };
      if (op >> 6 == 1) advance(low);
      else if (op >> 6 == 2) c.uleb();
      else if (op >> 6 == 3) {}
      else switch (op) {
        case 0: break;
        case 1: { const auto to = pointer(c, cie.encoding); require(to.has_value(), "unwind location"); emit(pc, state); pc = *to; break; }
        case 2: advance(c.fixed(1)); break;
        case 3: advance(c.fixed(2)); break;
        case 4: advance(c.fixed(4)); break;
        case 5: case 9: case 0x14: c.uleb(); c.uleb(); break;
        case 6: case 7: case 8: case 0x2e: c.uleb(); break;
        case 0x0a: require(saved.size() < 64, "unwind state depth"); saved.push_back(state); break;
        case 0x0b: require(!saved.empty(), "unwind state"); state = saved.back(); saved.pop_back(); break;
        case 0x0c: state.reg = c.uleb(); state.offset = c.uleb(); state.known = true; break;
        case 0x0d: state.reg = c.uleb(); break;
        case 0x0e: state.offset = c.uleb(); break;
        case 0x0f: { const U n = c.uleb(); r.range(c.at, n); c.at += n; state.known = false; break; }
        case 0x10: case 0x16: { c.uleb(); const U n = c.uleb(); r.range(c.at, n); c.at += n; break; }
        case 0x11: case 0x15: c.uleb(); c.sleb(); break;
        case 0x12: state.reg = c.uleb(); state.offset = c.sleb() * cie.dataAlign; state.known = true; break;
        case 0x13: state.offset = c.sleb() * cie.dataAlign; break;
        case 0x2d: break; // AArch64: toggles return address signing
        default: throw std::runtime_error("unwind operation");
      }
    }
    emit(pc, state);
    (void)initial;
    return state;
  };
  Vec<UnwindRange> out;
  std::map<U, Common> commons;
  for (U at = 0; at + 4 <= r.data.size();) {
    Cursor c{r, at};
    const U start = at;
    U length = c.fixed(4);
    if (!length) { at += 4; continue; }
    if (length == 0xffffffff) length = c.fixed(8);
    r.range(c.at, length);
    const U body = c.at, end = body + length, id = c.fixed(4);
    at = end;
    if (!id) {
      Common cie;
      const U version = c.fixed(1);
      Str text;
      for (U ch; (ch = c.fixed(1));) text += char(ch);
      cie.align = c.uleb();
      cie.dataAlign = c.sleb();
      version == 1 ? c.fixed(1) : c.uleb();
      cie.usable = text.empty() || text[0] == 'z';
      if (cie.usable && !text.empty()) {
        cie.augmented = true;
        const U size = c.uleb(), program = c.at + size;
        for (char ch : text.substr(1))
          if (ch == 'R') cie.encoding = c.fixed(1);
          else if (ch == 'L') c.fixed(1);
          else if (ch == 'P') { const U e = c.fixed(1); pointer(c, e & 0x7f); }
          else if (ch != 'S' && ch != 'B') cie.usable = false;
        c.at = program;
      }
      if (cie.usable) cie.state = execute(c.at, end, {}, cie, 0, [](U, const State &) {});
      commons[start] = cie;
      continue;
    }
    require(id <= body, "unwind parent");
    const auto parent = commons.find(body - id);
    if (parent == commons.end() || !parent->second.usable) continue;
    const auto &cie = parent->second;
    const auto low = pointer(c, cie.encoding), size = pointer(c, cie.encoding & 15);
    if (!low || !size || !*size || *size > UINT64_MAX - *low) continue;
    if (cie.augmented) { const U n = c.uleb(); r.range(c.at, n); c.at += n; }
    require(out.size() < rangeLimit, "unwind range limit");
    UnwindRange range{*low, *low + *size, "DWARF unwind"};
    execute(c.at, end, cie.state, cie, *low, [&](U pc, const State &s) {
      const Str reg = !s.known ? "" : arm ? (s.reg == 31 ? "sp" : s.reg == 29 ? "x29" : "")
                                         : (s.reg == 7 ? "rsp" : s.reg == 6 ? "rbp" : "");
      if (!range.rows.empty() && range.rows.back().pc == pc) range.rows.pop_back();
      range.rows.push_back({pc, reg, s.offset});
    });
    out.push_back(std::move(range));
  }
  return out;
}
inline void load(Image &m) {
  if ((m.arch != "arm64" && m.arch != "x86_64") || m.relocatable) return;
  for (const auto &s : m.sections)
    if (s.name == "__unwind_info" && s.segment == "__TEXT") {
      try { compact(m, s); } catch (const std::exception &) { m.unwind.clear(); }
      break;
    }
  for (const auto &s : m.sections)
    if (s.name == ".eh_frame" || (s.name == "__eh_frame" && s.segment == "__TEXT")) {
      Vec<UnwindRange> found;
      try { found = dwarf(m, s); } catch (const std::exception &) { found.clear(); }
      if (m.unwind.empty()) {
        m.unwind = std::move(found);
      } else // Compact entries name the functions that need the DWARF rows.
        for (auto &detail : found)
          for (auto it = std::lower_bound(m.unwind.begin(), m.unwind.end(), detail.start,
                                          [](const auto &a, U v) { return a.start < v; });
               it != m.unwind.end() && it->start == detail.start; ++it)
            if (it->dwarf) it->rows = detail.rows, it->end = std::min(it->end, detail.end);
      break;
    }
  std::sort(m.unwind.begin(), m.unwind.end(), [](auto &a, auto &b) { return a.start < b.start; });
}
// Where the compiler says a register is, measured from the stack pointer at
// function entry. Valid at calls, where every format must be able to unwind.
struct Expected { Str reg; int64_t offset; Str source; };
inline std::optional<Expected> atCall(const Image &m, U pc) {
  auto it = std::upper_bound(m.unwind.begin(), m.unwind.end(), pc,
                             [](U v, const UnwindRange &r) { return v < r.start; });
  if (it == m.unwind.begin() || pc >= (--it)->end) return {};
  const UnwindRange::Row *found = nullptr;
  for (const auto &row : it->rows)
    if (row.pc <= pc) found = &row;
  if (!found || found->reg.empty()) return {};
  // The caller's pointer: 8 above RSP at entry on x86-64, equal to SP on A64.
  return Expected{found->reg, (m.arch == "arm64" ? 0 : 8) - found->cfa, it->source};
}
} // namespace ghost::unwind
