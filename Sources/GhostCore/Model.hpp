#include <optional>
#pragma once
#include <algorithm>
#include <array>
#include <cstdint>
#include <cstring>
#include <limits>
#include <map>
#include <set>
#include <span>
#include <stdexcept>
#include <string>
#include <vector>
namespace ghost {
// Counts changes in decoding or function starts that can move a function
// boundary. A saved report with another number, or none, came from an engine
// whose functions may not match. 1: 9.x and early 10.0, not recorded.
// 2: decoding restarts at trusted starts. 3: FEAT_PAuth_LR is decoded.
inline constexpr int boundaryRevision = 3;
using U = uint64_t;
using Str = std::string;
template <class T> using Vec = std::vector<T>;
inline void require(bool valid, const char *reason) {
  if (!valid)
    throw std::runtime_error(reason);
}
struct Reader {
  std::span<const uint8_t> data;
  bool big = false;
  auto range(U off, U size) const {
    require(off <= data.size() && size <= data.size() - off,
            "range exceeds input");
    return data.subspan(off, size);
  }
  U num(U off, unsigned size) const {
    auto bytes = range(off, size);
    U n = 0;
    for (unsigned i = 0; i < size; i++)
      n = (n << 8) | bytes[big ? i : size - 1 - i];
    return n;
  }
  Str name(U off, U limit) const {
    auto bytes = range(off, std::min<U>(limit, 512));
    Str result;
    for (auto c : bytes) {
      if (!c)
        break;
      result += c >= 32 && c < 127 ? char(c) : '?';
    }
    return result;
  }
};
struct Section {
  Str name, segment;
  U va, size, offset, fileSize;
  bool exec;
  unsigned permissions;
  bool literal16 = false;
  bool linkedConstant = false;
};
struct Symbol {
  enum class Code { candidate, function, excluded };
  Str name, kind;
  U va;
  Code code = Code::candidate;
  std::optional<U> importNameVA;
};
// One function, or part of one, described by unwind information.
struct UnwindRange {
  U start = 0, end = 0;
  Str source;
  bool functionStart = true, dwarf = false;
  struct Row { U pc; Str reg; int64_t cfa; }; // caller's pointer = reg + cfa
  Vec<Row> rows;
};
struct Image {
  Reader file;
  Str format, arch, uuid;
  U base = 0, entry = 0, sliceOffset = 0;
  bool hasEntry = false;
  Vec<Str> slices, libraries;
  Vec<Section> sections, segments;
  struct LinkeditRecord {
    Str command;
    U offset, size;
  };
  Vec<LinkeditRecord> metadataCommands;
  bool metadataCommandsTruncated = false;
  struct Relocation {
    Str section;
    U offset, info;
  };
  Vec<Relocation> relocations;
  std::set<U>
      pendingFixups; // File offsets requiring relocation in an object file.
  Vec<Symbol> symbols;
  std::map<U, Str> starts;
  bool relocatable = false;
  Vec<UnwindRange> unwind; // sorted by start
  std::map<U, U> dataInCode; // data inside code sections: start, end
  // Exact import names by stub address, by pointer slot, and by the address
  // of the relocated field in an object file.
  std::map<U, Str> importStubs, importSlots, importCalls;
  void section(Section s) {
    require(sections.size() < 4096 && s.size <= UINT64_MAX - s.va,
            "section limits exceeded");
    file.range(s.offset, s.fileSize);
    sections.push_back(s);
  }
};
Image parse(Reader r, Str mode, unsigned slice);
struct Ins {
  U va, offset;
  unsigned size;
  Str bytes, mnemonic, operands, flow;
  bool direct = false;
  U target = 0;
  Vec<Str> reads, writes;
  Vec<U> dataRefs;
  struct ByteAccess {
    Str value, base, index;
    int64_t displacement, postIncrement;
    bool store;
  };
  std::optional<ByteAccess> byteAccess;
  Str memoryBase;
  struct StackAccess {
    Str reg;
    int offset;
    bool store;
    unsigned bytes;
    bool memoryFirst = false;
  };
  std::optional<StackAccess> stack;
  struct EffectiveAddress {
    Str dest, base, index;
    unsigned scale;
    int64_t disp;
  };
  std::optional<EffectiveAddress> lea;
  bool needsRelocation = false;
  bool indirectOperand = false;
  bool afterPACM = false; // ARM64: the previous instruction is PACM
};
struct Function {
  U start, end;
  Str name, source;
  Vec<U> blocks;
  Str noCode = {}; // why a listed start has no valid code
};
// An instruction that covers a trusted function start and was kept whole.
struct Crossing {
  U start, instruction;
  Str source, reason;
};
struct Analysis {
  Vec<Ins> ins, recursive;
  Vec<Function> funcs;
  Vec<Crossing> crossings;
  std::map<U, Vec<U>> directReferences; // resolved ARM64 B/BL and x86-64 CALL sites by destination
  bool truncated = false, recursiveTruncated = false;
};
// The recursive listing serves the report only.
Analysis analyze(const Image &, unsigned limit = 32768, bool recursive = true);
} // namespace ghost
