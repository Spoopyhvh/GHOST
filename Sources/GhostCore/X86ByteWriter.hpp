#pragma once
#include "IntegerLeaf.hpp"

namespace ghost {
// Only the low dword reaches caller memory. Require the exact RIP-relative
// POR encoding and a complete aligned 16-byte literal for the machine load.
inline std::optional<unsigned> writerLiteral(const Image &m, const Ins &i) {
  if (i.size != 8 || i.offset < m.sliceOffset) return {};
  U off = i.offset - m.sliceOffset;
  if (m.file.num(off,4) != 0x05eb0f66) return {};
  U target = i.va + 8 + int64_t(int32_t(m.file.num(off+4,4)));
  if (target % 16) return {};
  for (size_t index=0; index<m.sections.size(); ++index) {
    const auto &s=m.sections[index];
    bool literal = s.literal16 && s.segment=="__TEXT" && s.name=="__literal16";
    if ((!literal && !s.linkedConstant) || target<s.va ||
        target-s.va>s.fileSize || s.fileSize-(target-s.va)<16) continue;
    if (i.needsRelocation) {
      // X86_64_RELOC_SIGNED, r_pcrel, four bytes, local section ordinal.
      unsigned matches=0;
      for (const auto &src:m.sections) {
        if (!src.exec || i.va<src.va || i.va-src.va>=src.fileSize ||
            src.offset+(i.va-src.va)!=off) continue;
        for (const auto &r:m.relocations) {
          if (r.section!=src.name || r.offset<i.va-src.va || r.offset-(i.va-src.va)>=8) continue;
          if (r.offset!=i.va-src.va+4 || r.info!=(0x15000000u | (index+1))) return {};
          ++matches;
        }
      }
      if (matches!=1) return {};
    } else if ((s.permissions & 2) || i.dataRefs.size()!=1 || i.dataRefs[0]!=target) return {};
    U loc=s.offset+(target-s.va);
    auto fix=m.pendingFixups.lower_bound(m.sliceOffset+loc >= 7 ? m.sliceOffset+loc-7 : 0);
    if (fix!=m.pendingFixups.end() && *fix<m.sliceOffset+loc+16) return {};
    return m.file.num(loc,4);
  }
  return {};
}

inline std::optional<IntegerLeaf> x86ByteWriter(const Image &m,const Function &f,std::span<const Ins> code) {
  if (m.arch!="x86_64" || m.format!="Mach-O 64" || code.empty() || code.size()>128 ||
      code.front().va!=f.start || code.back().va+code.back().size!=f.end) return {};
  std::map<U,size_t> indices;
  std::set<U> targets;
  for (size_t n=0;n<code.size();++n) {
    const auto &i=code[n];
    if (n && code[n-1].va+code[n-1].size!=i.va) return {};
    if (i.needsRelocation && i.mnemonic!="por") return {};
    indices[i.va]=n;
    if (i.direct) targets.insert(i.target);
  }
  while (!code.empty() && code.back().mnemonic=="nop") code=code.first(code.size()-1);
  if (code.empty() || targets.empty()) return {};
  IntegerLeaf leaf{"byte stores and full integer return","unsigned edi, unsigned char *destination","unsigned long long",{}};
  leaf.body.emplace_back(f.start,"unsigned eax, ecx, lane;");
  // Bits describe fully initialized 32-bit registers at every predecessor.
  const std::map<Str,unsigned> regs={{"edi",1},{"eax",2},{"ecx",4}};
  const std::map<Str,Str> low={{"dil","edi"},{"al","eax"},{"cl","ecx"}};
  Vec<std::optional<unsigned>> incoming(code.size());
  incoming[0]=1;
  bool frame=false,store=false;
  auto merge=[&](size_t n,unsigned bits) {
    incoming[n]=incoming[n] ? *incoming[n]&bits : bits;
  };
  for (size_t n=0;n<code.size();++n) {
    const auto &i=code[n];
    if (!incoming[n] || (frame && targets.contains(i.va))) return {};
    unsigned bits=*incoming[n];
    auto read=[&](const Str &reg){return regs.contains(reg) && (bits & regs.at(reg));};
    auto a=leafOperands(i);
    Str op=i.mnemonic, line;
    if (targets.contains(i.va)) leaf.body.emplace_back(i.va,"L"+std::to_string(i.va)+": ;");
    if (op=="push" && i.operands=="rbp" && !frame && n+1<code.size() &&
        code[n+1].mnemonic=="mov" && code[n+1].operands=="rbp, rsp") frame=true;
    else if (op=="mov" && i.operands=="rbp, rsp" && frame && n && code[n-1].mnemonic=="push") {}
    else if (op=="pop" && i.operands=="rbp" && frame && n+1<code.size() && code[n+1].mnemonic=="ret") frame=false;
    else if (op=="ret" && a.empty() && !frame && read("eax")) {
      leaf.body.emplace_back(i.va,"return eax;");
      continue;
    } else if ((op=="cmp" || op=="test") && n+1<code.size() && !targets.contains(code[n+1].va) &&
               a.size()==2 && read(a[0])) {
      if (op=="cmp" && leafImmediate(a[1]) && code[n+1].mnemonic=="ja") {}
      else if (op=="test" && a[0]==a[1] && code[n+1].mnemonic=="js") {}
      else return {};
    } else if (i.direct && (op=="ja" || op=="js") && n && !frame && !targets.contains(i.va)) {
      const auto &prev=code[n-1];
      if (prev.mnemonic!=(op=="ja"?"cmp":"test") || i.target<=i.va ||
          !indices.contains(i.target) || indices.at(i.target)>=code.size()) return {};
      auto p=leafOperands(prev);
      Str cond=op=="ja"?p[0]+" > "+p[1]+"u":p[0]+" & 0x80000000u";
      line="if ("+cond+") goto L"+std::to_string(i.target)+";";
      merge(indices.at(i.target),bits);
    } else if (a.size()==2 && regs.contains(a[0]) && ((op=="mov" && (read(a[1]) || leafImmediate(a[1]))) ||
               (op=="xor" && a[0]==a[1]) || (op=="movzx" && low.contains(a[1]) && read(low.at(a[1]))))) {
      Str expr=op=="xor"?"0u":op=="movzx"?low.at(a[1])+" & 255u":a[1];
      line=a[0]+" = "+expr+";";
      bits|=regs.at(a[0]);
    } else if (op=="shr" && a.size()==2 && read(a[0]) && leafImmediate(a[1])) {
      line=a[0]+" >>= "+std::to_string(*leafImmediate(a[1]) & 31)+";";
    } else if ((op=="and" || op=="or") && a.size()==2 && low.contains(a[0]) &&
               read(low.at(a[0])) && leafImmediate(a[1]) && *leafImmediate(a[1])<256) {
      line=low.at(a[0])+(op=="and"?" &= (0xffffff00u | ":" |= (")+a[1]+"u);";
    } else if (op=="mov" && a.size()==2 && low.contains(a[1]) && read(low.at(a[1]))) {
      unsigned offset=0;
      if (a[0]!="byte ptr [rsi]") {
        Str prefix="byte ptr [rsi + ";
        if (!a[0].starts_with(prefix) || !a[0].ends_with("]")) return {};
        auto disp=leafImmediate(a[0].substr(prefix.size(),a[0].size()-prefix.size()-1));
        if (!disp || *disp>4095) return {};
        offset=*disp;
      }
      line="destination["+std::to_string(offset)+"] = (unsigned char)"+low.at(a[1])+";";
      store=true;
    } else if (op=="movd" && a.size()==2 && a[0]=="xmm0" && read(a[1])) {
      bits|=8;
      line="lane = "+a[1]+";";
    } else if ((bits&8) && op=="psrld" && a.size()==2 && a[0]=="xmm0" && leafImmediate(a[1])) {
      line=*leafImmediate(a[1])<32?"lane >>= "+a[1]+";":"lane = 0;";
    } else if ((bits&8) && op=="pinsrb" && a.size()==3 && a[0]=="xmm0" && read(a[1]) && leafImmediate(a[2]) && *leafImmediate(a[2])<4) {
      Str shift=std::to_string(8 * *leafImmediate(a[2]));
      line="lane = (lane & ~(255u << "+shift+")) | (("+a[1]+" & 255u) << "+shift+");";
    } else if ((bits&8) && op=="por") {
      auto mask=writerLiteral(m,i);
      if (!mask) return {};
      line="lane |= "+std::to_string(*mask)+"u;";
    } else if ((bits&8) && op=="movd" && i.operands=="dword ptr [rsi], xmm0") {
      line="__builtin_memcpy(destination, &lane, 4);";
      store=true;
    } else return {};
    if (!line.empty()) leaf.body.emplace_back(i.va,line);
    if (n+1==code.size()) return {};
    merge(n+1,bits);
  }
  if (!store || frame) return {};
  return leaf;
}
}
