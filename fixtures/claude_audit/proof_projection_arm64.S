// GHOST 9.1 audit regression (CA-01): 32-bit projections of 64-bit returns.
// ident returns all of x0. lowonly zero-extends w0. They differ whenever the
// upper half of the argument is non-zero.
.text
.globl _ident
_ident:
  ret
.globl _lowonly
_lowonly:
  mov w0, w0
  ret
// movfull copies all 64 bits. movlow copies 32 bits and zero-extends.
.globl _movfull
_movfull:
  mov x0, x1
  ret
.globl _movlow
_movlow:
  mov w0, w1
  ret
// Genuinely equivalent 32-bit computations (both zero-extend).
.globl _sum32
_sum32:
  add w0, w0, w1
  ret
.globl _sum32b
_sum32b:
  add w8, w1, w0
  mov w0, w8
  ret
