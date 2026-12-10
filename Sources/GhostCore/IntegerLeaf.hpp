#pragma once
#include "Model.hpp"
#include <charconv>
#include <optional>

namespace ghost {
// Closed leaf projections for the little-endian integer ABIs. The byte result
// describes only AL on x86. The store projection describes caller memory.
struct IntegerLeaf {
  Str projection, parameters, returnType;
  Vec<std::pair<U,Str>> body;
};
inline Vec<Str> leafOperands(const Ins &i) {
  Vec<Str> result;
  size_t start=0;
  while(start<i.operands.size()) {
    auto comma=i.operands.find(", ",start);
    result.push_back(i.operands.substr(start,comma==Str::npos?comma:comma-start));
    if(comma==Str::npos)break;
    start=comma+2;
  }
  return result;
}
inline std::optional<unsigned> leafImmediate(Str s) {
  if(s.starts_with("#"))s.erase(0,1);
  int base=s.starts_with("0x")?16:10;
  if(base==16)s.erase(0,2);
  unsigned value=0;
  auto [end,err]=std::from_chars(s.data(),s.data()+s.size(),value,base);
  if(err!=std::errc{} || end!=s.data()+s.size())return {};
  return value;
}
inline std::optional<IntegerLeaf> integerLeaf(const Image &m,const Function &function,std::span<const Ins> code) {
  const bool arm=m.arch=="arm64";
  if(code.empty() || code.front().va!=function.start || code.back().va+code.back().size!=function.end || code.size()>32 || (arm ? m.format!="Mach-O 64" :
     m.arch!="x86_64" || (m.format!="Mach-O 64" && m.format!="ELF64")))return {};
  for(size_t i=0;i<code.size();i++)
    if(code[i].needsRelocation || (i && code[i-1].va+code[i-1].size!=code[i].va))return {};
  while(!code.empty() && code.back().mnemonic=="nop")code=code.first(code.size()-1);
  if(code.empty() || code.back().mnemonic!="ret" || !code.back().operands.empty())return {};
  code=code.first(code.size()-1);
  if(!arm && code.size()>=3 && code[0].mnemonic=="push" && code[0].operands=="rbp" &&
     code[1].mnemonic=="mov" && code[1].operands=="rbp, rsp" &&
     code.back().mnemonic=="pop" && code.back().operands=="rbp")code=code.subspan(2,code.size()-3);
  static const std::set<Str> temporaries={"w1","w2","w3","w4","w5","w6","w7","w8","w9","w10","w11","w12","w13","w14","w15","w16","w17"};
  if(code.size()==2) {
    const auto a=leafOperands(code[0]),b=leafOperands(code[1]);
    bool store=false,load=false;
    if(arm && a.size()==2 && b.size()==2) {
      // x0 carries the pointer, so a store temporary must not alias it.
      store=code[0].mnemonic=="rev" && temporaries.contains(a[0]) && a[1]=="w1" && code[1].mnemonic=="str" && b[0]==a[0] && b[1]=="[x0]";
      load=code[0].mnemonic=="ldr" && (temporaries.contains(a[0]) || a[0]=="w0") && a[1]=="[x0]" &&
           code[1].mnemonic=="rev" && b[0]=="w0" && b[1]==a[0];
    } else if(!arm) {
      store=code[0].mnemonic=="bswap" && code[0].operands=="esi" && code[1].mnemonic=="mov" && code[1].operands=="dword ptr [rdi], esi";
      load=code[0].mnemonic=="mov" && code[0].operands=="eax, dword ptr [rdi]" && code[1].mnemonic=="bswap" && code[1].operands=="eax";
    }
    if(store)return IntegerLeaf{"four-byte store","unsigned char *destination, unsigned value","void",
      {{code[0].va,"unsigned reversed = __builtin_bswap32(value);"},{code[1].va,"__builtin_memcpy(destination, &reversed, 4);"}}};
    if(load)return IntegerLeaf{"32-bit return","const unsigned char *source","unsigned",
      {{code[0].va,"unsigned value; __builtin_memcpy(&value, source, 4);"},{code[1].va,"return __builtin_bswap32(value);"}}};
  }
  if(arm && code.size()==4 && code[0].mnemonic=="lsr" && code[1].mnemonic=="cmp" &&
     code[2].mnemonic=="ccmp" && code[3].mnemonic=="cset") {
    auto a=leafOperands(code[0]),b=leafOperands(code[1]),c=leafOperands(code[2]),d=leafOperands(code[3]);
    if(a.size()!=3 || b.size()<2 || b.size()>3 || c.size()!=4 || d.size()!=2 || a[1]!="w0" || b[0]!="w0" ||
       a[0]!=c[0] || !temporaries.contains(a[0]) ||
       c[3]!="lo" || d[0]!="w0" || (d[1]!="eq" && d[1]!="ne") || (b.size()==3 && b[2]!="lsl #12"))return {};
    auto shift=leafImmediate(a[2]),bound=leafImmediate(b[1]),tag=leafImmediate(c[1]),nzcv=leafImmediate(c[2]);
    if(!shift || *shift>=32 || !bound || *bound>4095 || !tag || *tag>31 || !nzcv || *nzcv>15)return {};
    const bool eq=d[1]=="eq",fallback=bool(*nzcv & 4)==eq;
    return IntegerLeaf{"32-bit predicate return","unsigned value","unsigned",
      {{code[0].va,"unsigned shifted = value >> "+std::to_string(*shift)+";"},
       {code[1].va,"unsigned below = value < "+std::to_string(*bound << (b.size()==3?12:0))+"u;"},
       {code[2].va,"unsigned equal = shifted == "+std::to_string(*tag)+"u;"},
       {code[3].va,"return below ? "+Str(eq?"equal":"!equal")+" : "+(fallback?"1u;":"0u;")}}};
  }
  if(!arm && code.size()==7 && code[0].mnemonic=="mov" && code[0].operands=="eax, edi" &&
     code[1].mnemonic=="and" && code[2].mnemonic=="cmp" &&
     (code[3].mnemonic=="setne" || code[3].mnemonic=="sete") && code[3].operands=="cl" &&
     code[4].mnemonic=="cmp" && code[5].mnemonic=="setb" && code[5].operands=="al" &&
     (code[6].mnemonic=="and" || code[6].mnemonic=="or") && code[6].operands=="al, cl") {
    auto mask=leafOperands(code[1]),tag=leafOperands(code[2]),bound=leafOperands(code[4]);
    if(mask.size()!=2 || tag.size()!=2 || bound.size()!=2 || mask[0]!="eax" || tag[0]!="eax" || bound[0]!="edi")return {};
    auto msk=leafImmediate(mask[1]),t=leafImmediate(tag[1]),max=leafImmediate(bound[1]);
    if(!msk || !t || !max)return {};
    return IntegerLeaf{"low-byte predicate return","unsigned value","unsigned char",
      {{code[1].va,"unsigned masked = value & "+std::to_string(*msk)+"u;"},
       {code[3].va,"unsigned match = masked "+Str(code[3].mnemonic=="sete"?"==":"!=")+" "+std::to_string(*t)+"u;"},
       {code[5].va,"unsigned below = value < "+std::to_string(*max)+"u;"},
       {code[6].va,"return below "+Str(code[6].mnemonic=="and"?"&":"|")+" match;"}}};
  }
  return {};
}
}
