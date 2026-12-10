#pragma once
#include "Model.hpp"
#include <charconv>

namespace ghost {
struct SavedCallValue {U store, call, load; int offset; unsigned argument;};
struct StackCallResult {Vec<SavedCallValue> values; bool complete=false;unsigned argument=0;};

// Restrict the callee proof to straight-line arithmetic on volatile integer
// registers. Only ret may touch the control stack. Reject relocated targets.
inline bool registerLeaf(const Analysis &analysis,U target,bool arm) {
  auto it=std::lower_bound(analysis.ins.begin(),analysis.ins.end(),target,
                           [](const Ins &i,U pc){return i.va<pc;});
  U expected=target;
  for(unsigned n=0;it!=analysis.ins.end() && n<32;++it,++n){
    if(it->va!=expected || it->needsRelocation)return false;
    expected+=it->size;
    if(it->mnemonic=="ret" && it->operands.empty())return true;
    if(it->flow!="next" || (it->mnemonic!="mov" && it->mnemonic!="add" &&
        it->mnemonic!="sub" && it->mnemonic!="xor" && it->mnemonic!="eor"))return false;
    // Check every operand, including absolute memory with no base register.
    Str args=it->operands;
    for(size_t pos=0;pos<args.size();){
      size_t end=args.find(", ",pos);
      Str r=args.substr(pos,end==Str::npos?end:end-pos);
      static const std::set<Str> x86{"eax","ecx","edx","esi","edi","r8d","r9d","r10d","r11d"};
      bool reg=x86.contains(r);
      if(arm){reg=false;for(unsigned j=0;j<=17;++j)if(r=="w"+std::to_string(j)){reg=true;break;}}
      if(!reg){
        if(pos==0)return false;
        if(r.starts_with("#"))r.erase(0,1);
        int base=r.starts_with("0x")?16:10;
        auto first=r.data()+(base==16?2:0),last=r.data()+r.size();
        U value;auto [p,ec]=std::from_chars(first,last,value,base);
        if(ec!=std::errc{} || p!=last)return false;
      }
      if(end==Str::npos)break;
      pos=end+2;
    }
  }
  return false;
}

inline StackCallResult recoverStackCall(const Image &m,const Analysis &a,std::span<const Ins> code){
  StackCallResult result;
  const bool arm=m.arch=="arm64";
  if(m.format!="Mach-O 64" || (!arm && m.arch!="x86_64") || code.size()>96 ||
     std::none_of(code.begin(),code.end(),[](const Ins&i){return i.flow=="call";}))return result;
  for(size_t n=1;n<code.size();++n)
    if(code[n].va!=code[n-1].va+code[n-1].size)return result;
  size_t i=0;
  auto take=[&](const Str &op,const Str &args){
    if(i>=code.size() || code[i].needsRelocation || code[i].mnemonic!=op || code[i].operands!=args)return false;
    ++i;return true;
  };
  if(!arm && !(take("push","rbp") && take("mov","rbp, rsp")))return result;
  const Str prefix=arm?"sp, sp, #":"rsp, ";
  if(i==code.size() || code[i].needsRelocation || code[i].mnemonic!="sub" || !code[i].operands.starts_with(prefix))return result;
  const Str allocation=code[i++].operands;
  auto digits=allocation.substr(prefix.size());
  int base=digits.starts_with("0x")?16:10, size=0;
  auto [p,ec]=std::from_chars(digits.data()+(base==16?2:0),digits.data()+digits.size(),size,base);
  if(ec!=std::errc{} || p!=digits.data()+digits.size() || size<=0 || size>65536 || size%16)return result;
  const Vec<Str> args=arm?Vec<Str>{"w0","w1","w2","w3","w4","w5","w6","w7"}:
                           Vec<Str>{"edi","esi","edx","ecx","r8d","r9d"};
  std::map<int,std::pair<U,unsigned>> slots;
  std::optional<int> link;
  bool restored=false;
  std::optional<U> call;
  for(;i<code.size();++i){
    const auto &ins=code[i];
    if(ins.needsRelocation)return result;
    if(ins.flow=="call"){
      if(call || !ins.direct || (arm && !link) || !registerLeaf(a,ins.target,arm))return result;
      call=ins.va;continue;
    }
    if(ins.mnemonic=="add" && ins.operands==allocation)break;
    if(!ins.stack || (!arm && ins.mnemonic!="mov"))return result;
    const auto &s=*ins.stack;
    int offset=s.offset;
    if(offset<(arm?0:-size) || offset>(arm?size:0)-int(s.bytes) || offset%int(s.bytes))return result;
    if(arm && s.bytes==8 && (s.reg=="lr" || s.reg=="x30")){
      if(s.store && !call && !link && !slots.contains(offset) && !slots.contains(offset+4))link=offset;
      else if(!s.store && call && link==offset)restored=true;
      else return result;
    }else if(s.bytes==4 && (!link || (offset!=*link && offset!=*link+4))){
      if(s.store && !call){
        auto arg=std::find(args.begin(),args.end(),s.reg);
        if(arg==args.end())return result;
        slots[offset]={ins.va,unsigned(arg-args.begin())};
      }else if(!s.store && call && slots.contains(offset) && s.reg==(arm?"w0":"eax")){
        auto [store,arg]=slots.at(offset); result.argument=arg;
        result.values.push_back({store,*call,ins.va,offset,arg});
      }else return result;
    }else return result;
  }
  if(!result.values.empty() && (!arm || restored) && take("add",allocation) &&
     (arm || take("pop","rbp")) && take("ret","")){
    while(take("nop","")){}
    result.complete=i==code.size();
  }
  return result;
}
}
