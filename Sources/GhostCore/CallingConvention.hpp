#pragma once
#include "Model.hpp"
namespace ghost::besteffort {
// Registers a call must preserve and may use for arguments. GHOST does not
// check that a callee follows the platform convention, so everything derived
// from this table is inferred. Without a convention a call clobbers everything.
struct Convention {
  Str name;
  std::set<Str> kept;     // the whole register survives
  std::set<Str> keptLow;  // only the low `lowBits` survive
  unsigned lowBits = 0;
  Vec<Str> integers, vectors; // argument registers in order
  Vec<Str> results;           // first result register, then the others
  Str secondIntegerResult;   // can be known without a complete calling convention
  bool positional = false;    // integer and vector registers share slots
  int64_t redZone = 0;        // bytes below the stack pointer that stay valid
  int64_t shadow = 0;         // bytes above it that belong to a callee
  bool known() const { return !name.empty(); }
};
inline Convention callingConvention(const Str &arch, const Str &format) {
  auto numbered = [](const Str &prefix, int from, int to) {
    Vec<Str> out;
    for (int n = from; n <= to; n++)
      out.push_back(prefix + std::to_string(n));
    return out;
  };
  auto set = [](const Vec<Str> &list) { return std::set<Str>(list.begin(), list.end()); };
  Convention c;
  if (arch == "arm64" && (format == "Mach-O 64" || format == "ELF64")) {
    c.name = format == "ELF64" ? "standard ARM64" : "Apple ARM64";
    c.kept = set(numbered("x", 19, 29));
    c.kept.insert("sp");
    c.keptLow = set(numbered("v", 8, 15));
    c.lowBits = 64;
    c.redZone = format == "ELF64" ? 0 : 128;
    c.integers = numbered("x", 0, 7);
    c.vectors = numbered("v", 0, 7);
    c.results = {"x0", "x1", "v0", "v1", "v2", "v3"};
    if (format == "Mach-O 64") c.secondIntegerResult = "x1";
  } else if (arch == "arm64" && format == "PE32+") {
    // Only the second integer result is used here. Keep calls, argument
    // locations and preservation on Microsoft ARM64 unknown.
    c.secondIntegerResult = "x1";
  } else if (arch == "x86_64" && (format == "Mach-O 64" || format == "ELF64")) {
    c.name = "System V x86-64";
    c.kept = {"rbx", "rbp", "rsp", "r12", "r13", "r14", "r15"};
    c.integers = {"rdi", "rsi", "rdx", "rcx", "r8", "r9"};
    c.vectors = numbered("xmm", 0, 7);
    c.redZone = 128;
    c.results = {"rax", "rdx", "xmm0", "xmm1"};
    c.secondIntegerResult = "rdx";
  } else if (arch == "x86_64" && format.starts_with("PE")) {
    c.name = "Microsoft x64";
    c.kept = {"rbx", "rbp", "rsp", "rdi", "rsi", "r12", "r13", "r14", "r15"};
    // The upper YMM and ZMM parts are volatile.
    c.keptLow = set(numbered("xmm", 6, 15));
    c.lowBits = 128;
    c.integers = {"rcx", "rdx", "r8", "r9"};
    c.vectors = numbered("xmm", 0, 3);
    c.results = {"rax", "xmm0"};
    c.positional = true;
    c.shadow = 32;
  }
  return c;
}
} // namespace ghost::besteffort
