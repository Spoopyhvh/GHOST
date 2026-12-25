#include <stdint.h>
typedef uint64_t Word;
typedef struct { Word a, b, c; } Triple;
Word joined(Word a, Word b, Word c);
Word looped(Word a, Word b, unsigned n);
Word variable(Word a, Word b, Word c);
Word spill(Word a, Word b);
Word stack10(Word, Word, Word, Word, Word, Word, Word, Word, Word, Word);
Triple triple(Word a, Word b);
Word consume(Word a, Word b);
int8_t narrow(int8_t a, uint8_t b, int16_t c, uint16_t d);
Word widen(Word a, Word b);
