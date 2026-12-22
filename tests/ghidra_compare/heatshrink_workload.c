#include "harness.h"
#include "heatshrink_encoder.h"
#include "heatshrink_decoder.h"
static uint8_t in[20000], out[60000], back[60000];
static void round_trip(int kind, size_t n, int w, int l, int chunk) {
  for (size_t i = 0; i < n; i++) in[i] = kind == 0 ? (uint8_t)rnd() : kind == 1 ? "a rose is a rose is a rose; "[(i + i / 131) % 28] : kind == 2 ? (uint8_t)(rnd() % 3) : 7;
  heatshrink_encoder *e = heatshrink_encoder_alloc((uint8_t)w, (uint8_t)l); SHOW("enc", e != 0); if (!e) return;
  size_t given = 0, made = 0, k = 0; int r;
  for (int pass = 0; pass < 2; pass++) {
    given = made = 0;
    while (given < n) { r = heatshrink_encoder_sink(e, in + given, n - given < (size_t)chunk ? n - given : (size_t)chunk, &k); given += k; SHOW("sink", r * 100000 + (long)k); do { r = heatshrink_encoder_poll(e, out + made, 97, &k); made += k; } while (r == HSER_POLL_MORE); }
    while (heatshrink_encoder_finish(e) == HSER_FINISH_MORE) { r = heatshrink_encoder_poll(e, out + made, 61, &k); made += k; SHOW("poll", r); }
    BYTES("packed", out, made); heatshrink_encoder_reset(e);
  }
  SHOW("null", heatshrink_encoder_sink(0, in, 1, &k)); SHOW("null", heatshrink_encoder_poll(e, 0, 1, &k)); SHOW("null", heatshrink_encoder_finish(0)); heatshrink_encoder_free(e);
  heatshrink_decoder *d = heatshrink_decoder_alloc((uint16_t)(chunk % 500 + 1), (uint8_t)w, (uint8_t)l); SHOW("dec", d != 0); if (!d) return;
  for (int pass = 0; pass < 2; pass++) {
    size_t got = 0; given = 0;
    while (given < made) { r = heatshrink_decoder_sink(d, out + given, made - given < (size_t)chunk ? made - given : (size_t)chunk, &k); given += k; do { r = heatshrink_decoder_poll(d, back + got, 89, &k); got += k; } while (r == HSDR_POLL_MORE); }
    while (heatshrink_decoder_finish(d) == HSDR_FINISH_MORE) { r = heatshrink_decoder_poll(d, back + got, 50, &k); got += k; if (!k) break; }
    BYTES("unpacked", back, got); SHOW("same", got == n && !memcmp(in, back, n)); heatshrink_decoder_reset(d);
  }
  SHOW("null", heatshrink_decoder_sink(d, 0, 1, &k)); SHOW("null", heatshrink_decoder_poll(0, back, 1, &k)); SHOW("null", heatshrink_decoder_finish(0)); heatshrink_decoder_free(d);
}
static void workload(void) {
  for (int kind = 0; kind < 4; kind++) { round_trip(kind, 5000, 8, 4, 64); round_trip(kind, 9000, 11, 5, 700); round_trip(kind, 300, 4, 3, 7); round_trip(kind, 1, 10, 9, 1); round_trip(kind, 0, 6, 3, 9); }
  round_trip(1, 10, 3, 3, 1); round_trip(1, 10, 16, 3, 1); round_trip(1, 10, 8, 8, 1); SHOW("zero", heatshrink_decoder_alloc(0, 8, 4) != 0);
}
