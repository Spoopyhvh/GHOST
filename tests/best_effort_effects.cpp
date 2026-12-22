// Prints the register effects the best-effort pass would use. Input rows are
// "mnemonic|operands|reads|writes" exactly as the decoder reported them.
#include "../Sources/GhostCore/RegisterEffects.hpp"
#include <iostream>
#include <sstream>
int main(int argc, char **argv) {
  const bool arm = argc > 1 && ghost::Str(argv[1]) == "arm64";
  auto list = [](const ghost::Str &text) {
    ghost::Vec<ghost::Str> out;
    std::stringstream in(text);
    for (ghost::Str item; std::getline(in, item, ',');)
      if (!item.empty()) out.push_back(item);
    return out;
  };
  for (ghost::Str row; std::getline(std::cin, row);) {
    std::stringstream in(row);
    ghost::Ins i{};
    ghost::Str reads, writes;
    std::getline(in, i.mnemonic, '|');
    std::getline(in, i.operands, '|');
    std::getline(in, reads, '|');
    std::getline(in, writes, '|');
    i.reads = list(reads);
    i.writes = list(writes);
    auto e = ghost::besteffort::registerEffects(i, arm);
    std::cout << (e.known ? "known" : "clobber") << '|';
    for (auto &r : e.reads) std::cout << r << ',';
    std::cout << '|';
    for (auto &r : e.writes) std::cout << r << ',';
    std::cout << '\n';
  }
}
