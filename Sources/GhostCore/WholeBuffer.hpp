#pragma once
#include "Model.hpp"
#include <optional>

namespace ghost {
struct BufferFunction {
  bool copy;
  U load, operation, backedge, exit;
  Str source, dest, element, index, count;
};

// Recognize a closed scalar loop including both exits. The selector is tested
// at its ABI width. All machine instructions, including stack restoration,
// must match; neither symbol names nor sample execution select a function.
inline std::optional<BufferFunction> wholeBuffer(const Image &m, std::span<const Ins> code) {
  const bool arm = m.arch == "arm64";
  if (code.size() < 7 || code.size() > 48 || (arm ? m.format != "Mach-O 64" :
      m.arch != "x86_64" || (m.format != "Mach-O 64" && m.format != "ELF64"))) return {};
  Vec<const Ins *> ops;
  for (size_t n=0;n<code.size();++n) {
    const auto &i=code[n];
    if (arm) {
      for (const auto &reg : i.writes) {
        if ((reg.starts_with("w") || reg.starts_with("x")) && reg.size()>1) {
          // The recovered signature has no callee-saved register effects.
          if (reg=="xzr" || reg=="wzr") continue;
          if (reg.size()>=3 && reg.substr(1)>="18") return {};
        }
        if (reg=="sp" || reg=="fp" || reg=="lr") return {};
      }
    }
    if (i.needsRelocation || (n && code[n-1].va+code[n-1].size != i.va)) return {};
    if (i.mnemonic!="nop") ops.push_back(&i);
  }
  size_t pos=0;
  auto take=[&](const Str &mnemonic,const Str &operands) {
    if (pos==ops.size() || ops[pos]->mnemonic!=mnemonic || ops[pos]->operands!=operands) return false;
    ++pos;
    return true;
  };
  auto branch=[&](const Str &op)->const Ins * {
    if (pos==ops.size() || ops[pos]->mnemonic!=op || !ops[pos]->direct) return nullptr;
    return ops[pos++];
  };
  auto exits=[&](bool frame) { return (!frame || take("pop","rbp")) && take("ret",""); };
  const bool frame=!arm && take("push","rbp");
  if (frame && !take("mov","rbp, rsp")) return {};
  bool copy;
  const Ins *guard;
  if (arm) {
    guard=branch("cbz");
    if (!guard) return {};
    copy=guard->operands.starts_with("w2, ");
    if (!copy && !guard->operands.starts_with("w1, ")) return {};
  } else {
    copy=take("test","edx, edx");
    if (!copy && !take("test","esi, esi")) return {};
    guard=branch("je");
    if (!guard) return {};
  }
  if (pos>=ops.size()) return {};
  // Compiler temporaries may vary. Derive their roles from the decoded byte
  // accesses, and check that every required value survives to its next use.
  const auto loadPos=std::find_if(ops.begin()+pos,ops.end(),[](const Ins *i) {
    return i->byteAccess && !i->byteAccess->store;
  });
  if (loadPos==ops.end() || loadPos+1==ops.end()) return {};
  const Ins &load=**loadPos, &operation=**(loadPos+1);
  const auto &a=*load.byteAccess;
  const Str src=arm ? "x1" : "rsi", dst=arm ? "x0" : "rdi";
  const Str count=arm ? (copy?"w2":"w1") : (copy?"edx":"esi");
  auto firstOperand=[](const Ins &i){ return i.operands.substr(0,i.operands.find(',')); };
  Str remaining;
  if (arm) {
    if (load.mnemonic!="ldrb" || a.postIncrement!=1 || a.displacement || !a.index.empty()) return {};
    if (copy) { if (a.base!=src) return {}; }
    else if (!take("mov",a.base+", x0") || !take("mov","w0, #0")) return {};
    if (pos>=ops.size()) return {};
    remaining=firstOperand(*ops[pos]);
    if (!remaining.starts_with("w") || !take("mov",remaining+", "+count)) return {};
    const Str tmp="x"+a.value.substr(1), counter="x"+remaining.substr(1);
    if (a.value=="wzr" || remaining=="wzr" || !a.value.starts_with("w") ||
        std::set<Str>{tmp,counter,a.base,dst}.size()!=4 ||
        (!copy && (a.base=="x1" || a.base=="x0")) ||
        (!copy && remaining=="w0")) return {};
  } else {
    if (load.mnemonic!="movzx" || a.base!=(copy?src:dst) || a.index.empty() ||
        a.displacement || a.postIncrement) return {};
    remaining=firstOperand(*ops[pos]);
    const std::map<Str,Str> low{{"rax","eax"},{"rcx","ecx"},{"rdx","edx"},{"rsi","esi"},
      {"rdi","edi"},{"r8","r8d"},{"r9","r9d"},{"r10","r10d"},{"r11","r11d"}};
    auto index=low.find(a.index);
    if (index==low.end() || !take("mov",remaining+", "+count) ||
        !take("xor",index->second+", "+index->second) || (!copy && !take("xor","eax, eax"))) return {};
    std::set<Str> live{remaining,index->second,a.value,"edi"};
    live.insert(copy?"esi":"eax");
    if (live.size()!=5) return {};
  }
  if (pos>=ops.size() || ops[pos++]!=&load || pos>=ops.size()) return {};
  if (copy) {
    if (!operation.byteAccess) return {};
    const auto &w=*operation.byteAccess;
    if (!w.store || w.base!=dst || w.displacement || w.index!=a.index || w.postIncrement!=a.postIncrement) return {};
    const std::map<Str,Str> lowByte{{"eax","al"},{"ecx","cl"},{"edx","dl"},{"esi","sil"},{"edi","dil"},
      {"r8d","r8b"},{"r9d","r9b"},{"r10d","r10b"},{"r11d","r11b"}};
    if (arm ? w.value!=a.value : !lowByte.contains(a.value) || lowByte.at(a.value)!=w.value) return {};
    ++pos;
  } else if (!take("add",arm ? "w0, w0, "+a.value : "eax, "+a.value)) return {};
  if (arm) {
    Str counter="x"+remaining.substr(1);
    if (!take("subs",counter+", "+counter+", #1")) return {};
  } else {
    const std::map<Str,Str> wide{{"eax","rax"},{"ecx","rcx"},{"edx","rdx"},{"esi","rsi"},
      {"edi","rdi"},{"r8d","r8"},{"r9d","r9"},{"r10d","r10"},{"r11d","r11"}};
    if (!wide.contains(remaining) || !take("inc",a.index) ||
        !take("cmp",wide.at(remaining)+", "+a.index)) return {};
  }
  auto back=branch(arm?"b.ne":"jne");
  if (!back || back->target!=load.va || pos==ops.size()) return {};
  U exit=ops[pos]->va;
  if (!exits(frame)) return {};
  if (copy) { if (guard->target!=exit) return {}; }
  else if (pos==ops.size() || guard->target!=ops[pos]->va ||
           !(arm?take("mov","w0, #0"):take("xor","eax, eax")) || !exits(frame)) return {};
  if (pos!=ops.size()) return {};
  return BufferFunction{copy,load.va,operation.va,back->va,exit,a.base,dst,a.value,a.index,
                        arm ? "x"+remaining.substr(1) : remaining};
}
} // namespace ghost
