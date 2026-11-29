#include "GhostCore.h"
#include "Lift.hpp"
#include "Semantics.hpp"
#include "SnapshotJSON.hpp"
#include <CommonCrypto/CommonDigest.h>
#import <Foundation/Foundation.h>
#include <cstdlib>
#include <cxxabi.h>
#include <memory>
using namespace ghost;
static NSString *str(const Str &s) {
  return [NSString stringWithUTF8String:s.c_str()];
}
static NSString *hex(U v) {
  return
      [NSString stringWithFormat:@"0x%llx", static_cast<unsigned long long>(v)];
}
static NSMutableArray *list() { return [NSMutableArray array]; }
static NSDictionary *machoMetadata(const Image &image) {
  auto sections = list(), selectors = list(), classNames = list(),
       linkedit = list();
  U scanRemaining = 1024 * 1024;
  bool truncated = false;
  size_t malformed = 0;
  for (const auto &section : image.sections) {
    const auto &name = section.name;
    bool selectorList = name == "__objc_methname";
    bool classNameList = name == "__objc_classname";
    NSString *kind = name.starts_with("__objc_")     ? @"objective-c"
                     : name.starts_with("__swift5_") ? @"swift"
                     : name == "__unwind_info" || name == "__eh_frame" ||
                             name == "__compact_unwind"
                         ? @"unwind"
                     : section.segment == "__DWARF" ? @"dwarf"
                                                    : nil;
    if (!kind)
      continue;
    [sections addObject:@{
      @"kind" : kind,
      @"name" : str(name),
      @"segment" : str(section.segment),
      @"offset" : hex(section.offset + image.sliceOffset),
      @"address" : hex(section.va),
      @"size" : hex(section.fileSize),
      @"status" : selectorList || classNameList ? @"cstring pool" : @"observed"
    }];
    if (!selectorList && !classNameList)
      continue;
    auto collection = selectorList ? selectors : classNames;
    auto bytes = image.file.range(section.offset,
                                  std::min(section.fileSize, scanRemaining));
    scanRemaining -= bytes.size();
    truncated |= bytes.size() < section.fileSize;
    for (size_t start = 0; start < bytes.size();) {
      if (collection.count >= 4096) {
        truncated = true;
        break;
      }
      auto zero = std::find(bytes.begin() + start, bytes.end(), 0);
      if (zero == bytes.end()) {
        if (bytes.size() == section.fileSize)
          malformed++;
        break;
      }
      auto size = size_t(zero - bytes.begin()) - start;
      if (size) {
        NSString *display =
            size <= 512 ? [[NSString alloc] initWithBytes:bytes.data() + start
                                                   length:size
                                                 encoding:NSUTF8StringEncoding]
                        : nil;
        if (display)
          [collection addObject:@{
            @"name" : display,
            @"address" : hex(section.va + start),
            @"offset" : hex(section.offset + image.sliceOffset + start),
            @"section" : str(name),
            @"segment" : str(section.segment)
          }];
        else
          malformed++;
      }
      start += size + 1;
    }
  }
  for (const auto &command : image.metadataCommands) {
    NSMutableDictionary *item = [@{
      @"name" : str(command.command),
      @"offset" : hex(command.offset + image.sliceOffset),
      @"size" : hex(command.size),
      @"status" : command.command == "LC_FUNCTION_STARTS" ? @"decoded"
                                                          : @"observed"
    } mutableCopy];
    if (command.command == "LC_DYLD_CHAINED_FIXUPS") {
      if (command.size < 28) {
        item[@"status"] = @"malformed header";
      } else {
        Reader header{image.file.range(command.offset, command.size),
                      image.file.big};
        U version = header.num(0, 4);
        U starts = header.num(4, 4), imports = header.num(8, 4),
          names = header.num(12, 4), count = header.num(16, 4);
        item[@"status"] = version ? @"unsupported header version"
                          : starts >= command.size || imports > command.size ||
                                  names > command.size
                              ? @"malformed header offsets"
                              : @"header decoded";
        item[@"header"] = @{
          @"version" : @(version),
          @"startsOffset" : hex(starts),
          @"importsOffset" : hex(imports),
          @"symbolsOffset" : hex(names),
          @"importCount" : @(count),
          @"importFormat" : @(header.num(20, 4)),
          @"symbolsFormat" : @(header.num(24, 4))
        };
      }
    }
    [linkedit addObject:item];
  }
  return @{
    @"status" : @"observed",
    @"sections" : sections,
    @"selectors" : selectors,
    @"classNames" : classNames,
    @"linkedit" : linkedit,
    @"stringPoolsTruncated" : @(truncated),
    @"malformedOrOverlongStrings" : @(malformed),
    @"loadCommandsTruncated" : @(image.metadataCommandsTruncated)
  };
}
struct SymbolNames {
  NSMutableDictionary *cache = [NSMutableDictionary dictionary];
  size_t attempts = 0;
  bool limited = false;
  NSString *demangle(const Str &name) {
    const size_t prefix = name.starts_with("__Z") ? 1 : 0;
    if (!name.starts_with("_Z") && !prefix)
      return nil;
    // Substitution and template references can expand disproportionately.
    // Allow fixed standard-library substitutions and bounded unsubstituted
    // names.
    if (name.size() > 256)
      return nil;
    NSString *key = str(name);
    if (id result = cache[key])
      return result == NSNull.null ? nil : result;
    for (size_t i = prefix + 2; i < name.size(); i++) {
      if (name[i] == 'T' ||
          (name[i] == 'S' &&
           (i + 1 == name.size() || !Str("tabsiod").contains(name[i + 1]))))
        return nil;
    }
    if (attempts == 2048) {
      limited = true;
      return nil;
    }
    attempts++;
    int status = 0;
    auto result = std::unique_ptr<char, decltype(&std::free)>(
        abi::__cxa_demangle(name.c_str() + prefix, nullptr, nullptr, &status),
        std::free);
    NSString *decoded =
        status == 0 && result && std::strlen(result.get()) <= 2048
            ? [NSString stringWithUTF8String:result.get()]
            : nil;
    cache[key] = decoded ?: NSNull.null;
    return decoded;
  }
};
static NSDictionary *snapshot(const Image &m, const Analysis &a,
                              unsigned budget, const char *mode, unsigned slice) {
  auto sections = list(), symbols = list(), ins = list(), functions = list(),
       strings = list(), libs = list(), archs = list(), refs = list();
  std::map<U, const Ins *> byEnd;
  SymbolNames symbolNames;
  size_t scanBudget = 32 * 1024 * 1024;
  for (auto &s : m.sections) {
    [sections addObject:@{
      @"name" : str(s.name),
      @"segment" : str(s.segment),
      @"address" : hex(s.va),
      @"size" : hex(s.size),
      @"offset" : hex(s.offset + m.sliceOffset),
      @"fileSize" : hex(s.fileSize),
      @"permissions" : @(s.permissions),
      @"code" : @(s.exec)
    }];
    if (s.exec ||
        !(s.name == "__cstring" || s.name == ".rodata" || s.name == ".rdata"))
      continue;
    auto bytes = m.file.range(s.offset, std::min<U>(scanBudget, s.fileSize));
    scanBudget -= bytes.size();
    size_t begin = 0;
    for (size_t i = 0; i < bytes.size() && strings.count < 4096; i++) {
      if (bytes[i] >= 32 && bytes[i] < 127)
        continue;
      if (bytes[i] == 0 && i - begin >= 4)
        [strings addObject:@{
          @"address" : hex(s.va + begin),
          @"text" : str(m.file.name(s.offset + begin, i - begin)),
          @"length" : @(i - begin)
        }];
      begin = i + 1;
    }
  }
  for (auto &s : m.symbols) {
    NSMutableDictionary *row = [@{
      @"name" : str(s.name),
      @"kind" : str(s.kind),
      @"address" : s.kind == "import" ? NSNull.null : hex(s.va)
    } mutableCopy];
    if (auto readable = symbolNames.demangle(s.name))
      row[@"demangledName"] = readable;
    [symbols addObject:row];
  }
  auto segments = list(), relocations = list();
  for (auto &s : m.segments)
    [segments addObject:@{
      @"name" : str(s.name),
      @"address" : hex(s.va),
      @"size" : hex(s.size),
      @"offset" : hex(m.sliceOffset + s.offset),
      @"fileSize" : hex(s.fileSize),
      @"permissions" : @(s.permissions)
    }];
  for (auto &x : m.relocations)
    [relocations addObject:@{
      @"section" : str(x.section),
      @"offset" : hex(x.offset),
      @"rawInfo" : hex(x.info)
    }];
  for (auto &s : m.slices)
    [archs addObject:str(s)];
  for (auto &s : m.libraries)
    [libs addObject:str(s)];
  for (auto &i : a.ins) {
    byEnd[i.va + i.size] = &i;
    NSMutableDictionary *row = [@{
      @"address" : hex(i.va),
      @"offset" : hex(i.offset),
      @"size" : @(i.size),
      @"bytes" : str(i.bytes),
      @"mnemonic" : str(i.mnemonic),
      @"operands" : str(i.operands),
      @"flow" : str(i.flow)
    } mutableCopy];
    auto reads = list(), writes = list();
    for (auto &reg : i.reads)
      [reads addObject:str(reg)];
    for (auto &reg : i.writes)
      [writes addObject:str(reg)];
    if (i.indirectOperand && !i.needsRelocation)
      row[@"resolution"] = @"unresolved indirect operand";
    if (i.needsRelocation)
      row[@"resolution"] = @"pending object-file relocation";
    row[@"reads"] = reads;
    row[@"writes"] = writes;
    for (auto va : i.dataRefs)
      [refs addObject:@{
        @"from" : hex(i.va),
        @"to" : hex(va),
        @"kind" : i.mnemonic == "adrp" ? @"page" : @"data"
      }];
    if (m.arch == "x86_64") {
      auto result =
          experimentalX86(m.file.data.subspan(i.offset - m.sliceOffset));
      row[@"experimentalDecoder"] = str(result.text);
      row[@"experimentalLength"] = @(result.length);
    }
    if (i.direct) {
      row[@"target"] = hex(i.target);
      [refs addObject:@{
        @"from" : hex(i.va),
        @"to" : hex(i.target),
        @"kind" : str(i.flow)
      }];
    }
    [ins addObject:row];
  }
  auto recursive = list();
  for (auto &i : a.recursive) {
    NSMutableDictionary *row = [@{
      @"address" : hex(i.va),
      @"offset" : hex(i.offset),
      @"size" : @(i.size),
      @"bytes" : str(i.bytes),
      @"mnemonic" : str(i.mnemonic),
      @"operands" : str(i.operands),
      @"flow" : str(i.flow)
    } mutableCopy];
    if (i.direct)
      row[@"target"] = hex(i.target);
    [recursive addObject:row];
  }
  for (auto &f : a.funcs) {
    auto nodes = list(), edges = list();
    std::map<U, Vec<U>> successors;
    for (size_t j = 0; j < f.blocks.size(); j++) {
      U start = f.blocks[j],
        end = j + 1 < f.blocks.size() ? f.blocks[j + 1] : f.end;
      [nodes addObject:@{@"address" : hex(start), @"end" : hex(end)}];
      auto it = byEnd.find(end);
      if (it == byEnd.end())
        continue;
      auto &last = *it->second;
      auto edge = [&](U to, NSString *kind) {
        if (std::binary_search(f.blocks.begin(), f.blocks.end(), to)) {
          successors[start].push_back(to);
          [edges addObject:@{
            @"from" : hex(start),
            @"to" : hex(to),
            @"kind" : kind
          }];
        }
      };
      if (last.direct && last.flow != "call")
        edge(last.target, @"branch");
      if (last.flow == "next" || last.flow == "call" ||
          last.flow == "conditional")
        edge(end, @"fallthrough");
    }
    Vec<U> pending{f.start};
    std::set<U> reached;
    while (!pending.empty()) {
      auto v = pending.back();
      pending.pop_back();
      if (!reached.insert(v).second)
        continue;
      for (auto t : successors[v])
        pending.push_back(t);
    }
    auto reachable = list();
    for (auto v : reached)
      [reachable addObject:hex(v)];
    auto frame = list();
    auto pseudo = list();
    const bool scalarModel =
        m.arch == "arm64" || m.arch == "x86_64" || m.arch == "x86";
    Frame state;
    NSString *previousIR = nil;
    auto iter = std::lower_bound(a.ins.begin(), a.ins.end(), f.start,
                                 [](const Ins &i, U v) { return i.va < v; });
    for (; iter != a.ins.end() && iter->va < f.end; ++iter) {
      if (std::binary_search(f.blocks.begin(), f.blocks.end(), iter->va)) {
        state.values.clear();
        previousIR = nil;
      }
      if (iter->va == f.start)
        state.enter(m);
      if (std::find(iter->writes.begin(), iter->writes.end(), "sp") !=
              iter->writes.end() ||
          std::find(iter->writes.begin(), iter->writes.end(), "rsp") !=
              iter->writes.end() ||
          std::find(iter->writes.begin(), iter->writes.end(), "esp") !=
              iter->writes.end())
        [frame addObject:@{
          @"address" : hex(iter->va),
          @"mnemonic" : str(iter->mnemonic),
          @"operands" : str(iter->operands)
        }];
      auto line =
          scalarModel
              ? lift(*iter, m.arch == "arm64", state)
              : Lifted{"opaque", "/* scalar lift unavailable for this ISA */"};
      if (iter->needsRelocation) {
        state.values.clear();
        line = {"opaque", "/* pending object-file relocation */"};
      }
      if (line.ir == "write.u32" && [previousIR isEqualToString:@"write.u32"]) {
        // A complete independent assignment kills the preceding pure write in
        // this block.
        if (iter->operands.find(m.arch == "arm64" ? ", w0" : ", eax") ==
            Str::npos)
          [pseudo removeLastObject];
      }
      previousIR = str(line.ir);
      [pseudo addObject:@{
        @"address" : hex(iter->va),
        @"ir" : str(line.ir),
        @"text" : str(line.text)
      }];
    }
    auto last = byEnd.at(f.end);
    U length = f.end - f.start;
    auto bytes = m.file.range(
        last->offset - m.sliceOffset + last->size - length, length);
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(bytes.data(), static_cast<CC_LONG>(bytes.size()), digest);
    NSMutableString *hash = [NSMutableString string];
    for (auto b : digest)
      [hash appendFormat:@"%02x", b];
    auto semantic = scalarModel ? functionSemantics(m, a, f, successors) : @{
      @"status" : @"unsupported",
      @"limitations" : @[
        @"This architecture currently supports disassembly without a scalar lift."
      ]
    };
    NSMutableDictionary *row = [@{
      @"semantic" : semantic,
      @"address" : hex(f.start),
      @"end" : hex(f.end),
      @"name" : f.name.empty()
          ? [@"sub_"
                stringByAppendingString:[hex(f.start) substringFromIndex:2]]
          : str(f.name),
      @"sha256" : hash,
      @"stackPointerWrites" : frame,
      @"provenance" : str(f.source),
      @"confidence" : f.source == "code symbol" ? @"heuristic" : @"high",
      @"pseudocode" : pseudo,
      @"cfg" : @{@"nodes" : nodes, @"edges" : edges, @"reachable" : reachable}
    } mutableCopy];
    if (auto readable = symbolNames.demangle(f.name))
      row[@"demangledName"] = readable;
    [functions addObject:row];
  }
  return @{
    @"schema" : @2,
    @"metadata" : m.format == "Mach-O 64" ? machoMetadata(m) : NSNull.null,
    @"info" : @{
      @"abiHint" : m.arch == "arm64" && m.format == "Mach-O 64" ? @"Apple ARM64"
      : m.arch == "x86_64" && m.format.starts_with("PE") ? @"Microsoft x64"
      : m.arch == "x86_64" && (m.format == "ELF64" || m.format == "Mach-O 64")
          ? @"System V AMD64 family"
          : @"unknown",
      @"format" : str(m.format),
      @"architecture" : str(m.arch),
      @"uuid" : m.uuid.empty() ? NSNull.null : str(m.uuid),
      @"endianness" : m.file.big ? @"big" : @"little",
      @"entry" : m.hasEntry ? hex(m.entry) : NSNull.null,
      @"sliceOffset" : hex(m.sliceOffset),
      @"engineRevision" : @"10.0-titan.2",
      @"analysisMode" : str(mode),
      @"sliceIndex" : @(slice),
      @"instructionBudget" : @(budget),
      @"symbolDemangleLimitReached" : @(symbolNames.limited),
      @"decoder" : @"Capstone 5.0.6",
      @"recursiveLimitReached" : @(a.recursiveTruncated),
      @"instructionLimitReached" : @(a.truncated)
    },
    @"segments" : segments,
    @"relocations" : relocations,
    @"architectures" : archs,
    @"libraries" : libs,
    @"sections" : sections,
    @"symbols" : symbols,
    @"instructions" : ins,
    @"recursive" : recursive,
    @"functions" : functions,
    @"strings" : strings,
    @"xrefs" : refs
  };
}
extern "C" char *ghost_analyze_with_limit(const uint8_t *bytes, size_t size,
                                          const char *mode, unsigned slice,
                                          unsigned limit) {
  @autoreleasepool {
    NSDictionary *result;
    try {
      require(bytes && size && size <= GHOST_MAX_NATIVE_INPUT_BYTES,
              "input must be 1 byte to 128 MiB");
      auto image = parse({{bytes, size}}, mode ? mode : "auto", slice);
      require(limit > 0 && limit <= 65536,
              "instruction budget must be between 1 and 65536");
      result = snapshot(image, analyze(image, limit), limit, mode ? mode : "auto", slice);
    } catch (const std::exception &e) {
      result = @{@"error" : str(e.what())};
    }
    return SnapshotJSON::encode(result);
  }
}
void ghost_free(char *p) { free(p); }

extern "C" char *ghost_analyze(const uint8_t *bytes, size_t size,
                               const char *mode, unsigned slice) {
  return ghost_analyze_with_limit(bytes, size, mode, slice, 32768);
}
