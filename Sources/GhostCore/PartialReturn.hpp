#pragma once
#include "Model.hpp"

namespace ghost {
// Follow a possible integer call-result dependency over decoded, direct CFG
// edges. Record one witness per instruction and carrier. Unknown register
// writes kill their inputs' provenance. Spilled values are outside this pass.
inline std::map<U,U> partialCallReturns(std::span<const Ins> code, const Str &arch,
                                        const std::set<U> &reached,const Vec<U> &blocks) {
  if (code.empty() || code.size()>4096 || (arch!="arm64" && arch!="x86_64")) return {};
  const bool arm=arch=="arm64";
  const Str result=arm?"x0":"rax";
  auto carrier=[&](Str r)->Str {
    if (arm) {
      if (r.size()>1 && (r[0]=='x'||r[0]=='w') && isdigit(r[1])) {r[0]='x';return r;}
    } else {
      static const std::map<Str,Str> aliases{{"eax","rax"},{"ax","rax"},{"ah","rax"},{"al","rax"},
        {"ebx","rbx"},{"ecx","rcx"},{"edx","rdx"},{"esi","rsi"},{"edi","rdi"}};
      if (aliases.contains(r)) return aliases.at(r);
      if (r.size()>1 && r[0]=='r') {
        if (isdigit(r[1]) && (r.back()=='d'||r.back()=='w'||r.back()=='b')) r.pop_back();
        return r;
      }
    }
    return {};
  };
  std::map<U,size_t> at;
  for (size_t i=0;i<code.size();++i) at.emplace(code[i].va,i);
  struct Fact {size_t index; Str reg; U call;};
  Vec<Fact> work;
  std::set<std::pair<size_t,Str>> visited;
  auto push=[&](U pc,const Str &reg,U call){
    auto it=at.find(pc);
    if (!reg.empty() && it!=at.end() && visited.emplace(it->second,reg).second)
      work.push_back({it->second,reg,call});
  };
  for (const auto &ins:code) {
    auto upper=std::upper_bound(blocks.begin(),blocks.end(),ins.va);
    if (ins.flow=="call" && upper!=blocks.begin() && reached.contains(*std::prev(upper)))
      push(ins.va+ins.size,result,ins.va);
  }
  std::map<U,U> returns;
  while (!work.empty()) {
    auto [i,reg,call]=work.back(); work.pop_back();
    const auto &ins=code[i];
    if (ins.flow=="return" && reg==result) returns.emplace(ins.va,call);
    if (ins.flow=="call" || ins.flow=="return" || ins.flow=="unknown" || ins.needsRelocation) continue;
    auto forward=[&](const Str &r){
      if (ins.flow=="next" || ins.flow=="conditional") push(ins.va+ins.size,r,call);
      if (ins.direct && (ins.flow=="conditional" || ins.flow=="jump")) push(ins.target,r,call);
    };
    bool read=false,written=false;
    for (const auto &r:ins.reads) read|=carrier(r)==reg;
    for (const auto &r:ins.writes) written|=carrier(r)==reg;
    if (!written) forward(reg);
    if (read && ins.memoryBase.empty() && (ins.mnemonic=="mov" || ins.mnemonic=="add" || ins.mnemonic=="sub")){
      auto split=ins.operands.find(", ");
      if (split==Str::npos) continue;
      // Subtracting a register from itself discards its value.
      if (ins.mnemonic=="sub"){
        auto args=ins.operands.substr(arm?split+2:0);
        auto sep=args.find(", ");
        if (sep!=Str::npos && args.substr(0,sep)==args.substr(sep+2)) continue;
      }
      for (const auto &r:ins.writes) if(r==ins.operands.substr(0,split)) forward(carrier(r));
    }
  }
  return returns;
}
}
