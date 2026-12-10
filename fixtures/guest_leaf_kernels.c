/* Freestanding source-owned reference kernels for isolated guest verification. */
typedef unsigned long long u64;
#if defined(GHOST_LEAF_WEIGHTED)
u64 ghost_weighted(const u64 *values, u64 scale) {
    return (values[0] ^ values[2]) + values[3] * scale;
}
#elif defined(GHOST_LEAF_AFFINE)
double ghost_affine(const double *values, double scale) {
    return (values[0] - values[1]) * scale + values[3];
}
#elif defined(GHOST_LEAF_QUOTIENT)
double ghost_quotient(const double *values, double numerator) {
    return numerator / values[0];
}
#elif defined(GHOST_LEAF_BLEND)
u64 ghost_blend(const u64 *values, u64 bias) {
    return (values[0] + bias) ^ (values[1] - values[3]);
}
#endif

#if defined(GHOST_LEAF_STORING)
u64 ghost_storing(u64 *values, u64 next) {
    values[0] = next;
    return values[1];
}
#endif

#if defined(GHOST_LEAF_WIDER)
u64 ghost_wider(const u64 *values, u64 scale) {
    return values[4] * scale;
}
#endif
