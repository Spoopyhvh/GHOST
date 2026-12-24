#include "GhostCore.h"
#include <array>
#include <charconv>
#include <cerrno>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <fcntl.h>
#include <iostream>
#include <mach-o/dyld.h>
#include <strings.h>
#include <sys/stat.h>
#include <unistd.h>
#include <vector>
static int languageCLI(const char *input, const char *mode) {
  uint32_t size = 0;
  _NSGetExecutablePath(nullptr, &size);
  std::vector<char> path(size);
  if (_NSGetExecutablePath(path.data(), &size) != 0)
    return 1;
  std::error_code error;
  auto resolved = std::filesystem::canonical(path.data(), error);
  if (error)
    return 1;
  const char *helper = (strcmp(mode, "javascript") == 0) ? "GhostJavaScript"
                       : (strcmp(mode, "wasm") == 0)     ? "GhostWASM"
                       : (strcmp(mode, "jar") == 0)      ? "GhostJAR"
                       : (strcmp(mode, "jvm") == 0)      ? "GhostJVM"
                       : (strcmp(mode, "python") == 0)   ? "GhostPython"
                                                         : "GhostLua";
  auto launcher = resolved.parent_path() / helper;
  execl(launcher.c_str(), launcher.c_str(), input, mode, nullptr);
  std::cerr << "Language launcher unavailable next to GhostCLI\n";
  return 1;
}
int main(int argc, char **argv) {
  // One option at most, after the other arguments. A report has no best-effort
  // output unless it is asked for. --evidence-only states that explicitly.
  bool evidenceOnly = false, bestEffort = false, single = false, readable = false;
  const bool types = argc > 3 && strcmp(argv[argc - 2], "--types") == 0;
  uint64_t address = 0;
  if (argc > 2) {
    evidenceOnly = strcmp(argv[argc - 1], "--evidence-only") == 0;
    bestEffort = strcmp(argv[argc - 1], "--best-effort") == 0;
    if (evidenceOnly || bestEffort)
      --argc;
    else if (argc > 3 && (types || strcmp(argv[argc - 2], "--function") == 0 ||
                          strcmp(argv[argc - 2], "--readable") == 0)) {
      readable = strcmp(argv[argc - 2], "--readable") == 0;
      const char *text = argv[argc - 1], *end = text + strlen(text);
      auto [p, e] = strncmp(text, "0x", 2) == 0 ? std::from_chars(text + 2, end, address, 16)
                                               : std::from_chars_result{text, std::errc::invalid_argument};
      if (e != std::errc{} || p != end) {
        std::cerr << argv[argc - 2] << " needs a start address such as 0x100001000\n";
        return 2;
      }
      single = true;
      argc -= 2;
    }
  }
  if (argc == 3 && strcmp(argv[1], "--lua") == 0)
    return languageCLI(argv[2], "lua");
  if (argc < 2 || argc > 5) {
    std::cerr << "usage: GhostCLI FILE|- "
                 "[auto|arm64|x86_64|x86|arm|thumb|riscv32|riscv64|lua|luau|"
                 "javascript|wasm|python|jvm|jar] "
                 "[slice-index] "
                 "[instruction-budget] "
                 "[--best-effort|--function 0xADDRESS|--readable 0xADDRESS|--types 0xADDRESS|--evidence-only]\n";
    return 2;
  }
  unsigned slice = 0;
  if (argc >= 4) {
    auto end = argv[3] + strlen(argv[3]);
    auto [p, e] = std::from_chars(argv[3], end, slice);
    if (e != std::errc{} || p != end)
      return 2;
  }
  unsigned limit = 32768;
  if (argc == 5) {
    auto end = argv[4] + strlen(argv[4]);
    auto [p, e] = std::from_chars(argv[4], end, limit);
    if (e != std::errc{} || p != end || !limit || limit > 65536) {
      std::cerr << "invalid instruction budget\n";
      return 2;
    }
  }
  if ((argc == 2 || strcmp(argv[2], "auto") == 0) &&
      strcasecmp(std::filesystem::path(argv[1]).extension().c_str(), ".jar") == 0)
    return languageCLI(argv[1], "jar");
  if (argc >= 3 &&
      (strcmp(argv[2], "lua") == 0 || strcmp(argv[2], "luau") == 0 ||
       strcmp(argv[2], "javascript") == 0 || strcmp(argv[2], "wasm") == 0 ||
       strcmp(argv[2], "python") == 0 || strcmp(argv[2], "jvm") == 0 || strcmp(argv[2], "jar") == 0))
    return languageCLI(argv[1], argv[2]);
  const bool namedFile = strcmp(argv[1], "-") != 0;
  int fd = STDIN_FILENO;
  constexpr size_t maxBytes = GHOST_MAX_NATIVE_INPUT_BYTES;
  std::vector<uint8_t> bytes;
  if (namedFile) {
    fd = open(argv[1], O_RDONLY | O_NONBLOCK | O_CLOEXEC);
    struct stat st {};
    if (fd < 0 || fstat(fd, &st) < 0 || !S_ISREG(st.st_mode)) {
      if (fd >= 0) close(fd);
      std::cerr << "expected a readable regular file\n";
      return 1;
    }
    if (st.st_size < 0 || static_cast<uint64_t>(st.st_size) > maxBytes) {
      close(fd);
      std::cerr << "input exceeds 128 MiB\n";
      return 1;
    }
    bytes.reserve(static_cast<size_t>(st.st_size));
  }
  std::array<uint8_t, 65536> block;
  for (;;) {
    const ssize_t count = read(fd, block.data(), block.size());
    if (count < 0 && errno == EINTR) continue;
    if (count == 0) break;
    if (count < 0 || static_cast<size_t>(count) > maxBytes - bytes.size()) {
      if (namedFile) close(fd);
      std::cerr << (count < 0 ? "input read failed\n" : "input exceeds 128 MiB\n");
      return 1;
    }
    bytes.insert(bytes.end(), block.data(), block.data() + count);
  }
  if (namedFile) close(fd);
  const char *mode = argc > 2 ? argv[2] : "auto";
  auto json = single ? (types ? ghost_function_types : ghost_best_effort_function)(bytes.data(), bytes.size(), mode, slice, limit, address)
                     : (bestEffort ? ghost_analyze_best_effort : ghost_analyze_with_limit)(
                           bytes.data(), bytes.size(), mode, slice, limit);
  if (json && (readable || types)) {
    auto shorter = ghost_readable_function(json);
    ghost_free(json);
    json = shorter;
  }
  if (!json)
    return 1;
  bool error = strncmp(json, "{\"error\":", 9) == 0;
  std::cout << json << "\n";
  ghost_free(json);
  return error ? 1 : 0;
}
