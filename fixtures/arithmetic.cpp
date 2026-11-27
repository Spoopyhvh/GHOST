struct Pair { int first; int second; };
extern "C" int sum_pair(Pair v) { return v.first + v.second; }
extern "C" int factorial(unsigned n) { return n < 2 ? 1 : n * factorial(n - 1); }
