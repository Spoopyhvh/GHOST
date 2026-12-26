typedef unsigned long long W;
typedef struct { W a, b; } Pair;
#define IMPORT __declspec(dllimport)
#define API __declspec(dllexport) __declspec(noinline)

IMPORT W six(W, W, W, W, W, W);
IMPORT Pair make_pair(W, W);
IMPORT W read_pair(Pair);
IMPORT W add_more(W, ...);
IMPORT unsigned ExitThread(unsigned);
IMPORT unsigned by_number(unsigned);

API W stack_call(W x) { return six(x, 2, 3, 4, 5, 6) ^ x; }
API W pair_call(W x) { return read_pair(make_pair(x, 9)) + x; }
API W var_call(W x) { return add_more(x, 2ull, 3ull, 4ull, 5ull, 6ull) ^ x; }
API unsigned ordinal_call(unsigned x) { return by_number(x) ^ 5; }
API unsigned same_name(unsigned x) { return ExitThread(x) + 11; }
API W callback(W (*f)(W), W x) { return f(x) ^ x; }

W (*volatile fp)(W) = stack_call;
unsigned entry(void) {
    return (unsigned)(callback(fp, 1) ^ pair_call(2) ^ var_call(3) ^
                      ordinal_call(4) ^ same_name(5));
}
