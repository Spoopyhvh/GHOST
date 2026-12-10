#pragma once
#include "IntegerLeaf.hpp"

namespace ghost {
// Forward-only ARM64 leaves with a 32-bit input and an unchanged destination
// pointer. At each join intersect the register definitions of all incoming
// paths. X0 is fully defined only after the function writes W0 or X0.
inline std::optional<IntegerLeaf> byteWriter(const Image &image, const Function &function,
                                             std::span<const Ins> code) {
  if (image.arch != "arm64" || image.format != "Mach-O 64" || code.empty() ||
      code.size() > 128 || code.front().va != function.start ||
      code.back().va + code.back().size != function.end) return {};
  constexpr unsigned flags = 1u << 18, fullReturn = 1u << 19;
  Vec<std::optional<unsigned>> incoming(code.size());
  incoming[0] = 1u;
  std::set<unsigned> temporaries;
  std::set<U> targets;
  Vec<std::pair<U,Str>> lines;
  bool hasStore = false, hasReturn = false, hasCompare = false;
  auto merge = [&](size_t index, unsigned defined) {
    auto &state = incoming[index];
    state = state ? (*state & defined) : defined;
  };
  for (size_t n = 0; n < code.size(); ++n) {
    const auto &i = code[n];
    if (i.size != 4 || i.va != function.start + 4*n || i.needsRelocation || !incoming[n]) return {};
    unsigned defined = *incoming[n];
    const auto a = leafOperands(i);
    auto reg = [](const Str &s) -> std::optional<unsigned> {
      if (s.size()<2 || s[0]!='w') return {};
      auto index = leafImmediate(s.substr(1));
      if (!index || *index == 1 || *index > 17 || s != "w"+std::to_string(*index)) return {};
      return index;
    };
    auto read = [&](const Str &s) {
      auto r = reg(s);
      return r && (defined & (1u << *r));
    };
    Str statement;
    bool fallsThrough = true;
    if (i.direct) {
      if (i.target <= i.va || i.target >= function.end || (i.target-function.start)%4) return {};
      Str test;
      if ((i.mnemonic=="tbz" || i.mnemonic=="tbnz") && a.size()==3 && read(a[0])) {
        auto bit=leafImmediate(a[1]);
        if (!bit || *bit>=32) return {};
        test="("+a[0]+" & (1u << "+std::to_string(*bit)+")) "+(i.mnemonic=="tbz"?"==":"!=")+" 0";
      } else if ((i.mnemonic=="cbz" || i.mnemonic=="cbnz") && a.size()==2 && read(a[0])) {
        test=a[0]+(i.mnemonic=="cbz"?" == 0":" != 0");
      } else if ((i.mnemonic=="b.hi" || i.mnemonic=="b.ls") && (defined & flags)) {
        test=i.mnemonic=="b.hi"?"above":"!above";
      } else if (i.mnemonic=="b") {
        fallsThrough=false;
      } else return {};
      targets.insert(i.target);
      merge((i.target-function.start)/4,defined);
      statement=(test.empty()?"":"if ("+test+") ")+"goto L"+std::to_string(i.target)+";";
    } else if (i.mnemonic=="ret" && i.operands.empty()) {
      if (!(defined & fullReturn)) return {};
      statement="return w0;";
      fallsThrough=false;
      hasReturn=true;
    } else if (i.mnemonic=="cmp" && a.size()==2 && read(a[0])) {
      auto value=leafImmediate(a[1]);
      if (!value) return {};
      statement="above = "+a[0]+" > "+std::to_string(*value)+"u;";
      defined |= flags;
      hasCompare=true;
    } else if (i.mnemonic=="strb" && i.byteAccess) {
      const auto &access=*i.byteAccess;
      if (!access.store || access.base!="x1" || !access.index.empty() || access.postIncrement ||
          access.displacement<0 || access.displacement>4095 || !read(access.value) || !i.writes.empty()) return {};
      statement="destination["+std::to_string(access.displacement)+"] = (unsigned char)"+access.value+";";
      hasStore=true;
    } else {
      if (a.size()<2) return {};
      // A small unsigned immediate written to X0 is representable in W0.
      Str dest=i.mnemonic=="mov" && a[0]=="x0" ? "w0" : a[0];
      auto d=reg(dest);
      if (!d) return {};
      Str expr;
      if (i.mnemonic=="mov" && a.size()==2) {
        auto value=leafImmediate(a[1]);
        if (value) expr=std::to_string(*value)+"u";
        else if (dest==a[0] && read(a[1])) expr=a[1];
      } else if ((i.mnemonic=="lsr" || i.mnemonic=="orr" || i.mnemonic=="and") && a.size()==3 && read(a[1])) {
        auto value=leafImmediate(a[2]);
        if (!value || (i.mnemonic=="lsr" && *value>=32)) return {};
        Str op=i.mnemonic=="lsr"?" >> ":i.mnemonic=="orr"?" | ":" & ";
        expr=a[1]+op+std::to_string(*value)+"u";
      } else if (i.mnemonic=="bfxil" && a.size()==4 && read(dest) && read(a[1])) {
        auto shift=leafImmediate(a[2]),width=leafImmediate(a[3]);
        if (!shift || !width || !*width || *shift>=32 || *width>32-*shift) return {};
        const Str mask=std::to_string((uint64_t(1)<<*width)-1)+"u";
        expr="("+dest+" & ~"+mask+") | (("+a[1]+" >> "+std::to_string(*shift)+") & "+mask+")";
      }
      if (expr.empty()) return {};
      if (*d) temporaries.insert(*d); else defined |= fullReturn;
      defined |= 1u<<*d;
      statement=dest+" = "+expr+";";
    }
    lines.emplace_back(i.va,statement);
    if (fallsThrough) {
      if (n+1==code.size()) return {};
      merge(n+1,defined);
    }
  }
  if (!hasStore || !hasReturn || targets.empty()) return {};
  IntegerLeaf result{"byte stores and full integer return","unsigned w0, unsigned char *destination","unsigned long long",{}};
  for (auto r:temporaries) result.body.emplace_back(function.start,"unsigned w"+std::to_string(r)+";");
  if (hasCompare) result.body.emplace_back(function.start,"int above;");
  for (auto &[pc,text]:lines) {
    if (targets.contains(pc)) result.body.emplace_back(pc,"L"+std::to_string(pc)+":");
    result.body.emplace_back(pc,text);
  }
  return result;
}
}
