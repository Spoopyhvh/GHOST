#pragma once
#include <stddef.h>
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif
/* The returned UTF-8 JSON document belongs to the caller. */
char *ghost_analyze(const uint8_t *bytes, size_t size, const char *mode,
                    unsigned slice);
char *ghost_analyze_with_limit(const uint8_t *bytes,size_t size,const char *mode,unsigned slice,unsigned limit);
void ghost_free(char *document);
#ifdef __cplusplus
}
#endif
