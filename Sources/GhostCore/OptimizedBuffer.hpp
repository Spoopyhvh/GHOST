#pragma once
#include "WholeBuffer.hpp"
#include <CommonCrypto/CommonDigest.h>

namespace ghost {
// A fully unrolled forward byte copy may use a different temporary on each
// iteration. Demand an adjacent load/store pair before advancing the offset
// so the recovered source keeps the original overlapping-buffer behavior.
inline unsigned unrolledCopySize(const Image &m, std::span<const Ins> code) {
  const bool arm=m.arch=="arm64";
  if (code.size()<5 || code.size()>140 || (arm ? m.format!="Mach-O 64" :
      m.arch!="x86_64" || (m.format!="Mach-O 64" && m.format!="ELF64"))) return 0;
  size_t begin=0,end=code.size();
  while (end && code[end-1].mnemonic=="nop") --end;
  if (!end || code[end-1].mnemonic!="ret" || !code[end-1].operands.empty()) return 0;
  --end;
  if (!arm && end>=3 && code[0].mnemonic=="push" && code[0].operands=="rbp" &&
      code[1].mnemonic=="mov" && code[1].operands=="rbp, rsp" &&
      code[end-1].mnemonic=="pop" && code[end-1].operands=="rbp") { begin=2; --end; }
  if (end<begin+4 || (end-begin)%2) return 0;
  for (size_t i=0;i<code.size();++i)
    if (code[i].needsRelocation || (i && code[i-1].va+code[i-1].size!=code[i].va)) return 0;
  static const std::map<Str,Str> byte{{"eax","al"},{"ecx","cl"},{"edx","dl"},{"r8d","r8b"},
    {"r9d","r9b"},{"r10d","r10b"},{"r11d","r11b"}};
  for (size_t i=begin;i<end;i+=2) {
    const auto &load=code[i].byteAccess,&store=code[i+1].byteAccess;
    if (!load || !store || load->store || !store->store || !load->index.empty() ||
        !store->index.empty() || load->postIncrement || store->postIncrement ||
        load->displacement!=int64_t((i-begin)/2) || store->displacement!=load->displacement ||
        load->base!=(arm?"x1":"rsi") || store->base!=(arm?"x0":"rdi")) return 0;
    if (arm) {
      const Str &r=load->value;
      if (r!=store->value || !r.starts_with("w") || r=="w0" || r=="w1" || r=="wzr" ||
          (r.size()>=3 && r.substr(1)>="18")) return 0;
    } else if (!(byte.contains(load->value) && byte.at(load->value)==store->value) &&
               !(load->value==store->value && (store->value=="al" || store->value=="cl" || store->value=="dl" ||
                 store->value=="r8b" || store->value=="r9b" || store->value=="r10b" || store->value=="r11b"))) return 0;
  }
  return unsigned((end-begin)/2);
}
// Position-independent signatures for previously verified Clang loop idioms.
// Keep the complete prologue, guards, vector body, reduction, tail and exits.
// Only padding and the encoding distance of internal branches are normalized.
struct BufferIdiom {
  const char *arch, *fingerprint;
  bool copy;
  size_t load, operation, backedge, exit;
};
inline std::optional<BufferFunction> optimizedBuffer(const Image &m,std::span<const Ins> code) {
  if (m.format!="Mach-O 64" || (m.arch!="arm64" && m.arch!="x86_64") ||
      code.size()<20 || code.size()>160) return {};
  Vec<const Ins *> ops;
  std::map<U,size_t> position;
  bool vector=false;
  for (size_t i=0;i<code.size();++i) {
    const auto &op=code[i];
    if (op.needsRelocation || (i && code[i-1].va+code[i-1].size!=op.va)) return {};
    position[op.va]=ops.size();
    if (op.mnemonic=="nop") continue;
    ops.push_back(&op);
    vector |= op.mnemonic=="udot" || op.mnemonic=="pmovzxbd" ||
              op.mnemonic=="movups" || op.mnemonic=="ldp";
  }
  if (!vector) return {};
  Str shape;
  for (const auto *op:ops) {
    if (op->flow=="conditional" || op->flow=="jump") {
      if (!op->direct || !position.contains(op->target)) return {};
      const auto comma=op->operands.rfind(',');
      shape+=op->mnemonic+" "+(comma==Str::npos ? "" : op->operands.substr(0,comma+1))+
             "@"+std::to_string(position.at(op->target));
    } else shape+=op->bytes;
    shape+='\n';
  }
  unsigned char digest[CC_SHA256_DIGEST_LENGTH];
  CC_SHA256(shape.data(),static_cast<CC_LONG>(shape.size()),digest);
  Str hex;
  for (auto b:digest) {
    constexpr char digits[]="0123456789abcdef";
    hex+=digits[b>>4]; hex+=digits[b&15];
  }
  static constexpr BufferIdiom idioms[] = {
    {"arm64","3ab7b26d25ece6505a59ef8e8afee0c0db4e412c5350bd13c725459f353ab903",false,23,25,30,62},
    {"arm64","1fee5a266370eee0196f31d76b11e7cb801fb4fda6ba0d76ded13f7161f65db2",true,16,18,21,44},
    {"x86_64","9bb3653cace3c0201a2cbf729ad700f188e0f0562a3e6a8c778f80aca924b414",false,18,20,24,39},
    {"x86_64","2193013a48eddb02a681c5ced6e8463a237bd41cf4ef78758daae808136e20de",true,22,24,28,68},
  };
  for (auto &s:idioms) if (m.arch==s.arch && hex==s.fingerprint)
    return BufferFunction{s.copy,ops[s.load]->va,ops[s.operation]->va,ops[s.backedge]->va,
      ops[s.exit]->va,"source","destination","byte","index","count"};
  return {};
}
}
