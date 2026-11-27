// No runtime headers or target libraries are required for cross-compilation.
typedef unsigned long long word;

word audit_adjust(word x) { return x + 19; }

unsigned audit_counter = 4;

#if defined(__APPLE__)
// An absolute constant deliberately equals the address of the return instruction.
__asm__(".globl _audit_token\n_audit_token = 4");
#endif
