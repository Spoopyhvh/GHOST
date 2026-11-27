#include "GhostCore.h"
#include <array>
#include <charconv>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <mach-o/dyld.h>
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
                       : (strcmp(mode, "jvm") == 0)      ? "GhostJVM"
                       : (strcmp(mode, "python") == 0)   ? "GhostPython"
                                                         : "GhostLua";
  auto launcher = resolved.parent_path() / helper;
  execl(launcher.c_str(), launcher.c_str(), input, mode, nullptr);
  std::cerr << "Language launcher unavailable next to GhostCLI\n";
  return 1;
}
int main(int argc, char **argv) {
  if (argc == 3 && strcmp(argv[1], "--lua") == 0)
    return languageCLI(argv[2], "lua");
  if (argc >= 3 &&
      (strcmp(argv[2], "lua") == 0 || strcmp(argv[2], "luau") == 0 ||
       strcmp(argv[2], "javascript") == 0 || strcmp(argv[2], "wasm") == 0 ||
       strcmp(argv[2], "python") == 0 || strcmp(argv[2], "jvm") == 0))
    return languageCLI(argv[1], argv[2]);
  if (argc < 2 || argc > 5) {
    std::cerr << "usage: GhostCLI FILE|- "
                 "[auto|arm64|x86_64|x86|arm|thumb|riscv32|riscv64|lua|luau|"
                 "javascript|wasm|python|jvm] "
                 "[slice-index] "
                 "[instruction-budget]\n";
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
  std::ifstream file;
  std::istream *in = &std::cin;
  if (strcmp(argv[1], "-")) {
    file.open(argv[1], std::ios::binary);
    if (!file) {
      std::cerr << "cannot open input\n";
      return 1;
    }
    in = &file;
  }
  std::vector<uint8_t> bytes;
  std::array<char, 65536> block;
  while (*in) {
    in->read(block.data(), block.size());
    auto n = in->gcount();
    if (bytes.size() + n > 32u * 1024 * 1024) {
      std::cerr << "input exceeds 32 MiB\n";
      return 1;
    }
    bytes.insert(bytes.end(), block.data(), block.data() + n);
  }
  if (in->bad())
    return 1;
  auto json = ghost_analyze_with_limit(
      bytes.data(), bytes.size(), argc > 2 ? argv[2] : "auto", slice, limit);
  if (!json)
    return 1;
  bool error = strncmp(json, "{\"error\":", 9) == 0;
  std::cout << json << "\n";
  ghost_free(json);
  return error ? 1 : 0;
}
