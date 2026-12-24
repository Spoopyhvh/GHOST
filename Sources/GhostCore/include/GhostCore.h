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
/* Optional, inferred argument layouts. Never used for proof or execution. */
char *ghost_function_types(const uint8_t *bytes,size_t size,const char *mode,unsigned slice,unsigned limit,uint64_t address);
/* The same report with semantic.bestEffort on every function that is not fully
   modeled. Proof, execution, signature and evidence code must not use it. */
char *ghost_analyze_best_effort(const uint8_t *bytes,size_t size,const char *mode,unsigned slice,unsigned limit);
/* The best-effort body of the function that starts at address, equal to the one
   in the full report. */
char *ghost_best_effort_function(const uint8_t *bytes,size_t size,const char *mode,unsigned slice,unsigned limit,uint64_t address);
/* The document that ghost_best_effort_function returned, with a shorter form of
   its lines in bestEffort.readable. Nothing else in it changes. */
char *ghost_readable_function(const char *document);
void ghost_free(char *document);
#ifdef __cplusplus
}
#endif
