typedef unsigned int u32;

__attribute__((noinline)) u32 exchange_mix(u32 a, u32 b) {
    a ^= b;
    b += a;
    return (a ^ b) - 7u;
}

__attribute__((noinline)) u32 early(u32 a, u32 b) {
    if (a < b) {
        if (a == 0) return b + 5u;
        return a - b;
    }
    return a ^ b;
}

__attribute__((noinline)) u32 exits(u32 a, u32 b) {
    u32 sum = 0;
    for (u32 i = 0; i < (a & 15u); ++i) {
        if (i == b) break;
        sum += i ^ b;
        if (sum == 11) return sum + 3u;
    }
    return sum;
}

__attribute__((noinline)) u32 recursive(u32 a, u32 b) {
    if (a == 0) return b;
    return (a ^ b) + recursive(a - 1u, b);
}

__attribute__((noinline)) u32 alias_pair(u32 *a, u32 *b) {
    *a = 13u;
    *b = 7u;
    return *a;
}
