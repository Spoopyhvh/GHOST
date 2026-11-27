#include "Model.hpp"
#include <capstone/capstone.h>
#include <memory>
namespace ghost {
struct Decoder {
  csh handle = 0;
  Decoder(const Image &m) {
    require(!m.file.big || m.arch == "arm64",
            "unsupported instruction byte order");
    auto mode = m.arch == "x86"      ? CS_MODE_32
                : m.arch == "x86_64" ? CS_MODE_64
                : m.file.big         ? CS_MODE_BIG_ENDIAN
                                     : CS_MODE_LITTLE_ENDIAN;
    require(m.arch == "x86" || m.arch == "x86_64" || m.arch == "arm64",
            "unsupported architecture");
    require(cs_open(m.arch == "arm64" ? CS_ARCH_ARM64 : CS_ARCH_X86, mode,
                    &handle) == CS_ERR_OK,
            "decoder initialization failed");
    cs_option(handle, CS_OPT_DETAIL, CS_OPT_ON);
  }
  ~Decoder() { cs_close(&handle); }
};
static Ins normalize(csh h, cs_insn &i, const Image &image, U off) {
  bool arm = image.arch == "arm64";
  static constexpr char digits[] = "0123456789abcdef";
  Ins row{i.address, off, i.size, "", i.mnemonic, i.op_str, "next"};
  for (unsigned j = 0; j < i.size; j++) {
    row.bytes += digits[i.bytes[j] >> 4];
    row.bytes += digits[i.bytes[j] & 15];
  }
  if (row.mnemonic == "ud2" || row.mnemonic == "int3" ||
      row.mnemonic == "hlt" || row.mnemonic == "brk")
    row.flow = "trap";
  else if (cs_insn_group(h, &i, CS_GRP_CALL))
    row.flow = "call";
  else if (cs_insn_group(h, &i, CS_GRP_RET) ||
           cs_insn_group(h, &i, CS_GRP_IRET))
    row.flow = "return";
  else if (cs_insn_group(h, &i, CS_GRP_JUMP)) {
    row.flow =
        (row.mnemonic == "jmp" || row.mnemonic == "b" || row.mnemonic == "br")
            ? "jump"
            : "conditional";
  }
  if (row.flow == "jump" || row.flow == "conditional" || row.flow == "call") {
    if (arm) {
      auto &d = i.detail->arm64;
      row.indirectOperand = (i.id == ARM64_INS_BR || i.id == ARM64_INS_BLR) &&
                            d.op_count == 1 &&
                            d.operands[0].type == ARM64_OP_REG;
      if (d.op_count && d.operands[d.op_count - 1].type == ARM64_OP_IMM) {
        row.direct = true;
        row.target = d.operands[d.op_count - 1].imm;
      }
    } else {
      auto &d = i.detail->x86;
      row.indirectOperand =
          d.op_count == 1 && (d.operands[0].type == X86_OP_MEM ||
                              d.operands[0].type == X86_OP_REG);
      if (d.op_count == 1 && d.operands[0].type == X86_OP_IMM) {
        row.direct = true;
        row.target = d.operands[0].imm;
      }
    }
  }
  cs_regs read, write;
  uint8_t nr = 0, nw = 0;
  if (cs_regs_access(h, &i, read, &nr, write, &nw) == CS_ERR_OK) {
    for (unsigned j = 0; j < nr; j++)
      if (auto name = cs_reg_name(h, read[j]))
        row.reads.emplace_back(name);
    for (unsigned j = 0; j < nw; j++)
      if (auto name = cs_reg_name(h, write[j]))
        row.writes.emplace_back(name);
  }
  // Capstone 5 reports the first source of these flag-setting aliases as a
  // write.
  if (arm && (row.mnemonic == "cmp" || row.mnemonic == "cmn" ||
              row.mnemonic == "tst")) {
    row.writes = {"nzcv"};
    row.reads.clear();
    auto &args = i.detail->arm64;
    for (unsigned j = 0; j < args.op_count; j++)
      if (args.operands[j].type == ARM64_OP_REG)
        if (auto name = cs_reg_name(h, args.operands[j].reg))
          row.reads.emplace_back(name);
  }
  if (arm && (i.id == ARM64_INS_CBZ || i.id == ARM64_INS_CBNZ ||
              i.id == ARM64_INS_TBZ || i.id == ARM64_INS_TBNZ))
    std::erase(row.reads, "nzcv");
  if (arm && (i.id == ARM64_INS_ADR || i.id == ARM64_INS_ADRP)) {
    auto &d = i.detail->arm64;
    if (d.op_count == 2 && d.operands[1].type == ARM64_OP_IMM)
      row.dataRefs.push_back(d.operands[1].imm);
  } else if (!arm) {
    auto &d = i.detail->x86;
    for (unsigned j = 0; j < d.op_count; j++)
      if (d.operands[j].type == X86_OP_MEM &&
          d.operands[j].mem.base == X86_REG_RIP &&
          d.operands[j].mem.index == X86_REG_INVALID)
        row.dataRefs.push_back(i.address + i.size + d.operands[j].mem.disp);
  }
  if (!arm && i.id == X86_INS_LEA) {
    auto &x = i.detail->x86;
    if (x.op_count == 2 && x.operands[0].type == X86_OP_REG &&
        x.operands[1].type == X86_OP_MEM &&
        ((x.operands[0].size == 4 && (x.addr_size == 4 || x.addr_size == 8)) ||
         (image.arch == "x86_64" && x.operands[0].size == 8 &&
          x.addr_size == 8))) {
      auto reg = [&](unsigned id) -> Str {
        return id == X86_REG_INVALID ? "" : cs_reg_name(h, id);
      };
      auto mem = x.operands[1].mem;
      row.lea =
          Ins::EffectiveAddress{reg(x.operands[0].reg), reg(mem.base),
                                reg(mem.index), unsigned(mem.scale), mem.disp};
    }
  }
  if (arm && (i.id == ARM64_INS_LDR || i.id == ARM64_INS_LDUR ||
              i.id == ARM64_INS_STR || i.id == ARM64_INS_STUR)) {
    const auto &d = i.detail->arm64;
    if (!d.writeback && d.op_count == 2 && d.operands[0].type == ARM64_OP_REG &&
        d.operands[1].type == ARM64_OP_MEM) {
      auto &mem = d.operands[1].mem;
      const char *reg = cs_reg_name(h, d.operands[0].reg);
      if (reg && reg[0] == 'w' && mem.base == ARM64_REG_SP &&
          mem.index == ARM64_REG_INVALID)
        row.stack = Ins::StackAccess{
            reg, mem.disp, i.id == ARM64_INS_STR || i.id == ARM64_INS_STUR};
    }
  }
  // SysV AMD64 red-zone slots below a conventional saved frame pointer.
  if (image.arch == "x86_64" &&
      (image.format == "Mach-O 64" || image.format == "ELF64") &&
      (i.id == X86_INS_MOV || i.id == X86_INS_ADD)) {
    const auto &x = i.detail->x86;
    if (x.op_count == 2 && x.addr_size == 8) {
      bool store = x.operands[0].type == X86_OP_MEM;
      const auto &mem = x.operands[store ? 0 : 1];
      const auto &reg = x.operands[store ? 1 : 0];
      if (mem.type == X86_OP_MEM && reg.type == X86_OP_REG && reg.size == 4 &&
          mem.size == 4 && mem.mem.segment == X86_REG_INVALID &&
          mem.mem.base == X86_REG_RBP && mem.mem.index == X86_REG_INVALID &&
          mem.mem.disp >= -128 && mem.mem.disp <= -4 && mem.mem.disp % 4 == 0 &&
          (!store || i.id == X86_INS_MOV))
        row.stack = Ins::StackAccess{cs_reg_name(h, reg.reg),
                                     static_cast<int>(mem.mem.disp), store};
    }
  }
  auto relocation = image.pendingFixups.lower_bound(off);
  if (relocation != image.pendingFixups.end() && *relocation - off < i.size) {
    row.needsRelocation = true;
    row.direct = false;
    row.dataRefs.clear();
    row.stack.reset();
  }
  return row;
}
Analysis analyze(const Image &m, unsigned limit) {
  Analysis a;
  Decoder d(m);
  cs_insn *raw = cs_malloc(d.handle);
  require(raw, "decoder allocation failed");
  auto cleanup = [](cs_insn *p) { cs_free(p, 1); };
  std::unique_ptr<cs_insn, decltype(cleanup)> item(raw, cleanup);
  std::map<U, Str> names, starts = m.starts;
  for (auto &s : m.symbols)
    if (s.kind != "import")
      names[s.va] = s.name;
  if (m.hasEntry)
    starts.emplace(m.entry, "entry point");
  std::map<U, U> regions;
  for (auto &s : m.sections) {
    if (!s.exec || !s.fileSize)
      continue;
    auto bytes = m.file.range(s.offset, s.fileSize);
    auto p = bytes.data();
    size_t left = bytes.size();
    U va = s.va;
    while (left && a.ins.size() < limit) {
      U off = m.sliceOffset + s.offset + (s.fileSize - left);
      if (cs_disasm_iter(d.handle, &p, &left, &va, raw)) {
        auto row = normalize(d.handle, *raw, m, off);
        if (row.direct && row.flow == "call")
          starts.emplace(row.target, "direct call");
        a.ins.push_back(std::move(row));
      } else {
        unsigned skip = std::min<size_t>(m.arch == "arm64" ? 4 : 1, left);
        Str hex;
        constexpr char chars[] = "0123456789abcdef";
        for (unsigned i = 0; i < skip; i++) {
          hex += chars[p[i] >> 4];
          hex += chars[p[i] & 15];
        }
        a.ins.push_back({va, off, skip, hex, ".unknown", "", "unknown"});
        va += skip;
        p += skip;
        left -= skip;
      }
    }
    if (va > s.va)
      regions[s.va] = va;
    if (left)
      a.truncated = true;
  }
  std::sort(a.ins.begin(), a.ins.end(),
            [](auto &x, auto &y) { return x.va < y.va; });
  std::set<U> valid;
  U previousEnd = 0;
  for (auto &i : a.ins) {
    require(i.va >= previousEnd, "overlapping code sections");
    previousEnd = i.va + i.size;
    valid.insert(i.va);
    if (names.contains(i.va))
      starts.emplace(i.va, "code symbol");
  }
  for (auto &[va, source] : starts) {
    if (!valid.contains(va))
      continue;
    auto region = regions.upper_bound(va);
    if (region == regions.begin())
      continue;
    a.funcs.push_back({va,
                       std::prev(region)->second,
                       names.contains(va) ? names.at(va) : "",
                       source,
                       {}});
  }
  size_t k = 0;
  for (size_t n = 0; n < a.funcs.size(); n++) {
    auto &f = a.funcs[n];
    if (n + 1 < a.funcs.size())
      f.end = std::min(f.end, a.funcs[n + 1].start);
    std::set<U> leaders{f.start};
    while (k < a.ins.size() && a.ins[k].va < f.start)
      k++;
    for (; k < a.ins.size() && a.ins[k].va < f.end; k++) {
      auto &i = a.ins[k];
      if (i.direct && i.flow != "call" && i.target >= f.start &&
          i.target < f.end && valid.contains(i.target))
        leaders.insert(i.target);
      if (i.flow != "next" && i.flow != "call" && i.va + i.size < f.end)
        leaders.insert(i.va + i.size);
    }
    f.blocks.assign(leaders.begin(), leaders.end());
  }
  // Decode reachable streams independently, including alternate x86 boundaries.
  std::map<U, const Section *> code;
  for (auto &sec : m.sections)
    if (sec.exec && sec.fileSize)
      code.emplace(sec.va, &sec);
  Vec<U> work;
  if (m.hasEntry)
    work.push_back(m.entry);
  for (auto &f : a.funcs)
    if (f.source != "direct call")
      work.push_back(f.start);
  std::set<U> visited;
  while (!work.empty() && a.recursive.size() < limit) {
    U pc = work.back();
    work.pop_back();
    if (!visited.insert(pc).second)
      continue;
    auto it = code.upper_bound(pc);
    if (it == code.begin())
      continue;
    auto &sec = *std::prev(it)->second;
    U delta = pc - sec.va;
    if (delta >= sec.fileSize || (m.arch == "arm64" && (pc & 3)))
      continue;
    auto data = m.file.range(sec.offset + delta, sec.fileSize - delta);
    auto ptr = data.data();
    auto length = data.size();
    U next = pc;
    if (!cs_disasm_iter(d.handle, &ptr, &length, &next, raw))
      continue;
    auto row = normalize(d.handle, *raw, m, m.sliceOffset + sec.offset + delta);
    if (row.direct)
      work.push_back(row.target);
    if (row.flow == "next" || row.flow == "conditional" || row.flow == "call")
      work.push_back(next);
    a.recursive.push_back(std::move(row));
  }
  a.recursiveTruncated = !work.empty();
  std::sort(a.recursive.begin(), a.recursive.end(),
            [](auto &x, auto &y) { return x.va < y.va; });
  return a;
}
} // namespace ghost
