#pragma once
#include <stddef.h>
#include <stdint.h>
#define GHOST_MAX_NATIVE_INPUT_BYTES (128u * 1024u * 1024u)
#ifdef __cplusplus
extern "C" {
#endif
/* The returned UTF-8 JSON document belongs to the caller. */
char *ghost_analyze(const uint8_t *bytes, size_t size, const char *mode,
                    unsigned slice);
char *ghost_analyze_with_limit(const uint8_t *bytes,size_t size,const char *mode,unsigned slice,unsigned limit);
/* Same report without semantic.bestEffort. Proof capture uses this: it checks
   modeled evidence only and has a short time limit. */
char *ghost_analyze_evidence(const uint8_t *bytes,size_t size,const char *mode,unsigned slice,unsigned limit);
void ghost_free(char *document);
#ifdef __cplusplus
}
#endif
