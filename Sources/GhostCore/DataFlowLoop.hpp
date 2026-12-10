#pragma once
#include "Model.hpp"
#include <charconv>
#include <regex>

namespace ghost {
struct FlowLine { U pc; Str text; };
struct FlowStep {
  U pc;
  Str text, dest;
  Vec<Str> reads;
  std::optional<U> jump;
  bool conditional=false, returns=false, byte=false, wideCount=false, narrowResult=false;
};
struct FlowRegister { Str name; bool narrow; };
inline std::optional<FlowRegister> flowRegister(const Str &s,bool arm) {
  if (arm) {
    if (s.size()<2 || (s.front()!='x' && s.front()!='w')) return {};
    unsigned n=0;
    auto [end,e]=std::from_chars(s.data()+1,s.data()+s.size(),n);
    if(e==std::errc{} && end==s.data()+s.size() && n<=17)
      return FlowRegister{"v"+std::to_string(n),s.front()=='w'};
    return {};
  }
  static const std::map<Str,Str> names{{"rax","eax"},{"rdx","edx"},{"rcx","ecx"},{"rsi","esi"},
    {"rdi","edi"},{"r8","r8d"},{"r9","r9d"},{"r10","r10d"},{"r11","r11d"}};
  for (auto &[wide,low]:names) if(s==wide || s==low) return FlowRegister{wide,s==low};
  return {};
}

// Lift a bounded leaf with a single natural loop. Register definitions are
// checked by forward intersection over all incoming edges, including the
// backedge. Preserve narrowing at each definition and indexed byte access.
inline Vec<FlowLine> dataFlowLoop(const Image &m,std::span<const Ins> code) {
  bool arm=m.arch=="arm64";
  if(code.size()<6 || code.size()>128 || !(arm ? m.format=="Mach-O 64" :
      m.arch=="x86_64" && (m.format=="ELF64" || m.format=="Mach-O 64"))) return {};
  if(std::none_of(code.begin(),code.end(),[](const Ins&i){return i.direct && i.target<i.va && i.flow=="conditional";}))return {};
  Vec<FlowStep> steps;
  const Str ptr=arm?"v0":"rdi", count=arm?"v1":"rsi", result=arm?"v0":"rax";
  size_t loopHead=0,loopTail=0;
  std::map<U,size_t> indices;
  std::set<Str> variables{ptr,count};
  bool sawLoad=false,frame=false;
  for(size_t n=0;n<code.size();++n) {
    const auto &ins=code[n];
    if(ins.needsRelocation || (n && code[n-1].va+code[n-1].size!=ins.va))return {};
    auto &s=steps.emplace_back(); s.pc=ins.va; indices[s.pc]=n;
    const Str &op=ins.mnemonic,&args=ins.operands;
    if(op=="nop")continue;
    if(!arm && n==0 && op=="push" && args=="rbp" && code[1].mnemonic=="mov" && code[1].operands=="rbp, rsp"){frame=true;continue;}
    if(frame && n==1)continue;
    if(frame && op=="pop" && args=="rbp" && n+1<code.size() && code[n+1].mnemonic=="ret")continue;
    if(op=="ret" && args.empty()){
      if(frame && (n==0 || code[n-1].mnemonic!="pop"))return {};
      s.returns=true;s.reads={result};s.text="return (unsigned int)"+result+";";continue;
    }
    Vec<Str> a;
    for(size_t p=0;p<args.size();){auto e=args.find(", ",p);a.push_back(args.substr(p,e==Str::npos?e:e-p));if(e==Str::npos)break;p=e+2;}
    auto use=[&](const Str &arg)->Str{
      if(auto r=flowRegister(arg,arm)){if(r->name==count && !r->narrow)s.wideCount=true;s.reads.push_back(r->name);return (r->narrow?"(unsigned int)":"")+r->name;}
      Str imm=arg.starts_with("#")?arg.substr(1):arg;
      unsigned long long v=0;
      int base=imm.starts_with("0x")?16:10;
      auto [end,err]=std::from_chars(imm.data()+(base==16?2:0),imm.data()+imm.size(),v,base);
      if(err==std::errc{} && end==imm.data()+imm.size())return std::to_string(v)+"ULL";
      return {};
    };
    if(ins.direct && (op=="b" || op=="jmp")){s.jump=ins.target;continue;}
    if(ins.direct && (op=="cbz" || op=="cbnz") && arm && a.size()==2){
      auto v=use(a[0]);if(v.empty())return {};s.text=v+(op=="cbz"?" == 0":" != 0");s.conditional=true;s.jump=ins.target;continue;
    }
    if(op=="cmp" || (!arm && op=="test")){
      if(a.size()!=2 || n+1==code.size())return {};
      auto next=code[n+1].mnemonic;
      if(next!="b.ne" && next!="b.eq" && next!="jne" && next!="je")return {};
      Str x=use(a[0]),y=use(a[1]);if(x.empty()||y.empty())return {};
      s.dest="equal";variables.insert(s.dest);
      s.text="equal = "+(op=="cmp"?x+" == "+y:"("+x+" & "+y+") == 0")+";";continue;
    }
    if(ins.direct && (op=="b.ne" || op=="b.eq" || op=="jne" || op=="je")){
      if(!n || (code[n-1].mnemonic!="cmp" && code[n-1].mnemonic!="test"))return {};
      s.reads={"equal"};s.text=(op=="jne"||op=="b.ne")?"!equal":"equal";s.conditional=true;s.jump=ins.target;continue;
    }
    if(a.size()<2)return {};
    auto dest=flowRegister(a[0],arm);if(!dest)return {};
    Str expr;
    if(op=="ldrb" || op=="movzx"){
      Str base,index;long long displacement=0;
      if(ins.byteAccess && !ins.byteAccess->store && !ins.byteAccess->postIncrement){
        base=ins.byteAccess->base;index=ins.byteAccess->index;displacement=ins.byteAccess->displacement;
      } else if(arm && op=="ldrb"){
        static const std::regex indexed(R"((w\d+), \[(x\d+), (w\d+), uxtw\])");
        std::smatch match;if(!std::regex_match(args,match,indexed))return {};
        base=match[2];index=match[3];
      }else return {};
      auto b=flowRegister(base,arm);if(!b || b->name!=ptr)return {};
      Str idx=index.empty()?"0":use(index);if(idx.empty())return {};
      s.reads.push_back(ptr);s.byte=true;sawLoad=true;
      expr="((const unsigned char *)"+ptr+")["+idx+" + ("+std::to_string(displacement)+")]";
    } else if(op=="mov" && a.size()==2)expr=use(a[1]);
    else if(!arm && op=="xor" && a.size()==2 && a[0]==a[1])expr="0";
    else if((op=="add" || op=="sub") && a.size()==(arm?3u:2u)){
      Str x=use(a[arm?1:0]),y=use(a.back());if(x.empty()||y.empty())return {};
      expr=x+(op=="add"?" + ":" - ")+y;
    }else if(arm && op=="ubfiz" && a.size()==4 && (a[3]=="#32" || a[3]=="#0x20") && a[2].starts_with("#") && !dest->narrow){
      Str v=use(a[1]),shift=use(a[2]);if(v.empty()||shift.empty()||shift.size()>5 || std::stoul(shift)>31)return {};
      s.wideCount=false;expr="((unsigned long long)(unsigned int)"+v+" << "+shift+")";
    }else if(!arm && op=="lea" && ins.lea && ins.lea->index.empty()){
      auto v=use(ins.lea->base);if(v.empty())return {};expr=v+" + ("+std::to_string(ins.lea->disp)+")";
    }else return {};
    if(expr.empty())return {};
    s.narrowResult=dest->narrow;
    s.dest=dest->name;variables.insert(s.dest);
    s.text=s.dest+" = "+(dest->narrow?"(unsigned int)("+expr+")":expr)+";";
  }
  if(!sawLoad)return {};
  Vec<Vec<size_t>> edges(steps.size());
  bool back=false;
  std::set<size_t> labels;
  for(size_t i=0;i<steps.size();++i){
    auto &s=steps[i];
    if(s.jump){
      if(!indices.contains(*s.jump))return {};
      auto t=indices.at(*s.jump);edges[i].push_back(t);labels.insert(t);
      if(t<=i){if(back || !s.conditional || t==i)return {};loopHead=t;loopTail=i;back=true;}
      if(t && (code[t].mnemonic=="je" || code[t].mnemonic=="jne" || code[t].mnemonic.starts_with("b.")))return {};
    }
    if(!s.returns && (!s.jump || s.conditional) && i+1<steps.size())edges[i].push_back(i+1);
  }
  if(!back)return {};
  for(size_t i=0;i<steps.size();i++)for(auto t:edges[i])
    if((i<loopHead || i>loopTail) && t>loopHead && t<=loopTail)return {};
  using Set=std::set<Str>;
  Vec<std::optional<Set>> incoming(steps.size());
  // Pointer validity and scalar return initialization are tracked separately
  // because x0 is both the pointer argument and the return register.
  incoming[0]=Set{ptr,count,"original_pointer"};
  Vec<size_t> work{0};
  while(!work.empty()){
    auto i=work.back();work.pop_back();Set out=*incoming[i];const auto &s=steps[i];
    for(auto &r:s.reads)if(!out.contains(r))return {};
    if(s.wideCount && !out.contains("defined_count"))return {};
    if(s.dest==count)out.insert("defined_count");
    if(s.byte && !out.contains("original_pointer"))return {};
    if(s.returns && !out.contains("scalar_result"))return {};
    if(s.dest==ptr)out.erase("original_pointer");
    if(s.dest==result){
      if(s.narrowResult)out.insert("scalar_result");else out.erase("scalar_result");
    }
    if(!s.dest.empty())out.insert(s.dest);
    if(edges[i].empty() && !s.returns)return {};
    for(auto t:edges[i]){
      Set merged=out;
      if(incoming[t])std::erase_if(merged,[&](const Str&r){return !incoming[t]->contains(r);});
      if(incoming[t]!=merged){incoming[t]=std::move(merged);work.push_back(t);}
    }
  }
  bool returned=false;
  Vec<FlowLine> lines;
  auto emit=[&](U pc,Str text){lines.push_back({pc,std::move(text)});};
  emit(code.front().va,"unsigned int recovered_"+std::to_string(code.front().va)+"(const unsigned char *buffer, unsigned int count) {");
  Str names;
  for(auto &v:variables){if(!names.empty())names+=", ";names+=v;}
  emit(code.front().va,"  unsigned long long "+names+";");
  emit(code.front().va,"  "+ptr+" = (unsigned long long)buffer; "+count+" = count;");
  for(size_t i=0;i<steps.size();i++){
    if(!incoming[i])continue;
    const auto &s=steps[i];
    if(labels.contains(i))emit(s.pc,"block_"+std::to_string(i)+":");
    if(i==loopHead)emit(s.pc,"  do {");
    Str indent=i>=loopHead && i<=loopTail?"    ":"  ";
    if(i==loopTail)emit(s.pc,"  } while ("+s.text+");");
    else if(s.jump)emit(s.pc,indent+(s.conditional?"if ("+s.text+") ":"")+"goto block_"+std::to_string(indices.at(*s.jump))+";");
    else if(!s.text.empty())emit(s.pc,indent+s.text);
    returned|=s.returns;
  }
  emit(code.back().va,"}");
  return returned?lines:Vec<FlowLine>{};
}
}
