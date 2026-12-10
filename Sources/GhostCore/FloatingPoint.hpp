#pragma once
#include "Model.hpp"
#include <charconv>

namespace ghost {
struct FloatingLine { U address; Str text; };
struct FloatingValue { Str type, name; };
struct FloatingFunction {
  Str resultType, resultName;
  Vec<FloatingValue> parameters;
  Vec<FloatingLine> lines;
  U returnAddress;
};

inline Vec<Str> floatingOperands(const Str &s) {
  Vec<Str> args;
  for (size_t pos = 0; pos < s.size();) {
    auto end = s.find(", ", pos);
    args.push_back(s.substr(pos, end == Str::npos ? end : end-pos));
    if (end == Str::npos) break;
    pos = end + 2;
  }
  return args;
}

// Track only the low IEEE scalar lane of each architectural register.
// Reuse of a register produces a new typed value; a width reinterpretation
// is not a numeric conversion.
inline std::optional<FloatingFunction> floatingFunction(const Image &image,
                                                         std::span<const Ins> code) {
  const bool arm = image.arch == "arm64";
  if (code.empty() || code.size() > 128 ||
      !(arm ? image.format == "Mach-O 64" :
        image.arch == "x86_64" && (image.format == "Mach-O 64" || image.format == "ELF64")))
    return {};
  FloatingFunction fn{};
  std::map<unsigned, FloatingValue> regs, inputs;
  auto reg = [arm](const Str &s, const Str &type) -> std::optional<unsigned> {
    const Str prefix = arm ? (type == "float" ? "s" : "d") : "xmm";
    if (!s.starts_with(prefix)) return {};
    unsigned n;
    auto [end,err] = std::from_chars(s.data()+prefix.size(),s.data()+s.size(),n);
    if (err != std::errc{} || end != s.data()+s.size() || n >= (arm ? 32u : 16u)) return {};
    return n;
  };
  auto read = [&](const Str &s, const Str &type) -> Str {
    auto n = reg(s,type);
    if (!n) return {};
    if (!regs.contains(*n)) {
      if (*n >= 8) return {};
      inputs[*n] = regs[*n] = {type,"arg"+std::to_string(*n)};
    }
    return regs[*n].type == type ? regs[*n].name : "";
  };
  std::optional<std::pair<Str,Str>> compared;
  Str predicate;
  bool cleared = false, returned = false;
  size_t first = 0;
  const bool frame = !arm && code.size() >= 4 && code[0].mnemonic == "push" &&
    code[0].operands == "rbp" && code[1].mnemonic == "mov" && code[1].operands == "rbp, rsp";
  if (frame) first = 2;
  for (size_t i = first; i < code.size(); ++i) {
    const auto &ins = code[i];
    const auto &op = ins.mnemonic;
    if (ins.needsRelocation) return {};
    if (op == "nop") continue;
    if (returned) return {};
    if (frame && op == "pop" && ins.operands == "rbp" &&
        i+1 < code.size() && code[i+1].mnemonic == "ret") continue;
    if (op == "ret" && ins.operands.empty()) {
      if (frame && (i == 0 || code[i-1].mnemonic != "pop")) return {};
      if (!predicate.empty()) { fn.resultType="int"; fn.resultName=predicate; }
      else if (regs.contains(0) && regs[0].name.starts_with("value") && !compared && !cleared) {
        fn.resultType=regs[0].type; fn.resultName=regs[0].name;
      } else return {};
      fn.returnAddress=ins.va; returned=true; continue;
    }
    if (!predicate.empty()) return {};
    if (!arm && op == "xor" && ins.operands == "eax, eax" && !compared) {
      cleared=true; continue;
    }
    auto a = floatingOperands(ins.operands);
    if (compared) {
      // These ordered predicates have the same false outcome on unordered inputs as C.
      Str relation;
      if (arm && op == "cset" && a.size()==2 && a[0]=="w0") {
        if (a[1]=="gt") relation=">";
        if (a[1]=="ge") relation=">=";
        if (a[1]=="mi") relation="<";
        if (a[1]=="ls") relation="<=";
        if (a[1]=="eq") relation="==";
        if (a[1]=="ne") relation="!=";
      } else if (!arm && cleared && ins.operands=="al") {
        if (op=="seta") relation=">";
        if (op=="setae") relation=">=";
      }
      if (relation.empty()) return {};
      predicate = compared->first+" "+relation+" "+compared->second;
      continue;
    }
    if (a.size()<2) return {};
    Str type = arm ? (a[0].starts_with("s") ? "float" : "double") :
                     (op.ends_with("ss") ? "float" : "double");
    if ((arm && op=="fcmp") || (!arm && (op=="ucomiss" || op=="ucomisd"))) {
      if (a.size()!=2) return {};
      Str lhs=read(a[0],type), rhs=read(a[1],type);
      if (lhs.empty() || rhs.empty()) return {};
      compared=std::pair{lhs,rhs}; continue;
    }
    auto dest = reg(a[0],type);
    if (!dest) return {};
    Str expression;
    if ((arm && op=="fcvt") || (!arm && (op=="cvtsd2ss" || op=="cvtss2sd"))) {
      if (a.size()!=2) return {};
      auto value=read(a[1],type=="float" ? "double" : "float");
      if (value.empty()) return {};
      expression="("+type+")"+value;
    } else if (arm && op=="fmadd" && a.size()==4) {
      auto x=read(a[1],type), y=read(a[2],type), z=read(a[3],type);
      if (x.empty() || y.empty() || z.empty()) return {};
      expression=(type=="float" ? "fmaf(" : "fma(")+x+", "+y+", "+z+")";
    } else {
      Str symbol;
      for (const auto &[name, token] : {std::pair{"add","+"},{"sub","-"},{"mul","*"},{"div","/"}})
        if (op == (arm ? Str("f")+name : Str(name)+(type=="float" ? "ss" : "sd"))) symbol=token;
      if (symbol.empty() || a.size()!=(arm ? 3u : 2u)) return {};
      auto x=read(a[arm?1:0],type), y=read(a.back(),type);
      if (x.empty() || y.empty()) return {};
      expression=x+" "+symbol+" "+y;
    }
    auto name="value"+std::to_string(fn.lines.size()+1);
    fn.lines.push_back({ins.va,"  "+type+" "+name+" = "+expression+";"});
    regs[*dest]={type,name};
  }
  if (!returned || inputs.empty()) return {};
  for (unsigned n=0;n<inputs.size();n++) {
    if (!inputs.contains(n)) return {};
    fn.parameters.push_back(inputs.at(n));
  }
  return fn;
}
} // namespace ghost
