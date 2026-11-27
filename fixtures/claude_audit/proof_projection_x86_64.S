// GHOST 9.1 audit regression (CA-01), x86-64 counterpart.
.intel_syntax noprefix
.text
.globl _ident
_ident:
  mov rax, rdi
  ret
.globl _lowonly
_lowonly:
  mov eax, edi
  ret
.globl _sum32
_sum32:
  mov eax, edi
  add eax, esi
  ret
