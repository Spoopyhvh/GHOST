#pragma once
#include "Model.hpp"
namespace ghost::imports {
// The import that a call reaches, from the loader's own tables. Empty unless
// the name is exact. Names of functions inside the image are never used.
inline Str callee(const Image &m, const Ins &i) {
  if (i.flow != "call") return {};
  auto lookup = [](const std::map<U, Str> &table, U key) {
    const auto it = table.find(key);
    return it == table.end() ? Str{} : it->second;
  };
  if (i.needsRelocation) {
    for (U off = i.va; off < i.va + i.size; off++)
      if (auto name = lookup(m.importCalls, off); !name.empty()) return name;
    return {};
  }
  if (!i.direct)
    return i.indirectOperand && i.dataRefs.size() == 1 ? lookup(m.importSlots, i.dataRefs[0]) : Str{};
  if (auto name = lookup(m.importStubs, i.target); !name.empty()) return name;
  if (m.importSlots.empty()) return {};
  // ELF PLT entries and PE thunks: a jump through one import slot.
  for (const auto &s : m.sections) {
    if (!s.exec || i.target < s.va || i.target - s.va >= s.fileSize) continue;
    const U at = s.offset + (i.target - s.va), left = s.fileSize - (i.target - s.va);
    auto word = [&](U off) { return m.file.data.size() - at >= off + 4 && left >= off + 4 ? m.file.num(at + off, 4) : 0; };
    if (m.arch == "x86_64") {
      U skip = word(0) == 0xfa1e0ff3 ? 4 : 0; // ENDBR64
      if (left > skip + 7 && m.file.num(at + skip, 1) == 0xf2) skip++;
      if (left >= skip + 6 && m.file.num(at + skip, 2) == 0x25ff)
        return lookup(m.importSlots, i.target + skip + 6 + U(int64_t(int32_t(m.file.num(at + skip + 2, 4)))));
    } else if (m.arch == "arm64" && !m.file.big) {
      const U skip = word(0) == 0xd503245f ? 4 : 0; // BTI C
      const U page = word(skip), load = word(skip + 4), jump = word(skip + 12);
      if ((page & 0x9f00001f) == 0x90000010 && (load & 0xffc003ff) == 0xf9400211 && jump == 0xd61f0220) {
        U high = ((page >> 5) & 0x7ffff) << 2 | ((page >> 29) & 3);
        high = (high ^ (U{1} << 20)) - (U{1} << 20);
        return lookup(m.importSlots, ((i.target + skip) & ~U{4095}) + (high << 12) + ((load >> 10) & 0xfff) * 8);
      }
    }
    return {};
  }
  return {};
}
// Library functions documented never to return to the caller.
inline bool neverReturns(const Image &m, Str name) {
  static const std::set<Str> known = {
      "exit", "_exit", "_Exit", "quick_exit", "abort", "abort_report_np", "abort_with_payload",
      "abort_with_reason", "pthread_exit", "longjmp", "_longjmp", "siglongjmp",
      "err", "errc", "errx", "verr", "verrc", "verrx",
      "__assert_rtn", "__assert_fail", "__assert_perror_fail", "__assert", "__eprintf",
      "__stack_chk_fail", "__chk_fail", "__chk_fail_overflow", "__fortify_fail",
      "__cxa_throw", "__cxa_rethrow", "__cxa_bad_cast",
      "__cxa_bad_typeid", "__cxa_throw_bad_array_new_length", "__cxa_call_unexpected",
      "__cxa_pure_virtual", "__cxa_deleted_virtual", "_Unwind_Resume",
      "objc_exception_throw", "objc_exception_rethrow", "objc_terminate",
      "_ZSt9terminatev", "_ZSt10unexpectedv", "_ZSt17rethrow_exceptionSt13exception_ptr",
      "_ZSt17__throw_bad_allocv", "_ZSt16__throw_bad_castv", "_ZSt18__throw_bad_typeidv",
      "_ZSt21__throw_bad_exceptionv", "_ZSt25__throw_bad_function_callv",
      "_ZSt28__throw_bad_array_new_lengthv", "_ZSt19__throw_logic_errorPKc",
      "_ZSt20__throw_length_errorPKc", "_ZSt20__throw_domain_errorPKc", "_ZSt20__throw_out_of_rangePKc",
      "_ZSt24__throw_out_of_range_fmtPKcz", "_ZSt24__throw_invalid_argumentPKc",
      "_ZSt21__throw_runtime_errorPKc", "_ZSt19__throw_range_errorPKc",
      "_ZSt22__throw_overflow_errorPKc", "_ZSt23__throw_underflow_errorPKc",
      "_ZSt20__throw_system_errori", "_ZNSt3__120__throw_system_errorEiPKc",
      "_ZNSt3__122__libcpp_verbose_abortEPKcz", "_ZNSt3__121__throw_runtime_errorEPKc"};
  if (m.format.starts_with("PE")) {
    // PE import slots preserve both DLL and export name. Only fold ASCII
    // case on the DLL. An ambiguous provider cannot justify pruning code.
    const auto bang = name.find('!');
    if (bang == Str::npos || !bang) return false;
    Str dll = name.substr(0, bang);
    for (char &c : dll)
      if (c >= 'A' && c <= 'Z') c += 'a' - 'A';
    name.erase(0, bang + 1);
    static const std::map<Str, std::set<Str>> windows = {
        {"kernel32.dll", {"ExitProcess", "ExitThread", "FreeLibraryAndExitThread"}},
        {"kernelbase.dll", {"ExitThread"}},
        {"ntdll.dll", {"RtlExitUserProcess", "RtlExitUserThread"}},
        {"msvcrt.dll", {"exit", "_exit", "abort", "longjmp", "_CxxThrowException", "_purecall",
                        "?terminate@@YAXXZ", "_amsg_exit"}},
        {"ucrtbase.dll", {"exit", "_exit", "_Exit", "quick_exit", "abort", "longjmp", "_CxxThrowException",
                          "_invalid_parameter_noinfo_noreturn", "_invoke_watson", "_purecall", "terminate"}},
        {"vcruntime140.dll", {"_CxxThrowException", "_purecall", "longjmp", "__std_terminate"}}};
    const auto provider = windows.find(dll);
    return provider != windows.end() && provider->second.contains(name);
  }
  if (m.format == "Mach-O 64") {
    if (!name.starts_with("_")) return false;
    name.erase(0, 1);
  } else if (const auto version = name.find('@'); version != Str::npos)
    name.erase(version);
  return known.contains(name);
}
// Apple's stack probe has its own convention. It takes the frame size in x9 or
// rax and keeps every register except the linker's scratch registers and flags.
inline bool stackProbe(const Image &m, const Str &name) {
  return m.format == "Mach-O 64" && name == "____chkstk_darwin";
}
} // namespace ghost::imports
