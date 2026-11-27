#include "GhostCore.h"
#include <array>
#include <atomic>
#include <cstdint>
#include <iostream>
#include <memory>
#include <string>
#include <thread>
#include <vector>

int main() {
  const std::array<uint8_t, 8> arm = {0x40, 0x05, 0x80, 0x52, 0xc0, 0x03, 0x5f, 0xd6};
  const std::array<uint8_t, 6> x86 = {0xb8, 42, 0, 0, 0, 0xc3};
  auto analyze = [&](bool useArm) {
    auto result = std::unique_ptr<char, decltype(&ghost_free)>(
        ghost_analyze_with_limit(useArm ? arm.data() : x86.data(),
                                 useArm ? arm.size() : x86.size(),
                                 useArm ? "arm64" : "x86_64", 0, 16), ghost_free);
    return result ? std::string(result.get()) : std::string();
  };
  const std::array<std::string, 2> expected{analyze(false), analyze(true)};
  for (const auto& result : expected)
    if (result.find("return 42") == std::string::npos) return 1;
  std::atomic<bool> ok{true};
  std::vector<std::thread> workers;
  for (unsigned i = 0; i < 6; ++i)
    workers.emplace_back([&, i] {
      for (unsigned j = 0; j < 32; ++j) {
        const bool armInput = (i + j) % 2;
        if (analyze(armInput) != expected[armInput]) ok.store(false);
      }
    });
  for (auto& worker : workers) worker.join();
  std::cout << "192 concurrent C ABI calls across six threads; identical outputs: "
            << std::boolalpha << ok.load() << "\n";
  return ok.load() ? 0 : 1;
}
