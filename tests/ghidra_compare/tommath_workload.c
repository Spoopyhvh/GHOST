#include "harness.h"
#include "tommath.h"
static void show(const char *name, int error, const mp_int *a) {
  static char text[9000]; size_t n = 0;
  SHOW(name, error);
  if (error == MP_OKAY) { SHOW("to_radix", mp_to_radix(a, text, sizeof text, &n, 16)); TEXT(name, text); }
}
static void number(mp_int *a, int bytes, int negative) {
  unsigned char b[600];
  for (int i = 0; i < bytes; i++) b[i] = (unsigned char)rnd();
  SHOW("from_ubin", mp_from_ubin(a, b, bytes));
  if (negative) SHOW("neg", mp_neg(a, a));
}
static void pair(int x, int y, int sign) {
  mp_int a, b, c, d, e; mp_digit g = 0; int n = 0; mp_bool yes = MP_NO; size_t w = 0; unsigned char raw[1300];
  SHOW("init_multi", mp_init_multi(&a, &b, &c, &d, &e, NULL));
  number(&a, x, sign & 1); number(&b, y, sign & 2);
  show("add", mp_add(&a, &b, &c), &c); show("sub", mp_sub(&a, &b, &c), &c); show("mul", mp_mul(&a, &b, &c), &c); show("sqr", mp_sqr(&a, &c), &c);
  show("div", mp_div(&a, &b, &c, &d), &c); show("rem", 0, &d); show("mod", mp_mod(&a, &b, &c), &c);
  show("and", mp_and(&a, &b, &c), &c); show("or", mp_or(&a, &b, &c), &c); show("xor", mp_xor(&a, &b, &c), &c); show("not", mp_complement(&a, &c), &c);
  show("gcd", mp_gcd(&a, &b, &c), &c); show("lcm", mp_lcm(&a, &b, &c), &c); show("abs", mp_abs(&a, &c), &c);
  show("exteuclid", mp_exteuclid(&a, &b, &c, &d, &e), &c); show("u2", 0, &d); show("u3", 0, &e);
  SHOW("cmp", mp_cmp(&a, &b)); SHOW("cmp_mag", mp_cmp_mag(&a, &b)); SHOW("cmp_d", mp_cmp_d(&a, 77));
  for (int k = 0; k < 130; k += 43) {
    show("mul_2d", mp_mul_2d(&a, k, &c), &c); show("div_2d", mp_div_2d(&a, k, &c, &d), &c); show("rest", 0, &d);
    show("mod_2d", mp_mod_2d(&a, k, &c), &c); show("rsh", mp_signed_rsh(&a, k, &c), &c); show("2expt", mp_2expt(&c, k), &c);
  }
  show("mul_2", mp_mul_2(&a, &c), &c); show("div_2", mp_div_2(&a, &c), &c);
  show("add_d", mp_add_d(&a, 12345, &c), &c); show("sub_d", mp_sub_d(&a, 12345, &c), &c); show("mul_d", mp_mul_d(&a, 98765, &c), &c);
  for (mp_digit k = 1; k < 20; k += 1) { show("div_d", mp_div_d(&a, k, &c, &g), &c); SHOW("d", g); SHOW("mod_d", mp_mod_d(&a, k, &g)); SHOW("d", g); }
  SHOW("count_bits", mp_count_bits(&a)); SHOW("cnt_lsb", mp_cnt_lsb(&a)); SHOW("even", mp_iseven(&a)); SHOW("odd", mp_isodd(&a));
  SHOW("u32", mp_get_mag_u32(&a)); SHOW("u64", mp_get_mag_u64(&a)); SHOW("i32", mp_get_i32(&a)); SHOW("i64", mp_get_i64(&a)); SHOW("l", mp_get_l(&a)); SHOW("ul", mp_get_mag_ul(&a));
  double v = mp_get_double(&a); BYTES("double", &v, 8);
  memset(raw, 0, sizeof raw); SHOW("to_ubin", mp_to_ubin(&a, raw, sizeof raw, &w)); SHOW("size", w); BYTES("raw", raw, sizeof raw); SHOW("ubin_size", mp_ubin_size(&a));
  SHOW("to_sbin", mp_to_sbin(&a, raw, sizeof raw, &w)); BYTES("raw", raw, sizeof raw); show("from_sbin", mp_from_sbin(&c, raw, w), &c); SHOW("sbin_size", mp_sbin_size(&a));
  SHOW("pack_count", mp_pack_count(&a, 0, 4)); SHOW("pack", mp_pack(raw, sizeof raw / 4, &w, MP_MSB_FIRST, 4, MP_BIG_ENDIAN, 0, &a)); BYTES("raw", raw, sizeof raw);
  show("unpack", mp_unpack(&c, w, MP_MSB_FIRST, 4, MP_BIG_ENDIAN, 0, raw), &c);
  char text[6000];
  for (int r = 2; r <= 64; r += 31) { SHOW("radix_size", mp_radix_size(&a, r, &n)); SHOW("n", n); SHOW("to_radix", mp_to_radix(&a, text, sizeof text, &w, r)); TEXT("radix", text); show("read_radix", mp_read_radix(&c, text, r), &c); }
  SHOW("is_square", mp_is_square(&a, &yes)); SHOW("yes", yes); show("sqrt", mp_sqrt(&a, &c), &c); show("root", mp_root_n(&a, 3, &c), &c); show("expt", mp_expt_n(&a, 3, &c), &c);
  SHOW("log", mp_log_n(&a, 10, &n)); SHOW("n", n); SHOW("log2", mp_log_n(&a, 8, &n)); SHOW("n", n);
  show("incr", mp_incr(&a), &a); show("decr", mp_decr(&a), &a); show("lshd", mp_lshd(&a, 3), &a); mp_rshd(&a, 2); show("rshd", 0, &a);
  mp_exch(&a, &b); show("exch", 0, &a); show("copy", mp_copy(&a, &c), &c); SHOW("shrink", mp_shrink(&c)); SHOW("grow", mp_grow(&c, 90)); mp_clamp(&c); show("clamp", 0, &c);
  mp_zero(&c); show("zero", 0, &c); mp_clear_multi(&a, &b, &c, &d, &e, NULL);
}
static void modular(const char *prime, int bytes) {
  mp_int p, a, b, c, d; mp_digit rho = 0; int n = 0; mp_bool yes = MP_NO;
  SHOW("init_multi", mp_init_multi(&p, &a, &b, &c, &d, NULL));
  SHOW("read", mp_read_radix(&p, prime, 16)); number(&a, bytes, 0); number(&b, bytes, 0);
  SHOW("mod", mp_mod(&a, &p, &a)); SHOW("mod", mp_mod(&b, &p, &b));
  show("addmod", mp_addmod(&a, &b, &p, &c), &c); show("submod", mp_submod(&a, &b, &p, &c), &c); show("mulmod", mp_mulmod(&a, &b, &p, &c), &c); show("sqrmod", mp_sqrmod(&a, &p, &c), &c);
  show("invmod", mp_invmod(&a, &p, &c), &c); show("exptmod", mp_exptmod(&a, &b, &p, &c), &c);
  SHOW("kronecker", mp_kronecker(&a, &p, &n)); SHOW("n", n); show("sqrtmod", mp_sqrtmod_prime(&a, &p, &c), &c);
  SHOW("setup", mp_montgomery_setup(&p, &rho)); SHOW("rho", rho); show("norm", mp_montgomery_calc_normalization(&c, &p), &c);
  show("mul", mp_mul(&a, &b, &d), &d); show("reduce", mp_montgomery_reduce(&d, &p, rho), &d);
  show("reduce_setup", mp_reduce_setup(&c, &p), &c); show("mul", mp_mul(&a, &b, &d), &d); show("reduce", mp_reduce(&d, &p, &c), &d);
  SHOW("dr", mp_dr_is_modulus(&p)); if (mp_dr_is_modulus(&p)) { mp_dr_setup(&p, &rho); mp_mul(&a, &b, &d); show("dr_reduce", mp_dr_reduce(&d, &p, rho), &d); }
  SHOW("2k", mp_reduce_is_2k(&p)); if (mp_reduce_is_2k(&p)) { SHOW("s", mp_reduce_2k_setup(&p, &rho)); mp_mul(&a, &b, &d); show("reduce_2k", mp_reduce_2k(&d, &p, rho), &d); }
  SHOW("2k_l", mp_reduce_is_2k_l(&p)); if (mp_reduce_is_2k_l(&p)) { SHOW("s", mp_reduce_2k_setup_l(&p, &c)); mp_mul(&a, &b, &d); show("reduce_2k_l", mp_reduce_2k_l(&d, &p, &c), &d); }
  mp_set(&a, 2); SHOW("fermat", mp_prime_fermat(&p, &a, &yes)); SHOW("yes", yes); SHOW("mr", mp_prime_miller_rabin(&p, &a, &yes)); SHOW("yes", yes);
  SHOW("lucas", mp_prime_strong_lucas_selfridge(&p, &yes)); SHOW("yes", yes); SHOW("frobenius", mp_prime_frobenius_underwood(&p, &yes)); SHOW("yes", yes);
  SHOW("is_prime", mp_prime_is_prime(&p, 0, &yes)); SHOW("yes", yes);
  mp_clear_multi(&p, &a, &b, &c, &d, NULL);
}
static void workload(void) {
  static const int sizes[][2] = {{1, 1}, {3, 2}, {8, 8}, {9, 4}, {16, 7}, {40, 40}, {64, 20}, {130, 128}};
  for (int i = 0; i < 8; i++) pair(sizes[i][0], sizes[i][1], i);
  modular("ffffffffffffffc5", 8); modular("7fffffffffffffffffffffffffffffff", 16); modular("ffffffff00000001000000000000000000000000ffffffffffffffffffffffff", 32);
  modular("11", 1); modular("ffffffffffffffffc90fdaa22168c234c4c6628b80dc1cd129024e088a67cc74020bbea63b139b22514a08798e3404ddef9519b3cd3a431b302b0a6df25f14374fe1356d6d51c245e485b576625e7ec6f44c42e9a63a3620ffffffffffffffff", 96);
  mp_int a, b;
  for (int k = -3; k <= 3; k++) {
    show("init_i32", mp_init_i32(&a, k * 1000003), &a); mp_clear(&a); show("init_i64", mp_init_i64(&a, k * 1000000000039ll), &a); mp_clear(&a); show("init_l", mp_init_l(&a, k), &a);
    mp_set_i32(&a, k); show("set_i32", 0, &a); mp_set_i64(&a, k * 5000000000ll); show("set_i64", 0, &a); mp_set_l(&a, k); mp_set_ul(&a, 7); mp_set_u32(&a, 9); mp_set_u64(&a, ~0ull); show("set_u64", 0, &a); mp_clear(&a);
  }
  show("init_u32", mp_init_u32(&a, 5), &a); mp_clear(&a); show("init_u64", mp_init_u64(&a, 1ull << 63), &a); mp_clear(&a); show("init_ul", mp_init_ul(&a, 6), &a); mp_clear(&a);
  show("init_set", mp_init_set(&a, 1234567), &a); show("init_copy", mp_init_copy(&b, &a), &b); mp_clear(&b); SHOW("init_size", mp_init_size(&b, 50)); mp_clear(&b);
  show("next_prime", mp_prime_next_prime(&a, 0, 0), &a); show("next_prime", mp_prime_next_prime(&a, 0, 1), &a); mp_clear(&a);
  for (int k = 100; k < 5000; k += 700) SHOW("trials", mp_prime_rabin_miller_trials(k));
  for (int k = -10; k < 2; k++) TEXT("error", mp_error_to_string((mp_err)k));
}
