// Freestanding C. No Windows headers, CRT or external libraries.
typedef unsigned long long W;
typedef struct { W a, b; } Pair;

W four(W a, W b, W c, W d) {
    return (a ^ b) + (c ^ d);
}

W six(W a, W b, W c, W d, W e, W f) {
    return a + 2*b + 3*c + 4*d + 5*e + 6*f;
}

Pair make_pair(W a, W b) {
    Pair p = {a + b, a ^ b};
    return p;
}

W read_pair(Pair p) {
    return p.a ^ (p.b << 1);
}

W add_more(W a, ...) {
    __builtin_va_list ap;
    __builtin_va_start(ap, a);
    W sum = a;
    for (unsigned i = 0; i < 5; ++i)
        sum += __builtin_va_arg(ap, W);
    __builtin_va_end(ap);
    return sum;
}

// An unrelated export with a familiar spelling deliberately returns.
unsigned ExitThread(unsigned x) { return x + 7; }
unsigned by_number(unsigned x) { return x ^ 77; }
