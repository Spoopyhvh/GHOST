#include "Imports.hpp"
#include <capstone/capstone.h>
#include <memory>
namespace ghost {
static bool x86Mode(const Str &arch) {
  return arch == "x86" || arch == "x86_64";
}
static bool arm32Mode(const Str &arch) {
  return arch == "arm" || arch == "thumb";
}
static bool riscvMode(const Str &arch) {
  return arch == "riscv32" || arch == "riscv64";
}
static unsigned alignment(const Str &arch) {
  if (arch == "arm64" || arch == "arm")
    return 4;
  return x86Mode(arch) ? 1 : 2;
}
struct Decoder {
  csh handle = 0;
  const bool arm64, x86, arm32, riscv, rv32;
  const unsigned instructionAlignment;
  Decoder(const Image &m)
      : arm64(m.arch == "arm64"), x86(x86Mode(m.arch)),
        arm32(arm32Mode(m.arch)), riscv(riscvMode(m.arch)),
        rv32(m.arch == "riscv32"), instructionAlignment(alignment(m.arch)) {
    require(!m.file.big || arm64 || arm32,
            "unsupported instruction byte order");
    require(x86 || arm64 || arm32 || riscv,
            "unsupported architecture");
    const auto arch = arm32   ? CS_ARCH_ARM
                      : riscv ? CS_ARCH_RISCV
                      : arm64 ? CS_ARCH_ARM64
                              : CS_ARCH_X86;
    // A64 instructions have fixed little-endian encoding even under a
    // big-endian data ABI. The image reader still uses the file byte order.
    unsigned bits =
        m.file.big && !arm64 ? CS_MODE_BIG_ENDIAN : CS_MODE_LITTLE_ENDIAN;
    if (x86)
      bits |= m.arch == "x86" ? CS_MODE_32 : CS_MODE_64;
    if (m.arch == "thumb")
      bits |= CS_MODE_THUMB;
    if (riscv)
      bits |= (rv32 ? CS_MODE_RISCV32 : CS_MODE_RISCV64) |
              CS_MODE_RISCVC;
    require(cs_open(arch, static_cast<cs_mode>(bits), &handle) == CS_ERR_OK,
            "decoder initialization failed");
    cs_option(handle, CS_OPT_DETAIL, CS_OPT_ON);
  }
  ~Decoder() { cs_close(&handle); }
};
static void normalizeARM32(csh h, const cs_insn &ins, Ins &row) {
  const auto &details = ins.detail->arm;
  if (ins.id == ARM_INS_BKPT || ins.id == ARM_INS_UDF ||
      ins.id == ARM_INS_SVC) {
    row.flow = "trap";
    return;
  }
  const bool conditional =
      details.cc != ARM_CC_AL && details.cc != ARM_CC_INVALID;
  if (ins.id == ARM_INS_BX && details.op_count == 1 &&
      details.operands[0].type == ARM_OP_REG &&
      details.operands[0].reg == ARM_REG_LR && !conditional) {
    row.flow = "return";
    return;
  }
  if (ins.id == ARM_INS_BL || ins.id == ARM_INS_BLX)
    row.flow = "call";
  else if (ins.id == ARM_INS_CBZ || ins.id == ARM_INS_CBNZ ||
           (ins.id == ARM_INS_B && conditional))
    row.flow = "conditional";
  else if (ins.id == ARM_INS_B || (ins.id == ARM_INS_BX && !conditional))
    row.flow = "jump";
  else if (cs_insn_group(h, &ins, CS_GRP_JUMP) ||
           cs_insn_group(h, &ins, CS_GRP_RET)) {
    row.flow = "unknown";
    return;
  }
  if (row.flow != "next" && details.op_count) {
    const auto &last = details.operands[details.op_count - 1];
    // BLX can switch instruction sets. Preserve that transfer as unresolved.
    if (last.type == ARM_OP_IMM && ins.id != ARM_INS_BLX) {
      row.direct = true;
      row.target = static_cast<uint32_t>(last.imm);
    } else
      row.indirectOperand = true;
  }
}
static void normalizeRISCV(const cs_insn &ins, Ins &row, bool rv32) {
  const auto &details = ins.detail->riscv;
  const auto &name = row.mnemonic;
  if (name == "ecall" || name == "ebreak" || name == "c.ebreak") {
    row.flow = "trap";
    return;
  }
  if (name == "ret" || (name == "c.jr" && row.operands == "ra")) {
    row.flow = "return";
    return;
  }
  if (name == "j" || name == "c.j")
    row.flow = "jump";
  else if (name == "jal" && (details.op_count == 1 ||
                             (details.operands[0].type == RISCV_OP_REG &&
                              details.operands[0].reg == RISCV_REG_RA)))
    row.flow = "call";
  else if (name == "c.jal")
    row.flow = "call";
  else if (name == "beq" || name == "bne" || name == "bge" || name == "bgeu" ||
           name == "blt" || name == "bltu" || name == "beqz" ||
           name == "bnez" || name == "bgez" || name == "bltz" ||
           name == "bgtz" || name == "blez" || name == "c.beqz" ||
           name == "c.bnez")
    row.flow = "conditional";
  else if (name == "jal" || name == "jalr" || name == "jr" || name == "c.jr" ||
           name == "c.jalr" || name == "mret" || name == "sret" ||
           name == "uret") {
    row.flow = "unknown";
    row.indirectOperand = name != "jal";
    return;
  }
  if (row.flow == "next" || !details.op_count)
    return;
  const auto &last = details.operands[details.op_count - 1];
  if (last.type != RISCV_OP_IMM)
    return;
  const auto delta = last.imm;
  const U maximum = rv32 ? UINT32_MAX : UINT64_MAX;
  if (ins.address > maximum)
    return;
  if (delta < 0) {
    const U magnitude = 0 - static_cast<U>(delta);
    if (magnitude > ins.address)
      return;
    row.target = ins.address - magnitude;
  } else {
    if (static_cast<U>(delta) > maximum - ins.address)
      return;
    row.target = ins.address + delta;
  }
  row.direct = true;
}
// A64 branches that authenticate their target first. Capstone 5 puts the
// jumps in its conditional group and ERETAA/ERETAB in no group.
static bool authenticatedJump(const Str &m) {
  return m == "braa" || m == "brab" || m == "braaz" || m == "brabz";
}
static bool authenticatedCall(const Str &m) {
  return m == "blraa" || m == "blrab" || m == "blraaz" || m == "blrabz";
}
static Ins normalize(const Decoder &decoder, cs_insn &i, const Image &image, U off) {
  const auto h = decoder.handle;
  const bool arm = decoder.arm64, x86 = decoder.x86;
  static constexpr char digits[] = "0123456789abcdef";
  Ins row{i.address, off, i.size, "", i.mnemonic, i.op_str, "next"};
  for (unsigned j = 0; j < i.size; j++) {
    row.bytes += digits[i.bytes[j] >> 4];
    row.bytes += digits[i.bytes[j] & 15];
  }
  if (decoder.arm32)
    normalizeARM32(h, i, row);
  else if (decoder.riscv)
    normalizeRISCV(i, row, decoder.rv32);
  else if (row.mnemonic == "ud2" || row.mnemonic == "int3" ||
           row.mnemonic == "hlt" || row.mnemonic == "brk")
    row.flow = "trap";
  else if (cs_insn_group(h, &i, CS_GRP_CALL))
    row.flow = "call";
  else if (cs_insn_group(h, &i, CS_GRP_RET) ||
           cs_insn_group(h, &i, CS_GRP_IRET) ||
           (arm && (row.mnemonic == "eretaa" || row.mnemonic == "eretab")))
    row.flow = "return";
  else if (arm && authenticatedJump(row.mnemonic))
    row.flow = "jump";
  else if (cs_insn_group(h, &i, CS_GRP_JUMP)) {
    row.flow =
        (row.mnemonic == "jmp" || row.mnemonic == "b" || row.mnemonic == "br")
            ? "jump"
            : "conditional";
  } else if (x86 && (row.mnemonic == "loop" || row.mnemonic == "loope" ||
                     row.mnemonic == "loopne"))
    // Capstone does not place these conditional branches in its jump group.
    row.flow = "conditional";
  if ((arm || x86) &&
      (row.flow == "jump" || row.flow == "conditional" || row.flow == "call")) {
    if (arm) {
      auto &d = i.detail->arm64;
      row.indirectOperand = (((i.id == ARM64_INS_BR || i.id == ARM64_INS_BLR) &&
                              d.op_count == 1) ||
                             (d.op_count && (authenticatedJump(row.mnemonic) ||
                                             authenticatedCall(row.mnemonic)))) &&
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
  if (arm) {
    const auto &d = i.detail->arm64;
    for (unsigned j=0; j<d.op_count; ++j)
      if (d.operands[j].type==ARM64_OP_MEM && d.operands[j].mem.base)
        row.memoryBase = cs_reg_name(h,d.operands[j].mem.base);
  } else if (x86 && i.id!=X86_INS_LEA && i.id!=X86_INS_NOP) {
    const auto &d = i.detail->x86;
    for (unsigned j=0; j<d.op_count; ++j)
      if (d.operands[j].type==X86_OP_MEM && d.operands[j].mem.base)
        row.memoryBase = cs_reg_name(h,d.operands[j].mem.base);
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
  } else if (x86) {
    auto &d = i.detail->x86;
    for (unsigned j = 0; j < d.op_count; j++)
      if (d.operands[j].type == X86_OP_MEM &&
          d.operands[j].mem.base == X86_REG_RIP &&
          d.operands[j].mem.index == X86_REG_INVALID)
        row.dataRefs.push_back(i.address + i.size + d.operands[j].mem.disp);
  }
  if (arm && (i.id == ARM64_INS_LDRB || i.id == ARM64_INS_STRB ||
              i.id == ARM64_INS_LDURB || i.id == ARM64_INS_STURB)) {
    const auto &d = i.detail->arm64;
    const bool post = d.writeback && d.op_count == 3 && d.operands[2].type == ARM64_OP_IMM;
    if ((post || (!d.writeback && d.op_count == 2)) &&
        d.operands[0].type == ARM64_OP_REG && d.operands[1].type == ARM64_OP_MEM) {
      const auto &op = d.operands[1];
      const Str base = cs_reg_name(h, op.mem.base);
      const Str value = cs_reg_name(h, d.operands[0].reg);
      const Str index = op.mem.index ? cs_reg_name(h, op.mem.index) : "";
      if (base.starts_with("x") && (index.empty() || index.starts_with("x")) &&
          op.ext == ARM64_EXT_INVALID && !op.shift.value &&
          (!post || (index.empty() && !op.mem.disp && base.substr(1) != value.substr(1))))
        row.byteAccess = Ins::ByteAccess{value, base, index, op.mem.disp,
          post ? d.operands[2].imm : 0, i.id == ARM64_INS_STRB || i.id == ARM64_INS_STURB};
    }
  }
  if (image.arch == "x86_64" && (i.id == X86_INS_MOV || i.id == X86_INS_MOVZX)) {
    const auto &d = i.detail->x86;
    if (d.op_count == 2 && d.addr_size == 8) {
      bool store = d.operands[0].type == X86_OP_MEM;
      const auto &mem = d.operands[store ? 0 : 1];
      const auto &val = d.operands[store ? 1 : 0];
      if (mem.type == X86_OP_MEM && mem.size == 1 && val.type == X86_OP_REG &&
          mem.mem.base && mem.mem.base != X86_REG_RIP && mem.mem.base != X86_REG_RSP &&
          mem.mem.base != X86_REG_RBP && !mem.mem.segment && mem.mem.scale == 1)
        row.byteAccess = Ins::ByteAccess{cs_reg_name(h, val.reg), cs_reg_name(h, mem.mem.base),
          mem.mem.index ? cs_reg_name(h, mem.mem.index) : "", mem.mem.disp, 0, store};
    }
  }
  if (x86 && i.id == X86_INS_LEA) {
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
      if (reg && (reg[0] == 'w' || reg[0] == 'x' || Str(reg)=="lr") &&
          mem.base == ARM64_REG_SP && mem.index == ARM64_REG_INVALID)
        row.stack = Ins::StackAccess{
            reg, mem.disp, i.id == ARM64_INS_STR || i.id == ARM64_INS_STUR,
            reg[0] == 'w' ? 4u : 8u};
    }
  }
  // SysV AMD64 red-zone slots below a conventional saved frame pointer.
  if (image.arch == "x86_64" &&
      (image.format == "Mach-O 64" || image.format == "ELF64") &&
      (i.id == X86_INS_MOV || i.id == X86_INS_CMP || i.id == X86_INS_ADD ||
       i.id == X86_INS_SUB || i.id == X86_INS_XOR || i.id == X86_INS_AND ||
       i.id == X86_INS_OR)) {
    const auto &x = i.detail->x86;
    if (x.op_count == 2 && x.addr_size == 8) {
      bool memFirst = x.operands[0].type == X86_OP_MEM;
      const auto &mem = x.operands[memFirst ? 0 : 1];
      const auto &value = x.operands[memFirst ? 1 : 0];
      bool moves = i.id == X86_INS_MOV;
      bool compares = i.id == X86_INS_CMP;
      if (mem.type == X86_OP_MEM && (mem.size == 4 || mem.size == 8) &&
          ((value.type == X86_OP_REG && value.size == mem.size) ||
           (value.type == X86_OP_IMM && memFirst && (moves || compares))) &&
          mem.mem.segment == X86_REG_INVALID &&
          mem.mem.base == X86_REG_RBP && mem.mem.index == X86_REG_INVALID &&
          mem.mem.disp >= -120 && mem.mem.disp <= -int(mem.size) &&
          mem.mem.disp % mem.size == 0 && (!memFirst || moves || compares)) {
        Str source = value.type == X86_OP_REG ? cs_reg_name(h, value.reg)
                                             : std::to_string(value.imm);
        row.stack = Ins::StackAccess{source, static_cast<int>(mem.mem.disp),
                                     memFirst && moves, mem.size, memFirst};
      }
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
  std::map<U, const Symbol *> names;
  auto starts = m.starts;
  for (const auto &s : m.symbols) {
    if (s.kind == "import" || s.code == Symbol::Code::excluded)
      continue;
    auto &name = names[s.va];
    if (!name || name->code != Symbol::Code::function)
      name = &s;
  }
  if (m.hasEntry)
    starts.emplace(m.entry, "entry point");
  for (const auto &range : m.unwind)
    if (range.functionStart)
      starts.emplace(range.start, "unwind information");
  std::map<U, U> regions;
  std::set<U> straddles; // instructions that overlap the next recorded start
  for (auto &s : m.sections) {
    if (!s.exec || !s.fileSize)
      continue;
    auto bytes = m.file.range(s.offset, s.fileSize);
    auto p = bytes.data();
    size_t left = bytes.size();
    U va = s.va;
    std::optional<U> trailingZero;
    // Zero fill where control cannot continue decodes in pairs on x86. An odd
    // final zero can consume the prologue at an independently recorded start.
    // Mark the tail byte unknown and restart at the recorded entry.
    auto resume = [&] {
      if (!d.x86)
        return;
      // A recorded address inside the zero fill itself is not a function.
      auto anchor = m.starts.lower_bound(va);
      while (anchor != m.starts.end() && anchor->first - va < left && !p[anchor->first - va])
        ++anchor;
      if (anchor == m.starts.end())
        return;
      const U gap = anchor->first - va;
      if ((gap & 1) && gap < left &&
          std::all_of(p, p + gap, [](uint8_t byte) { return byte == 0; }))
        trailingZero = anchor->first - 1;
    };
    while (left && a.ins.size() < limit) {
      U off = m.sliceOffset + s.offset + (s.fileSize - left);
      // The linker recorded these bytes as data, usually a jump table.
      if (auto data = m.dataInCode.upper_bound(va); data != m.dataInCode.begin() && (--data)->second > va) {
        trailingZero.reset();
        const size_t size = std::min<U>({4, data->second - va, left});
        Str hex;
        for (size_t i = 0; i < size; i++) {
          hex += "0123456789abcdef"[p[i] >> 4];
          hex += "0123456789abcdef"[p[i] & 15];
        }
        a.ins.push_back({va, off, unsigned(size), hex, ".unknown", "", "unknown"});
        va += size;
        p += size;
        left -= size;
        resume();
        continue;
      }
      if ((!trailingZero || va != *trailingZero) &&
          cs_disasm_iter(d.handle, &p, &left, &va, raw)) {
        auto row = normalize(d, *raw, m, off);
        if (row.flow == "return" || row.flow == "jump" || row.flow == "trap" ||
            (row.flow == "call" && imports::neverReturns(m, imports::callee(m, row))))
          resume();
        // Execution may reach this instruction, so its bytes stay together, but
        // no function extends into the next recorded one.
        if (const auto next = m.starts.upper_bound(row.va); d.x86 && next != m.starts.end() &&
            next->first < row.va + row.size && row.bytes.compare(2 * (next->first - row.va), 2, "00"))
          straddles.insert(row.va);
        if (row.direct && row.flow == "call")
          starts.emplace(row.target, "direct call");
        a.ins.push_back(std::move(row));
      } else {
        trailingZero.reset();
        unsigned skip = std::min<size_t>(d.instructionAlignment, left);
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
  // Stripped linked Mach-O images may lack LC_FUNCTION_STARTS. Recover a
  // conventional frame only at a text boundary or after a return and padding.
  if (m.format == "Mach-O 64" && m.hasEntry && m.starts.empty()) {
    std::set<U> interiorTargets;
    for (const auto &ins : a.ins)
      if (ins.direct && ins.flow != "call") interiorTargets.insert(ins.target);
    bool boundary = false;
    for (size_t n = 0; n + 1 < a.ins.size(); ++n) {
      const auto &first = a.ins[n], &next = a.ins[n+1];
      if (regions.contains(first.va)) boundary = true;
      bool frame = (m.arch == "x86_64" && first.mnemonic == "push" && first.operands == "rbp" &&
                    next.operands == "rbp, rsp") ||
                   (m.arch == "arm64" && first.mnemonic == "stp" &&
                    first.operands == "x29, x30, [sp, #-0x10]!" && next.operands == "x29, sp");
      if (boundary && frame && next.mnemonic == "mov" && next.va == first.va + first.size &&
          !regions.contains(next.va) && !interiorTargets.contains(first.va))
        starts.emplace(first.va, "frame prologue");
      if (first.mnemonic != "nop") boundary = first.flow == "return";
    }
  }
  for (auto &[va, source] : starts) {
    if (!valid.contains(va))
      continue;
    auto region = regions.upper_bound(va);
    if (region == regions.begin())
      continue;
    a.funcs.push_back({va,
                       std::prev(region)->second,
                       names.contains(va) ? names.at(va)->name : "",
                       source,
                       {}});
  }
  size_t k = 0;
  for (size_t n = 0; n < a.funcs.size(); n++) {
    auto &f = a.funcs[n];
    if (n + 1 < a.funcs.size())
      f.end = std::min(f.end, a.funcs[n + 1].start);
    if (const auto cut = straddles.upper_bound(f.start); cut != straddles.end())
      f.end = std::min(f.end, *cut);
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
    if (delta >= sec.fileSize || pc % d.instructionAlignment)
      continue;
    auto data = m.file.range(sec.offset + delta, sec.fileSize - delta);
    auto ptr = data.data();
    auto length = data.size();
    U next = pc;
    if (!cs_disasm_iter(d.handle, &ptr, &length, &next, raw))
      continue;
    auto row = normalize(d, *raw, m, m.sliceOffset + sec.offset + delta);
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
