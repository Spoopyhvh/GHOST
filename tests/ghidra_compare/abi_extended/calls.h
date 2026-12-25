#include <stdint.h>
typedef uint64_t Word;
typedef Word (*Callback)(Word, Word);
Word left(Word, Word);
Word right(Word, Word);
Word callback(Callback, Word, Word);
Word dispatch(Callback const *, Word, Word);
Word recursive(Word, unsigned);
Word nested(Word, Word, unsigned);
Word varlocal(Word, Word);
Word varimport(char *, Word, Word);
