#include "ByteWriter.hpp"
#include "X86ByteWriter.hpp"
#include "GhostCore.h"
#include "BufferLoop.hpp"
#include "OptimizedBuffer.hpp"
#include "DataFlowLoop.hpp"
#include "PartialReturn.hpp"
#include "StackCalls.hpp"
#include "Switch.hpp"
#include "FloatingPoint.hpp"
#include "Semantics.hpp"
#include "SnapshotJSON.hpp"
#include <CommonCrypto/CommonDigest.h>
#import <Foundation/Foundation.h>
#include <cstdlib>
#include <cmath>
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
static NSDictionary *antiCheatTriage(const Image &image) {
  // Each rule requires both the DLL and the exact, case-sensitive export.
  // Do not promote matching strings in resources or unrelated DLLs.
  static const std::map<Str,std::map<Str,Str>> rules{
    {"kernel32.dll",{{"ReadProcessMemory","Process inspection"},{"OpenProcess","Process inspection"},
                     {"CreateToolhelp32Snapshot","Process inspection"},{"DeviceIoControl","Device communication"}}},
    {"kernelbase.dll",{{"ReadProcessMemory","Process inspection"},{"OpenProcess","Process inspection"},
                       {"DeviceIoControl","Device communication"}}},
    {"user32.dll",{{"SendInput","Input synthesis"},{"GetAsyncKeyState","Input sampling"},
                   {"RegisterRawInputDevices","Input sampling"},{"GetRawInputData","Input sampling"}}},
    {"gdi32.dll",{{"BitBlt","Graphics capture or copy"},{"StretchBlt","Graphics capture or copy"}}},
    {"dxgi.dll",{{"CreateDXGIFactory","Graphics initialization"},{"CreateDXGIFactory1","Graphics initialization"},
                 {"CreateDXGIFactory2","Graphics initialization"}}}
  };
  auto findings=list();
  size_t imports=0,ordinals=0;
  for(const auto &symbol:image.symbols){
    if(symbol.kind!="import")continue;
    ++imports;
    if(!symbol.importNameVA){++ordinals;continue;}
    auto sep=symbol.name.find('!');
    if(sep==Str::npos)continue;
    Str dll=symbol.name.substr(0,sep), name=symbol.name.substr(sep+1);
    Str key=dll;
    for(char &c:key)if(c>='A' && c<='Z')c+='a'-'A';
    auto module=rules.find(key);
    if(module==rules.end())continue;
    auto entry=module->second.find(name);
    if(entry==module->second.end())continue;
    [findings addObject:@{@"category":str(entry->second),@"library":str(dll),@"symbol":str(name),
                         @"address":hex(*symbol.importNameVA)}];
  }
  CC_SHA256_CTX ctx; CC_SHA256_Init(&ctx);
  auto bytes=image.file.data;
  for(size_t off=0;off<bytes.size();){
    size_t n=std::min<size_t>(bytes.size()-off,1u<<26);
    CC_SHA256_Update(&ctx,bytes.data()+off,static_cast<CC_LONG>(n));off+=n;
  }
  unsigned char digest[CC_SHA256_DIGEST_LENGTH];CC_SHA256_Final(digest,&ctx);
  NSMutableString *hash=[NSMutableString string];
  for(auto byte:digest)[hash appendFormat:@"%02x",byte];
  U executableSize=0, backedSize=0, budget=8*1024*1024;
  NSString *entry=image.hasEntry ? [NSString stringWithFormat:@"%@ outside mapped sections",hex(image.entry)] : @"No entry point declared";
  auto samples=list();
  for(const auto &section:image.sections){
    if(image.hasEntry && image.entry>=section.va && image.entry-section.va<section.size){
      const bool backed=image.entry-section.va<section.fileSize;
      entry=[NSString stringWithFormat:@"%@ in %@ (%@, %@)",hex(image.entry),str(section.name),
             section.exec?@"executable":@"non-executable",backed?@"file-backed":@"zero-filled"];
    }
    if(!section.exec)continue;
    executableSize+=section.size; backedSize+=section.fileSize;
    const U count=std::min({section.fileSize,budget,U(65536)});
    budget-=count;
    if(count<1024)continue;
    auto data=image.file.range(section.offset,section.fileSize);
    std::array<unsigned,256> histogram{};
    for(U i=0;i<count;++i)++histogram[data[i*(data.size()-1)/(count-1)]];
    double entropy=0;
    for(auto number:histogram)if(number){
      double probability=double(number)/count;entropy-=probability*std::log2(probability);
    }
    [samples addObject:@{@"section":str(section.name),@"address":hex(section.va),
                         @"sampledBytes":@(count),@"bitsPerByte":@(entropy)}];
  }
  auto visibility=@{@"entryPoint":entry,@"executableVirtualBytes":@(executableSize),
    @"executableFileBytes":@(backedSize),@"entropySamples":samples,
    @"interpretation":@"Entropy describes byte distribution. Compression, encryption and ordinary code can overlap. File-backed bytes may contain loader code while runtime-generated code is absent from the file."};
  return @{@"schema":@2,@"visibility":visibility,@"sha256":hash,@"architecture":str(image.arch),@"format":str(image.format),
           @"importCount":@(imports),@"ordinalCount":@(ordinals),@"findings":findings,
           @"scope":@"Static evidence from PE executable sections and the standard import table. Runtime behavior, delay-loaded imports and dynamically resolved APIs are outside this report. Legitimate software can import the same APIs."};
}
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
// GhostCLI consumers read at most this many bytes (maxBuffer in
// server/store.mjs and server/proof-capture.mjs). The margin covers the
// trailing newline.
static constexpr size_t reportByteLimit = 64 * 1024 * 1024 - 4096;
// Drop whole best-effort bodies, never part of one, until the report fits.
// Functions are visited in address order and a body stays if it still fits,
// so equal input always gives equal output.
static char *encodeReport(NSDictionary *report) {
  char *json = SnapshotJSON::encode(report);
  const size_t total = json ? std::strlen(json) : 0;
  if (total <= reportByteLimit)
    return json;
  NSDictionary *dropped = @{
    @"status" : @"unavailable",
    @"reason" : @"Best-effort output for this function was omitted because the report would exceed 64 MiB. Request it alone with --function."
  };
  const size_t droppedSize = SnapshotJSON::encodedSize(dropped);
  struct Body { NSMutableDictionary *semantic; size_t size; };
  Vec<Body> bodies;
  size_t used = total;
  for (NSDictionary *function in report[@"functions"]) {
    NSMutableDictionary *semantic = function[@"semantic"];
    NSDictionary *body = semantic[@"bestEffort"];
    if (![body[@"status"] isEqual:@"available"])
      continue;
    const size_t size = SnapshotJSON::encodedSize(body);
    if (size <= droppedSize)
      continue;
    bodies.push_back({semantic, size});
    used -= size - droppedSize;
  }
  for (const auto &body : bodies) {
    const size_t extra = body.size - droppedSize;
    if (used <= reportByteLimit && extra <= reportByteLimit - used)
      used += extra;
    else
      body.semantic[@"bestEffort"] = dropped;
  }
  ghost_free(json);
  return SnapshotJSON::encode(report);
}
static const Ins *endingAt(const Analysis &a, U end) {
  auto next = std::lower_bound(a.ins.begin(), a.ins.end(), end,
                               [](const Ins &i, U v) { return i.va < v; });
  if (next == a.ins.begin() || (--next)->va + next->size != end)
    return nullptr;
  return &*next;
}
// Blocks and edges of one function, with recovered switch tables. The report
// and a request for a single function both use this, so they cannot differ.
struct FunctionFlow {
  std::map<U, Vec<U>> successors;
  NSMutableArray *switches = list(), *nodes = list(), *edges = list();
};
static FunctionFlow recoverFlow(const Image &m, const Analysis &a, Function &f) {
  FunctionFlow flow;
  auto &successors = flow.successors;
  auto switches = flow.switches, nodes = flow.nodes, edges = flow.edges;
  auto iter = std::lower_bound(a.ins.begin(), a.ins.end(), f.start,
                               [](const Ins &i, U v) { return i.va < v; });
  auto functionEnd = std::lower_bound(iter, a.ins.end(), f.end,
                                      [](const Ins &i, U v) { return i.va < v; });
  std::span<const Ins> code(iter, functionEnd);
  std::map<U, std::map<U, Vec<unsigned>>> caseEdges;
  std::set<U> defaults, leaders(f.blocks.begin(), f.blocks.end());
  if (std::any_of(code.begin(), code.end(), [](const Ins &i) {
    return i.flow == "jump" && i.indirectOperand;
  })) {
    std::set<U> starts;
    for (const auto &ins : code)
      if (ins.flow != "unknown") starts.insert(ins.va);
    for (size_t n=0; n<code.size(); n++) {
      auto sw = recoverSwitch(m, code, n, starts);
      if (!sw) continue;
      auto guard = std::lower_bound(code.begin(), code.end(), sw->guard,
                                    [](const Ins &i,U va){ return i.va < va; });
      defaults.insert(guard->va + guard->size);
      auto cases = list();
      for (size_t j=0; j<sw->targets.size(); j++) {
        auto target = sw->targets[j];
        if (target) {
          leaders.insert(*target);
          caseEdges[sw->dispatch][*target].push_back(static_cast<unsigned>(j));
        }
        [cases addObject:@{@"value": @(j), @"target": target ? hex(*target) : NSNull.null}];
      }
      [switches addObject:@{@"address": hex(sw->guard), @"dispatch": hex(sw->dispatch),
        @"selector": str(sw->selector), @"table": hex(sw->table),
        @"defaultTarget": hex(sw->fallback), @"cases": cases}];
    }
  }
  f.blocks.assign(leaders.begin(), leaders.end());
  for (size_t j = 0; j < f.blocks.size(); j++) {
    U start = f.blocks[j],
      end = j + 1 < f.blocks.size() ? f.blocks[j + 1] : f.end;
    [nodes addObject:@{@"address" : hex(start), @"end" : hex(end)}];
    const Ins *ending = endingAt(a, end);
    if (!ending)
      continue;
    auto &last = *ending;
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
      edge(last.target, defaults.contains(last.va) ? @"default" : @"branch");
    if (auto dispatch = caseEdges.find(last.va); dispatch != caseEdges.end()) {
      for (const auto &[target, labels] : dispatch->second) {
        auto values = list();
        for (auto value : labels) [values addObject:@(value)];
        successors[start].push_back(target);
        [edges addObject:@{@"from":hex(start), @"to":hex(target), @"kind":@"case", @"values":values}];
      }
    }
    if (last.flow == "next" || last.flow == "call" ||
        last.flow == "conditional")
      edge(end, @"fallthrough");
  }
  return flow;
}
static NSDictionary *snapshot(const Image &m, const Analysis &a,
                              unsigned budget, const char *mode, unsigned slice,
                              bool includeBestEffort) {
  auto sections = list(), symbols = list(), ins = list(), functions = list(),
       strings = list(), libs = list(), archs = list(), refs = list();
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
    if (i.byteAccess && !i.needsRelocation) row[@"byteBufferBase"] = str(i.byteAccess->base);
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
  for (auto f : a.funcs) {
    auto [successors, switches, nodes, edges] = recoverFlow(m, a, f);
    auto iter = std::lower_bound(a.ins.begin(), a.ins.end(), f.start,
                                 [](const Ins &i, U v) { return i.va < v; });
    auto functionEnd = std::lower_bound(iter, a.ins.end(), f.end,
                                        [](const Ins &i, U v) { return i.va < v; });
    std::span<const Ins> code(iter, functionEnd);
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
    std::optional<Vec<Lifted>> loop;
    size_t loopIndex = 0;
    for (; iter != a.ins.end() && iter->va < f.end; ++iter) {
      if (std::binary_search(f.blocks.begin(), f.blocks.end(), iter->va)) {
        state.values.clear();
        previousIR = nil;
        auto next = std::upper_bound(f.blocks.begin(), f.blocks.end(), iter->va);
        U blockEnd = next == f.blocks.end() ? f.end : *next;
        auto finish = std::lower_bound(iter, a.ins.end(), blockEnd,
                                      [](const Ins &i, U v) { return i.va < v; });
        loop = byteLoop(std::span(iter, finish), m.arch == "arm64");
        loopIndex = 0;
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
      if (loop) line = (*loop)[loopIndex++];
      if (m.arch=="arm64" && iter->mnemonic=="adrp" && iter->dataRefs.size()==1 &&
          !iter->needsRelocation) {
        line={"address.page",iter->operands.substr(0,iter->operands.find(','))+
             " = image_address("+std::to_string(iter->dataRefs.front())+"); /* page */"};
      }
      if (m.arch=="arm64" && iter->mnemonic=="add" && iter->va>f.start &&
          !std::binary_search(f.blocks.begin(),f.blocks.end(),iter->va)) {
        const auto &page=*std::prev(iter);
        auto comma=iter->operands.find(", ");
        if(page.mnemonic=="adrp" && !page.needsRelocation && page.dataRefs.size()==1 &&
           page.va+page.size==iter->va && comma!=Str::npos) {
          Str dest=iter->operands.substr(0,comma);
          Str prefix=dest+", "+page.operands.substr(0,page.operands.find(','))+", #";
          if(dest.starts_with("x") && iter->operands.starts_with(prefix)){
            Str off=iter->operands.substr(prefix.size());
            int base=off.starts_with("0x")?16:10;
            unsigned value=0;auto last=off.data()+off.size();
            auto [end,err]=std::from_chars(off.data()+(base==16?2:0),last,value,base);
            if(err==std::errc{} && end==last && value<4096)
              line={"address.page.offset",dest+" = image_address("+std::to_string(page.dataRefs.front()+value)+");"};
          }
        }
      }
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
    auto last = endingAt(a, f.end);
    require(last, "function end lacks an instruction");
    U length = f.end - f.start;
    auto bytes = m.file.range(
        last->offset - m.sliceOffset + last->size - length, length);
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(bytes.data(), static_cast<CC_LONG>(bytes.size()), digest);
    NSMutableString *hash = [NSMutableString string];
    for (auto b : digest)
      [hash appendFormat:@"%02x", b];
    auto semantic = scalarModel ? functionSemantics(m, a, f, successors, includeBestEffort, switches) : @{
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
      @"confidence" : (f.source == "code symbol" || f.source == "frame prologue") ? @"heuristic" : @"high",
      @"pseudocode" : pseudo,
      @"cfg" : @{@"nodes" : nodes, @"edges" : edges, @"reachable" : reachable}
    } mutableCopy];
    auto buffer = wholeBuffer(m, code);
    if (!buffer) buffer = optimizedBuffer(m, code);
    if (buffer) {
      const auto &b = *buffer;
      auto lines = list();
      NSMutableDictionary *names = [NSMutableDictionary dictionary];
      auto local = [&](NSString *name, const Str &reg) {
        names[name] = [NSString stringWithFormat:@"%@:%@",hex(b.load),str(reg)];
      };
      auto emit = [&](U pc, const Str &text) {
        [lines addObject:@{@"address":hex(pc), @"text":str(text), @"ir":@"buffer.function"}];
      };
      const bool indexed = !b.index.empty();
      local(@"buffer",b.source);
      local(@"remaining",b.count);
      local(@"element",b.element);
      const bool optimized = b.source=="source";
      if (optimized) row[@"bufferPattern"]=@"Clang vectorized loop with scalar tail";
      if (b.copy) local(@"destination",b.dest);
      else local(@"accumulator",optimized ? "sum" : indexed ? "eax" : "w0");
      if (indexed) local(@"index",b.index);
      Str signature = b.copy ? "void" : "unsigned int";
      signature += " recovered_"+std::to_string(f.start)+"(";
      if (b.copy) signature += "unsigned char *destination, ";
      emit(f.start,signature+"const unsigned char *buffer, unsigned int remaining) {");
      if (!b.copy) emit(f.start,"  unsigned int accumulator = 0;");
      emit(b.load,indexed ? "  for (unsigned int index = 0; index < remaining; ++index) {" :
                            "  while (remaining != 0) {");
      emit(b.load,indexed ? "    unsigned char element = buffer[index];" :
                            "    unsigned char element = *buffer++;");
      emit(b.operation,b.copy ? (indexed ? "    destination[index] = element;" :
                                            "    *destination++ = element;") :
                                "    accumulator = accumulator + element;");
      if (!indexed) emit(b.backedge,"    --remaining;");
      emit(b.backedge,"  }");
      if (!b.copy) emit(b.exit,"  return accumulator;");
      emit(b.exit,"}");
      row[@"bufferFunctionLines"] = lines;
      row[@"bufferNames"] = names;
    }
    if (!buffer) {
      if (auto count=unrolledCopySize(m,code)) {
        auto lines=list();
        auto emit=[&](U pc,const Str &text) {
          [lines addObject:@{@"address":hex(pc),@"text":str(text),@"ir":@"buffer.unrolled"}];
        };
        emit(f.start,"void recovered_"+std::to_string(f.start)+"(volatile unsigned char *destination, const volatile unsigned char *buffer) {");
        emit(f.start,"  for (unsigned int index = 0; index < "+std::to_string(count)+"; ++index)");
        emit(f.start,"    destination[index] = buffer[index];");
        emit(code.back().va,"}");
        row[@"bufferFunctionLines"]=lines;
        row[@"bufferPattern"]=@"Unrolled forward byte copy";
        row[@"bufferNames"]=@{@"destination":@"unrolled:dst",@"buffer":@"unrolled:src",@"index":@"unrolled:index"};
      }
    }
    if (!row[@"bufferFunctionLines"]) {
      auto flow = dataFlowLoop(m,code);
      if (!flow.empty()) {
        auto lines=list();
        for (const auto &line : flow)
          [lines addObject:@{@"address":hex(line.pc),@"text":str(line.text),@"ir":@"buffer.dataflow"}];
        row[@"bufferFunctionLines"]=lines;
        row[@"bufferNames"]=@{@"buffer":@"flow:buffer",@"count":@"flow:count"};
        row[@"bufferPattern"]=@"Loop reconstructed from reaching register definitions";
      }
    }
    auto leaf=integerLeaf(m,f,code);
    if (!leaf) leaf=byteWriter(m,f,code);
    if (!leaf) leaf=x86ByteWriter(m,f,code);
    if (leaf) {
      auto lines=list();
      auto emit=[&](U pc,const Str &text) {
        [lines addObject:@{@"address":hex(pc),@"text":str(text),@"ir":@"integer.leaf"}];
      };
      emit(f.start,leaf->returnType+" recovered_"+std::to_string(f.start)+"("+leaf->parameters+") {");
      for(const auto &[pc,text]:leaf->body)emit(pc,"  "+text);
      emit(leaf->body.back().first,"}");
      row[@"integerLeafLines"]=lines;
      row[@"integerLeafProjection"]=str(leaf->projection);
    }
    if (auto fp = floatingFunction(m, code)) {
      auto fpLines = list();
      auto addLine = [&](U pc, const Str &text) {
        [fpLines addObject:@{@"address":hex(pc), @"text":str(text), @"ir":@"floating.scalar"}];
      };
      Str signature = fp->resultType + " recovered_" + std::to_string(f.start) + "(";
      for (size_t n=0; n<fp->parameters.size(); ++n) {
        auto &v = fp->parameters[n];
        signature += (n ? ", " : "") + v.type + " " + v.name;
      }
      addLine(f.start,signature+") {");
      for (auto &line : fp->lines) addLine(line.address,line.text);
      addLine(fp->returnAddress,"  return "+fp->resultName+";");
      addLine(fp->returnAddress,"}");
      row[@"floatingPointLines"] = fpLines;
    }
    auto saved=recoverStackCall(m,a,code);
    if(saved.complete){
      const auto &v=saved.values.back();
      auto lines=list();
      auto emit=[&](U pc,Str text){
        [lines addObject:@{@"address":hex(pc),@"text":str(text),@"ir":@"stack.call"}];
      };
      Str parameters;
      for(unsigned n=0;n<=v.argument;++n)
        parameters+=(n?", ":"")+Str("unsigned arg")+std::to_string(n);
      emit(f.start,"unsigned recovered_"+std::to_string(f.start)+"("+parameters+") {");
      emit(v.store,"  unsigned saved = arg"+std::to_string(v.argument)+";");
      emit(v.call,"  /* The direct helper uses only volatile integer registers. */");
      emit(v.load,"  return saved;");
      emit(v.load,"}");
      row[@"stackFunctionLines"]=lines;
    }
    if (!row[@"integerLeafLines"] && !row[@"stackFunctionLines"] && !row[@"bufferFunctionLines"] && !row[@"floatingPointLines"] &&
        ![semantic[@"status"] isEqual:@"modeled"]) {
      NSMutableDictionary *reasons = [NSMutableDictionary dictionary];
      for (NSDictionary *issue in semantic[@"diagnostics"]) {
        NSString *pc = issue[@"address"], *reason = issue[@"reason"];
        if (!reasons[pc] || [reasons[pc] isEqual:@"instruction outside the integer model"])
          reasons[pc] = reason;
      }
      const Ins *prev = nullptr;
      for (const auto &ins : code) {
        NSString *pc = hex(ins.va);
        if ([reasons[pc] isEqual:@"instruction outside the integer model"]) {
          if (ins.flow=="call")
            reasons[pc] = @"The scalar model has no complete description of this call’s return value and memory effects.";
          else if (!ins.memoryBase.empty()) {
            bool afterCall = prev && prev->flow=="call" && prev->va+prev->size==ins.va &&
                !std::binary_search(f.blocks.begin(), f.blocks.end(), ins.va) &&
                ((m.arch=="arm64" && ins.memoryBase=="x0") || (m.arch=="x86_64" && ins.memoryBase=="rax"));
            reasons[pc] = afterCall ? [NSString stringWithFormat:
                @"This access uses %@ after the call at %@. GHOST has no bounds for that pointer.",
                str(ins.memoryBase),hex(prev->va)] : [NSString stringWithFormat:
                @"The scalar model cannot reconstruct the memory operand of %@ through %@.",
                str(ins.mnemonic),str(ins.memoryBase)];
          } else reasons[pc] = [NSString stringWithFormat:@"The integer model has no translation for %@ %@.",
                                str(ins.mnemonic), str(ins.operands)];
        }
        prev = &ins;
      }
      // Use the lowest reachable instruction address as a stable ordering.
      // Runtime path order can differ across inputs.
      for (const auto &ins : code) {
        auto upper=std::upper_bound(f.blocks.begin(),f.blocks.end(),ins.va);
        if (upper==f.blocks.begin() || !reached.contains(*std::prev(upper))) continue;
        NSString *pc=hex(ins.va);
        if (!reasons[pc]) continue;
        NSString *kind=ins.flow=="call" ? @"call" : !ins.memoryBase.empty() ? @"memory" :
          (ins.flow=="conditional" || ins.flow=="jump" || ins.flow=="return") ? @"control-flow" : @"instruction";
        row[@"firstBlocker"]=@{@"address":pc,@"reason":reasons[pc],@"kind":kind,
                                @"instruction":str(ins.mnemonic+" "+ins.operands)};
        break;
      }
      if (!row[@"firstBlocker"]) {
        NSString *reason=[semantic[@"limitations"] firstObject] ?: @"Whole-function reconstruction is incomplete.";
        row[@"firstBlocker"]=@{@"address":hex(f.start),@"reason":reason,@"kind":@"function",
                                @"instruction":@"Function entry"};
      }
      // Retain block-local lifts around unresolved calls. A conditional
      // backedge within one block has exactly one entry and one loop latch.
      std::set<U> starts, tails;
      for (const auto &ins : code) {
        if (!ins.direct || ins.needsRelocation || ins.flow!="conditional" || ins.target>=ins.va) continue;
        auto upper=std::upper_bound(f.blocks.begin(),f.blocks.end(),ins.va);
        if (upper!=f.blocks.begin() && *std::prev(upper)==ins.target && reached.contains(ins.target)) {
          starts.insert(ins.target); tails.insert(ins.va);
        }
      }
      NSMutableDictionary *byPC=[NSMutableDictionary dictionary];
      for (NSDictionary *line in pseudo) byPC[line[@"address"]]=line;
      const auto callReturns=partialCallReturns(code,m.arch,reached,f.blocks);
      NSMutableArray *annotated=list();
      for (const auto &ins : code) {
        NSString *pc=hex(ins.va);
        NSDictionary *line=byPC[pc];
        if (ins.flow=="call") {
          line=@{@"address":pc,@"ir":@"call.unresolved",@"text":
            str("/* call "+ins.operands+"; return value and memory effects unresolved */")};
        } else if (auto dep=callReturns.find(ins.va);dep!=callReturns.end()) {
          line=@{@"address":pc,@"ir":@"return.unknown",@"text":[NSString stringWithFormat:
            @"return /* integer result may depend on unresolved call at %@ */;",hex(dep->second)]};
        }
        if (!line && !starts.contains(ins.va)) continue;
        NSMutableDictionary *entry=line ? [line mutableCopy] :
          [@{@"address":pc,@"ir":@"partial.loop",@"text":@""} mutableCopy];
        if (starts.contains(ins.va) && ![entry[@"text"] hasPrefix:@"do {"]) entry[@"text"]=[@"do {  " stringByAppendingString:entry[@"text"]];
        if (tails.contains(ins.va) && ![entry[@"text"] containsString:@"while ("]) entry[@"text"]=[NSString stringWithFormat:
          @"} while (/* branch condition: %@ %@ */);",str(ins.mnemonic),str(ins.operands)];
        [annotated addObject:entry];
      }
      row[@"pseudocode"]=annotated;
      if (reasons.count) row[@"blockers"] = reasons;
    }
    if (switches.count) row[@"switches"] = switches;
    if (!f.noCode.empty())
      row[@"listedStart"] = @{@"note" : @"listed start, no valid code", @"reason" : str(f.noCode)};
    if (auto readable = symbolNames.demangle(f.name))
      row[@"demangledName"] = readable;
    [functions addObject:row];
  }
  auto crossings = list();
  for (const auto &x : a.crossings)
    [crossings addObject:@{
      @"start" : hex(x.start),
      @"source" : str(x.source),
      @"instruction" : hex(x.instruction),
      @"reason" : str(x.reason)
    }];
  return @{
    @"schema" : @2,
    @"boundaryRevision" : @(boundaryRevision),
    @"crossedStarts" : crossings,
    @"antiCheatTriage" : m.format.starts_with("PE") ? antiCheatTriage(m) : NSNull.null,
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
      @"bufferPseudocodeRevision" : @1,
      @"switchPseudocodeRevision" : @1,
      @"valuePseudocodeRevision" : @1,
      @"flowRevision" : @1,
      @"triageRevision" : @2,
      @"bufferFunctionRevision" : @9,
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
static NSString *recordRole(NSDictionary *layout) {
  bool read = false, write = false;
  for (NSDictionary *field in layout[@"fields"])
    for (NSDictionary *use in field[@"evidence"]) {
      read |= [use[@"access"] isEqual:@"read"];
      write |= [use[@"access"] isEqual:@"write"];
    }
  return read && write ? @"inOutRecord" : write ? @"outputRecord" : @"inputRecord";
}

// Retain the positional prototype for replay. Names describe how each value
// is used, not source identifiers. Never invent missing argument positions.
static void suggestPrototype(NSMutableDictionary *report, NSArray *hints) {
  NSMutableDictionary *signature = [report[@"signature"] mutableCopy];
  signature[@"suggestedPrototype"] = NSNull.null;
  report[@"signature"] = signature;
  if (signature[@"prototype"] == NSNull.null) return;
  NSMutableDictionary *roles = [NSMutableDictionary dictionary];
  for (NSDictionary *hint in hints)
    if (hint[@"suggestedName"] != NSNull.null)
      roles[hint[@"argumentIndex"]] = hint;
  // Local field evidence takes precedence over the use in another function.
  for (NSDictionary *layout in report[@"candidates"])
    roles[layout[@"argumentIndex"]] = @{@"suggestedName": recordRole(layout),
                                       @"type": [layout[@"type"] stringByAppendingString:@" *"]};
  auto parameters = list(), parts = list();
  NSMutableSet *used = [NSMutableSet set];
  bool changed = false;
  for (NSDictionary *param in signature[@"parameters"]) {
    NSDictionary *role = roles[param[@"argumentIndex"]];
    NSString *type = role[@"type"] ?: param[@"type"];
    NSString *name = role[@"suggestedName"] ?: param[@"name"];
    if ([used containsObject:name]) name = [name stringByAppendingFormat:@"_%@", param[@"argumentIndex"]];
    [used addObject:name];
    NSMutableDictionary *entry = [param mutableCopy];
    if (role) {
      changed = true;
      entry[@"suggestedName"] = name;
      entry[@"suggestedType"] = type;
    }
    [parameters addObject:entry];
    [parts addObject:[NSString stringWithFormat:@"%@%@%@", type, [type hasSuffix:@"*"] ? @"" : @" ", name]];
  }
  signature[@"parameters"] = parameters;
  if (changed)
    signature[@"suggestedPrototype"] = [NSString stringWithFormat:@"uint64_t %@(%@);", signature[@"name"],
                                       [parts componentsJoinedByString:@", "]];
}

// Keep one-hop suggestions separate from the locally observed signature.
// The compiler may pass through registers that a callee never consumes.
static void parameterHints(const Image &m, const Analysis &a, const Function &caller,
                           NSMutableDictionary *report) {
  NSArray *flows = report[@"_forwarding"];
  [report removeObjectForKey:@"_forwarding"];
  if (!flows) return;
  static const std::map<Str, Vec<std::pair<Str, Str>>> roles = {
    {"_memcpy", {{"destination", "void *"}, {"source", "const void *"}, {"byteCount", "size_t"}}},
    {"_memmove", {{"destination", "void *"}, {"source", "const void *"}, {"byteCount", "size_t"}}},
    {"_memset", {{"destination", "void *"}, {"fillByte", "int"}, {"byteCount", "size_t"}}},
    {"_strlen", {{"string", "const char *"}}},
    {"_malloc", {{"byteCount", "size_t"}}},
    {"_free", {{"allocation", "void *"}}}
  };
  std::map<U, NSArray *> cache;
  std::map<unsigned, NSMutableArray *> evidence;
  NSMutableOrderedSet *declarations = [NSMutableOrderedSet orderedSet];
  bool limited = false;
  for (NSDictionary *flow in flows) {
    const U site = [flow[@"site"] unsignedLongLongValue];
    auto ins = std::lower_bound(a.ins.begin(), a.ins.end(), site,
                                [](const Ins &i, U va) { return i.va < va; });
    if (ins == a.ins.end() || ins->va != site || !ins->direct || ins->needsRelocation ||
        ins->target == caller.start) continue;
    const U target = ins->target;
    const unsigned arg = [flow[@"argumentIndex"] unsignedIntValue];
    const unsigned param = [flow[@"parameterIndex"] unsignedIntValue];
    NSMutableDictionary *source = [@{@"address": hex(site), @"target": hex(target),
                                     @"parameterIndex": @(param)} mutableCopy];
    if (const auto stub = m.importStubs.find(target); stub != m.importStubs.end()) {
      const auto role = roles.find(stub->second);
      if (m.format != "Mach-O 64" || role == roles.end() || param >= role->second.size()) continue;
      const auto &[name, type] = role->second[param];
      source[@"import"] = str(stub->second);
      source[@"role"] = str(name);
      source[@"type"] = str(type);
    } else {
      if (!m.starts.contains(target)) continue;
      if (!cache.contains(target)) {
        // Bound extra work independently of the number of calls in the body.
        if (cache.size() >= 16) { limited = true; continue; }
        const auto found = std::lower_bound(a.funcs.begin(), a.funcs.end(), target,
                                           [](const Function &f, U va) { return f.start < va; });
        if (found == a.funcs.end() || found->start != target || !found->noCode.empty() ||
            (a.truncated && !a.ins.empty() && found->end >= a.ins.back().va + a.ins.back().size)) continue;
        Function callee = *found;
        auto cfg = recoverFlow(m, a, callee);
        // Do not call singleFunction here: recursive graphs stop at this edge.
        NSDictionary *types = functionSemantics(m, a, callee, cfg.successors, false, cfg.switches, true);
        cache[target] = types[@"candidates"] ?: @[];
      }
      for (NSDictionary *layout in cache.at(target)) {
        if ([layout[@"argumentIndex"] unsignedIntValue] != param) continue;
        source[@"role"] = recordRole(layout);
        source[@"type"] = [layout[@"type"] stringByAppendingString:@" *"];
        [declarations addObject:layout[@"declaration"]];
      }
      if (!source[@"role"]) continue;
    }
    if (!evidence.contains(arg)) evidence[arg] = list();
    [evidence[arg] addObject:source];
  }
  auto hints = list();
  for (const auto &[index, sites] : evidence) {
    NSArray *names = [sites valueForKey:@"role"], *types = [sites valueForKey:@"type"];
    const bool consistent = [NSSet setWithArray:names].count == 1 && [NSSet setWithArray:types].count == 1;
    [hints addObject:@{@"argumentIndex": @(index), @"sources": sites, @"confidence": @"inferred",
                       @"suggestedName": consistent && !limited ? names.firstObject : NSNull.null,
                       @"type": consistent && !limited ? types.firstObject : NSNull.null}];
  }
  suggestPrototype(report, hints);
  report[@"parameterHints"] = hints;
  report[@"referencedDeclarations"] = declarations.array;
  report[@"calleeLimitReached"] = @(limited);
}

// One function by its start address, with the body of the full export. A
// function that the report's instruction budget cuts off or does not reach is
// decoded again with a larger budget, because only one body is printed.
static constexpr unsigned requestInstructionLimit = 1u << 19;
static NSDictionary *singleFunction(const Image &m, unsigned limit, U address, bool typesOnly = false) {
  auto a = analyze(m, limit, false);
  auto find = [&] {
    return std::find_if(a.funcs.begin(), a.funcs.end(),
                        [&](const Function &f) { return f.start == address; });
  };
  auto cutOff = [&](auto at) {
    return a.truncated && !a.ins.empty() &&
           (at == a.funcs.end() ? address >= a.ins.back().va + a.ins.back().size
                                : at->end == a.ins.back().va + a.ins.back().size);
  };
  auto found = find();
  const bool beyond = cutOff(found);
  if (beyond) {
    a = analyze(m, requestInstructionLimit, false);
    found = find();
  }
  if (found == a.funcs.end())
    return @{@"error" : cutOff(found) ? @"The instruction budget ends before this address."
                                      : @"No function starts at this address."};
  Function f = *found;
  const bool scalar = m.arch == "arm64" || m.arch == "x86_64" || m.arch == "x86";
  auto flow = recoverFlow(m, a, f);
  if (typesOnly) {
    auto result = (m.arch == "arm64" || m.arch == "x86_64")
        ? functionSemantics(m, a, f, flow.successors, false, flow.switches, true) : @{};
    NSMutableDictionary *report = [result mutableCopy];
    if (!report[@"candidates"] && !report[@"reason"])
      report = [@{@"status": @"unavailable", @"reason": [result[@"limitations"] firstObject] ?: @"Unsupported function."} mutableCopy];
    parameterHints(m, a, f, report);
    report[@"boundaryRevision"] = @(boundaryRevision);
    report[@"end"] = hex(f.end);
    report[@"name"] = f.name.empty() ? [@"sub_" stringByAppendingString:[hex(f.start) substringFromIndex:2]] : str(f.name);
    report[@"beyondReportBudget"] = @(beyond);
    report[@"address"] = hex(f.start);
    report[@"architecture"] = str(m.arch);
    report[@"schema"] = @1;
    return report;
  }
  NSDictionary *semantic = scalar ? functionSemantics(m, a, f, flow.successors, true, flow.switches) : @{};
  return @{
    @"schema" : @1,
    @"boundaryRevision" : @(boundaryRevision),
    @"architecture" : str(m.arch),
    @"address" : hex(f.start),
    @"end" : hex(f.end),
    @"name" : f.name.empty() ? [@"sub_" stringByAppendingString:[hex(f.start) substringFromIndex:2]] : str(f.name),
    @"status" : semantic[@"status"] ?: @"unsupported",
    @"beyondReportBudget" : @(beyond),
    @"bestEffort" : semantic[@"bestEffort"] ?: @{
      @"status" : @"unavailable",
      @"reason" : [semantic[@"status"] isEqual:@"modeled"]
          ? @"This function is fully modeled. Its lines are in the analysis report."
          : @"Best-effort output covers ARM64 and x86-64 only."
    }
  };
}
template <class F> // builds the result from the parsed image
static char *analyzeBytes(const uint8_t *bytes, size_t size, const char *mode,
                          unsigned slice, unsigned limit, F report) {
  @autoreleasepool {
    NSDictionary *result;
    try {
      require(bytes && size && size <= GHOST_MAX_NATIVE_INPUT_BYTES,
              "input must be 1 byte to 128 MiB");
      auto image = parse({{bytes, size}}, mode ? mode : "auto", slice);
      require(limit > 0 && limit <= 65536,
              "instruction budget must be between 1 and 65536");
      result = report(image);
    } catch (const std::exception &e) {
      result = @{@"error" : str(e.what())};
    }
    return encodeReport(result);
  }
}
extern "C" char *ghost_analyze_with_limit(const uint8_t *bytes, size_t size,
                                          const char *mode, unsigned slice,
                                          unsigned limit) {
  return analyzeBytes(bytes, size, mode, slice, limit, [&](const Image &m) {
    return snapshot(m, analyze(m, limit), limit, mode ? mode : "auto", slice, false);
  });
}
extern "C" char *ghost_analyze_best_effort(const uint8_t *bytes, size_t size,
                                           const char *mode, unsigned slice,
                                           unsigned limit) {
  return analyzeBytes(bytes, size, mode, slice, limit, [&](const Image &m) {
    return snapshot(m, analyze(m, limit), limit, mode ? mode : "auto", slice, true);
  });
}
extern "C" char *ghost_best_effort_function(const uint8_t *bytes, size_t size,
                                            const char *mode, unsigned slice,
                                            unsigned limit, uint64_t address) {
  return analyzeBytes(bytes, size, mode, slice, limit, [&](const Image &m) {
    return singleFunction(m, limit, address);
  });
}
extern "C" char *ghost_function_types(const uint8_t *bytes, size_t size, const char *mode,
                                       unsigned slice, unsigned limit, uint64_t address) {
  return analyzeBytes(bytes, size, mode, slice, limit, [&](const Image &m) {
    return singleFunction(m, limit, address, true);
  });
}
void ghost_free(char *p) { free(p); }

extern "C" char *ghost_analyze(const uint8_t *bytes, size_t size,
                               const char *mode, unsigned slice) {
  return ghost_analyze_with_limit(bytes, size, mode, slice, 32768);
}
