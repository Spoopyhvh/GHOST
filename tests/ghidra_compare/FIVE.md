# Five functions side by side

Tool output is unedited. Written by `five.py`.

## cJSON_GetArraySize, cjson-arm64-O2

Source:

```c
CJSON_PUBLIC(int) cJSON_GetArraySize(const cJSON *array)
{
    cJSON *child = NULL;
    size_t size = 0;

    if (array == NULL)
    {
        return 0;
    }

    child = array->child;

    while(child != NULL)
    {
        size++;
        child = child->next;
    }

    /* FIXME: Can overflow here. Cannot be fixed without breaking the API */

    return (int)size;
}
```

Ghidra: 9 lines, 0 gotos, 3 casts, 0 register names; matches the original when run.

```c
int FUN_100001810(long param_1)

{
  int iVar1;
  long *plVar2;
  
  iVar1 = 0;
  if (param_1 != 0) {
    plVar2 = (long *)(param_1 + 0x10);
    iVar1 = -1;
    do {
      plVar2 = (long *)*plVar2;
      iVar1 = iVar1 + 1;
    } while (plVar2 != (long *)0x0);
  }
  return iVar1;
}
```

GHOST: 8 lines, 0 gotos, 9 casts, 2 register names; matches the original when run.

```c
uint64_t x0 = in_x0;
uint64_t x8;
if (!((uint64_t)(x0) == (uint64_t)(0ull))) {
  x8 = x0 + 16;
  x0 = (uint32_t)(4294967295u);
  do {
    x8 = *(uint64_t *)(x8);
    x0 = (uint32_t)(((uint32_t)(x0) + (uint32_t)(1u)));
  } while ((uint64_t)(x8) != (uint64_t)(0ull));
}
return x0;
```

## heatshrink_decoder_sink, heatshrink-arm64-O2

Source:

```c
HSD_sink_res heatshrink_decoder_sink(heatshrink_decoder *hsd,
        uint8_t *in_buf, size_t size, size_t *input_size) {
    if ((hsd == NULL) || (in_buf == NULL) || (input_size == NULL)) {
        return HSDR_SINK_ERROR_NULL;
    }

    size_t rem = HEATSHRINK_DECODER_INPUT_BUFFER_SIZE(hsd) - hsd->input_size;
    if (rem == 0) {
        *input_size = 0;
        return HSDR_SINK_FULL;
    }

    size = rem < size ? rem : size;
    LOG("-- sinking %zd bytes\n", size);
    /* copy into input buffer (at head of buffers) */
    memcpy(&hsd->buffers[hsd->input_size], in_buf, size);
    hsd->input_size += size;
    *input_size = size;
    return HSDR_SINK_OK;
}
```

Ghidra: 15 lines, 0 gotos, 9 casts, 0 register names; matches the original when run.

```c
undefined8 FUN_1000010d0(ushort *param_1,void *param_2,ulong param_3,size_t *param_4)

{
  ushort uVar1;
  undefined8 uVar2;
  size_t sVar3;
  
  uVar2 = 0xffffffff;
  if (((param_1 != (ushort *)0x0) && (param_2 != (void *)0x0)) && (param_4 != (size_t *)0x0)) {
    uVar1 = *param_1;
    if (param_1[8] == uVar1) {
      sVar3 = 0;
      uVar2 = 1;
    }
    else {
      sVar3 = (ulong)param_1[8] - (ulong)uVar1;
      if (param_3 <= sVar3) {
        sVar3 = param_3;
      }
      _memcpy((void *)((long)param_1 + (ulong)uVar1 + 0x12),param_2,sVar3);
      uVar2 = 0;
      *param_1 = uVar1 + (short)sVar3;
    }
    *param_4 = sVar3;
  }
  return uVar2;
}
```

GHOST: 43 lines, 0 gotos, 35 casts, 14 register names; matches the original when run.

```c
uint64_t cmp_l;
uint64_t cmp_r;
uint64_t sp = in_sp;
uint64_t x0 = in_x0;
uint64_t x1 = in_x1;
uint64_t x19 = in_x19;
uint64_t x2 = in_x2;
uint64_t x20 = in_x20;
uint64_t x21 = in_x21;
uint64_t x22 = in_x22;
uint64_t x29 = in_x29;
uint64_t x3 = in_x3;
uint64_t x30 = in_x30;
uint64_t x8;
*(uint64_t *)(sp - 48) = x22;
*(uint64_t *)(sp - 40) = x21;
sp = sp - 48;
*(uint64_t *)(sp + 16) = x20;
*(uint64_t *)(sp + 24) = x19;
*(uint64_t *)(sp + 32) = x29;
*(uint64_t *)(sp + 40) = x30;
x29 = sp + 32;
x19 = x0;
x0 = (uint32_t)(4294967295u);
if (!((uint64_t)(x19) == (uint64_t)(0ull))) {
  if (!((uint64_t)(x1) == (uint64_t)(0ull))) {
    if (!((uint64_t)(x3) == (uint64_t)(0ull))) {
      x8 = *(uint16_t *)(x19 + 16);
      x21 = *(uint16_t *)(x19);
      cmp_l = (uint32_t)(x8);
      cmp_r = (uint32_t)(x21);
      if ((uint32_t)(cmp_l) != (uint32_t)(cmp_r)) {
        x8 = x8 - x21;
        cmp_l = x8;
        cmp_r = x2;
        x20 = (uint64_t)(cmp_l) < (uint64_t)(cmp_r) ? x8 : x2;
        x8 = x19 + x21;
        x0 = x8 + 18;
        x2 = x20;
        x22 = x3;
        __call(x0 /* likely */, x1 /* possible */, x2 /* likely */); /* bl #0x10000171c; imported _memcpy; target effects unresolved, Apple ARM64 convention inferred: sp, x19, x20, x21, x22 kept, other registers a call may change, flags and memory are unknown after this; possible further arguments: x3 to x7 unchanged since entry */
        x3 = x22;
        x0 = (uint32_t)(0u);
        x8 = (uint32_t)(((uint32_t)(x21) + (uint32_t)(x20)));
        *(uint16_t *)(x19) = (uint16_t)(x8);
      } else {
        x20 = 0ull;
        x0 = (uint32_t)(1u);
      }
      *(uint64_t *)(x3) = x20;
    }
  }
}
x29 = *(uint64_t *)(sp + 32); /* entry value of x29, stored at 0x1000010d8, inferred */
x30 = *(uint64_t *)(sp + 40); /* entry value of x30, stored at 0x1000010d8, inferred */
x20 = *(uint64_t *)(sp + 16); /* entry value of x20, stored at 0x1000010d4, inferred */
x19 = *(uint64_t *)(sp + 24); /* entry value of x19, stored at 0x1000010d4, inferred */
x22 = *(uint64_t *)(sp); /* entry value of x22, stored at 0x1000010d0, inferred */
x21 = *(uint64_t *)(sp + 8); /* entry value of x21, stored at 0x1000010d0, inferred */
sp = sp + 48;
return x0;
```

## gzbuffer, zlib-x86_64-O2

Source:

```c
int ZEXPORT gzbuffer(gzFile file, unsigned size) {
    gz_statep state;

    /* get internal structure and check integrity */
    if (file == NULL)
        return -1;
    state = (gz_statep)file;
    if (state->mode != GZ_READ && state->mode != GZ_WRITE)
        return -1;

    /* make sure we haven't already allocated memory */
    if (state->size != 0)
        return -1;

    /* check and set requested size */
    if ((size << 1) < size)
        return -1;              /* need to be able to double it */
    if (size < 8)
        size = 8;               /* needed to behave well with flushing */
    state->want = size;
    return 0;
}
```

Ghidra: 10 lines, 0 gotos, 5 casts, 0 register names; matches the original when run.

```c
undefined8 FUN_1000064a0(long param_1,uint param_2)

{
  uint uVar1;
  undefined8 uVar2;
  
  uVar2 = 0xffffffff;
  if (((param_1 != 0) &&
      (((*(int *)(param_1 + 0x18) == 0x79b1 || (*(int *)(param_1 + 0x18) == 0x1c4f)) &&
       (-1 < (int)param_2)))) && (*(int *)(param_1 + 0x28) == 0)) {
    uVar1 = 8;
    if (8 < param_2) {
      uVar1 = param_2;
    }
    *(uint *)(param_1 + 0x2c) = uVar1;
    uVar2 = 0;
  }
  return uVar2;
}
```

GHOST: 41 lines, 11 gotos, 28 casts, 9 register names; does not compile: call to undeclared function '__flags_compare'; ISO C99 and later do not support implicit function declarations [-Wimplicit-function-declaration].

```c
uint64_t cmp_l;
uint64_t cmp_r;
flags_t flags;
uint64_t mem;
uint64_t rax;
uint64_t rbp = in_rbp;
uint64_t rcx;
uint64_t rdi = in_rdi;
uint64_t rsi = in_rsi;
uint64_t rsp = in_rsp;
block_0:
*(uint64_t *)(rsp - 8) = rbp;
rsp = rsp - 8;
rax = (uint32_t)(4294967295u);
cmp_l = rdi;
cmp_r = 0ull;
if ((uint64_t)(cmp_l) == (uint64_t)(cmp_r)) goto block_6;
goto block_1;
block_1:
rcx = *(uint32_t *)(rdi + 24);
cmp_l = (uint32_t)(rcx);
cmp_r = (uint32_t)(31153u);
if ((uint32_t)(cmp_l) == (uint32_t)(cmp_r)) goto block_3;
goto block_2;
block_2:
cmp_l = (uint32_t)(rcx);
cmp_r = (uint32_t)(7247u);
if ((uint32_t)(cmp_l) != (uint32_t)(cmp_r)) goto block_6;
goto block_3;
block_3:
flags = __flags_compare(rsi, 0u);
if (__cond_js(flags)) goto block_6;
goto block_4;
block_4:
mem = *(uint32_t *)(rdi + 40);
cmp_l = (uint32_t)(mem);
cmp_r = (uint32_t)(0u);
if ((uint32_t)(cmp_l) != (uint32_t)(cmp_r)) goto block_6;
goto block_5;
block_5:
cmp_l = (uint32_t)(rsi);
cmp_r = (uint32_t)(9u);
rax = (uint32_t)(8u);
rax = (uint32_t)((uint32_t)(cmp_l) >= (uint32_t)(cmp_r) ? rsi : rax);
*(uint32_t *)(rdi + 44) = (uint32_t)(rax);
rax = (uint32_t)(0u);
goto block_6;
block_6:
rbp = *(uint64_t *)(rsp); /* entry value of rbp, stored at 0x1000064a0, inferred */
rsp = rsp + 8;
return rax;
/* padding, not reached by any known edge */
```

## cJSON_Delete, cjson-arm64-O2

Source:

```c
CJSON_PUBLIC(void) cJSON_Delete(cJSON *item)
{
    cJSON *next = NULL;
    while (item != NULL)
    {
        next = item->next;
        if (!(item->type & cJSON_IsReference) && (item->child != NULL))
        {
            cJSON_Delete(item->child);
        }
        if (!(item->type & cJSON_IsReference) && (item->valuestring != NULL))
        {
            global_hooks.deallocate(item->valuestring);
            item->valuestring = NULL;
        }
        if (!(item->type & cJSON_StringIsConst) && (item->string != NULL))
        {
            global_hooks.deallocate(item->string);
            item->string = NULL;
        }
        global_hooks.deallocate(item);
        item = next;
    }
}
```

Ghidra: 18 lines, 0 gotos, 9 casts, 0 register names; does not compile: too few arguments to function call, single argument 'param_1' was not specified.

```c
void FUN_1000006ec(long *param_1)

{
  uint uVar1;
  long *plVar2;
  
  if (param_1 != (long *)0x0) {
    do {
      plVar2 = (long *)*param_1;
      uVar1 = *(uint *)(param_1 + 3);
      if (((uVar1 >> 8 & 1) == 0) && (param_1[2] != 0)) {
        FUN_1000006ec();
        uVar1 = *(uint *)(param_1 + 3);
      }
      if (((uVar1 >> 8 & 1) == 0) && (param_1[4] != 0)) {
        (*(code *)PTR__free_10000c010)();
        param_1[4] = 0;
        uVar1 = *(uint *)(param_1 + 3);
      }
      if (((uVar1 >> 9 & 1) == 0) && (param_1[7] != 0)) {
        (*(code *)PTR__free_10000c010)();
        param_1[7] = 0;
      }
      (*(code *)PTR__free_10000c010)(param_1);
      param_1 = plVar2;
    } while (plVar2 != (long *)0x0);
  }
  return;
}
```

GHOST: 71 lines, 21 gotos, 40 casts, 9 register names; matches the original when run.

```c
uint64_t sp = in_sp;
uint64_t x0 = in_x0;
uint64_t x19 = in_x19;
uint64_t x20 = in_x20;
uint64_t x21 = in_x21;
uint64_t x22 = in_x22;
uint64_t x29 = in_x29;
uint64_t x30 = in_x30;
uint64_t x8;
block_0:
if ((uint64_t)(x0) == (uint64_t)(0ull)) goto block_13;
goto block_1;
block_1:
*(uint64_t *)(sp - 48) = x22;
*(uint64_t *)(sp - 40) = x21;
sp = sp - 48;
*(uint64_t *)(sp + 16) = x20;
*(uint64_t *)(sp + 24) = x19;
*(uint64_t *)(sp + 32) = x29;
*(uint64_t *)(sp + 40) = x30;
x29 = sp + 32;
x19 = x0;
x21 = 4295016448ull;
goto block_3;
block_2:
x8 = *(uint64_t *)(x21 + 16);
x0 = x20;
x0 = __call_indirect(x8)(x0 /* likely */); /* blr x8; target effects unresolved, Apple ARM64 convention inferred: sp, x19, x21 kept, other registers a call may change, flags and memory are unknown after this */
if ((uint64_t)(x19) == (uint64_t)(0ull)) goto block_12;
goto block_3;
block_3:
x20 = x19;
x19 = *(uint64_t *)(x19);
x8 = *(uint32_t *)(x20 + 24);
if ((((uint32_t)(x8) >> (uint32_t)(8u)) & 1u) != 0u) goto block_6;
goto block_4;
block_4:
x0 = *(uint64_t *)(x20 + 16);
if ((uint64_t)(x0) == (uint64_t)(0ull)) goto block_6;
goto block_5;
block_5:
__call(x0 /* possible */); /* bl #0x1000006ec; target effects unresolved, Apple ARM64 convention inferred: sp, x19, x20, x21 kept, other registers a call may change, flags and memory are unknown after this */
x8 = *(uint32_t *)(x20 + 24);
goto block_6;
block_6:
if ((((uint32_t)(x8) >> (uint32_t)(8u)) & 1u) != 0u) goto block_9;
goto block_7;
block_7:
x0 = *(uint64_t *)(x20 + 32);
if ((uint64_t)(x0) == (uint64_t)(0ull)) goto block_9;
goto block_8;
block_8:
x8 = *(uint64_t *)(x21 + 16);
__call_indirect(x8)(x0 /* possible */); /* blr x8; target effects unresolved, Apple ARM64 convention inferred: sp, x19, x20, x21 kept, other registers a call may change, flags and memory are unknown after this */
*(uint64_t *)(x20 + 32) = 0ull;
x8 = *(uint32_t *)(x20 + 24);
goto block_9;
block_9:
if ((((uint32_t)(x8) >> (uint32_t)(9u)) & 1u) != 0u) goto block_2;
goto block_10;
block_10:
x0 = *(uint64_t *)(x20 + 56);
if ((uint64_t)(x0) == (uint64_t)(0ull)) goto block_2;
goto block_11;
block_11:
x8 = *(uint64_t *)(x21 + 16);
__call_indirect(x8)(x0 /* possible */); /* blr x8; target effects unresolved, Apple ARM64 convention inferred: sp, x19, x20, x21 kept, other registers a call may change, flags and memory are unknown after this */
*(uint64_t *)(x20 + 56) = 0ull;
goto block_2;
block_12:
x29 = *(uint64_t *)(sp + 32); /* entry value of x29, stored at 0x1000006f8, inferred */
x30 = *(uint64_t *)(sp + 40); /* entry value of x30, stored at 0x1000006f8, inferred */
x20 = *(uint64_t *)(sp + 16); /* entry value of x20, stored at 0x1000006f4, inferred */
x19 = *(uint64_t *)(sp + 24); /* entry value of x19, stored at 0x1000006f4, inferred */
x22 = *(uint64_t *)(sp); /* entry value of x22, stored at 0x1000006f0, inferred */
x21 = *(uint64_t *)(sp + 8); /* entry value of x21, stored at 0x1000006f0, inferred */
sp = sp + 48;
goto block_13;
block_13:
return x0;
```

## adler32_z, zlib-arm64-O2

Source:

```c
uLong ZEXPORT adler32_z(uLong adler, const Bytef *buf, z_size_t len) {
    unsigned long sum2;
    unsigned n;

    /* split Adler-32 into component sums */
    sum2 = (adler >> 16) & 0xffff;
    adler &= 0xffff;

    /* in case user likes doing a byte at a time, keep it fast */
    if (len == 1) {
        adler += buf[0];
        if (adler >= BASE)
            adler -= BASE;
        sum2 += adler;
        if (sum2 >= BASE)
            sum2 -= BASE;
        return adler | (sum2 << 16);
    }

    /* initial Adler-32 value (deferred check for len == 1 speed) */
    if (buf == Z_NULL)
        return 1L;

    /* in case short lengths are provided, keep it somewhat fast */
    if (len < 16) {
        while (len--) {
            adler += *buf++;
            sum2 += adler;
        }
        if (adler >= BASE)
            adler -= BASE;
        MOD28(sum2);            /* only added so many BASE's */
        return adler | (sum2 << 16);
    }

    /* do length NMAX blocks -- requires just one modulo operation */
    while (len >= NMAX) {
        len -= NMAX;
        n = NMAX / 16;          /* NMAX is divisible by 16 */
        do {
            DO16(buf);          /* 16 sums unrolled */
            buf += 16;
        } while (--n);
        MOD(adler);
        MOD(sum2);
    }

    /* do remaining bytes (less than NMAX, still just one modulo) */
    if (len) {                  /* avoid modulos if none remaining */
        while (len >= 16) {
            len -= 16;
            DO16(buf);
            buf += 16;
        }
        while (len--) {
            adler += *buf++;
            sum2 += adler;
        }
        MOD(adler);
        MOD(sum2);
    }

    /* return recombined sums */
    return adler | (sum2 << 16);
}
```

Ghidra: 88 lines, 2 gotos, 31 casts, 0 register names; matches the original when run.

```c
ulong FUN_1000005fc(ulong param_1,byte *param_2,ulong param_3)

{
  long lVar1;
  long lVar2;
  long lVar3;
  long lVar4;
  long lVar5;
  long lVar6;
  long lVar7;
  long lVar8;
  long lVar9;
  long lVar10;
  long lVar11;
  long lVar12;
  long lVar13;
  long lVar14;
  long lVar15;
  ulong uVar16;
  ulong uVar17;
  bool bVar18;
  ulong uVar19;
  ulong uVar20;
  int iVar21;
  byte *pbVar22;
  
  uVar19 = param_1 >> 0x10 & 0xffff;
  param_1 = param_1 & 0xffff;
  if (param_3 == 1) {
    param_1 = param_1 + *param_2;
    uVar17 = param_1 - 0xfff1;
    if (param_1 < 0xfff1) {
      uVar17 = param_1;
    }
    uVar20 = (uVar17 + uVar19) * 0x10000;
    uVar16 = uVar20 - 0xfff10000;
    if (uVar17 + uVar19 < 0xfff1) {
      uVar16 = uVar20;
    }
    return uVar16 | uVar17;
  }
  if (param_2 == (byte *)0x0) {
    return 1;
  }
  if (param_3 < 0x10) {
    for (; param_3 != 0; param_3 = param_3 - 1) {
      param_1 = param_1 + *param_2;
      uVar19 = param_1 + uVar19;
      param_2 = param_2 + 1;
    }
    uVar17 = param_1 - 0xfff1;
    if (param_1 < 0xfff1) {
      uVar17 = param_1;
    }
    return uVar17 | (uVar19 % 0xfff1) * 0x10000;
  }
  if (0x15a < param_3 >> 4) {
    do {
      iVar21 = -0x15b;
      pbVar22 = param_2;
      do {
        lVar1 = param_1 + *pbVar22;
        lVar2 = lVar1 + (ulong)pbVar22[1];
        lVar3 = lVar2 + (ulong)pbVar22[2];
        lVar4 = lVar3 + (ulong)pbVar22[3];
        lVar5 = lVar4 + (ulong)pbVar22[4];
        lVar6 = lVar5 + (ulong)pbVar22[5];
        lVar7 = lVar6 + (ulong)pbVar22[6];
        lVar8 = lVar7 + (ulong)pbVar22[7];
        lVar9 = lVar8 + (ulong)pbVar22[8];
        lVar10 = lVar9 + (ulong)pbVar22[9];
        lVar11 = lVar10 + (ulong)pbVar22[10];
        lVar12 = lVar11 + (ulong)pbVar22[0xb];
        lVar13 = lVar12 + (ulong)pbVar22[0xc];
        lVar14 = lVar13 + (ulong)pbVar22[0xd];
        lVar15 = lVar14 + (ulong)pbVar22[0xe];
        param_1 = lVar15 + (ulong)pbVar22[0xf];
        uVar19 = lVar1 + uVar19 + lVar2 + lVar3 + lVar4 + lVar5 + lVar6 + lVar7 + lVar8 + lVar9 +
                 lVar10 + lVar11 + lVar12 + lVar13 + lVar14 + lVar15 + param_1;
        pbVar22 = pbVar22 + 0x10;
        bVar18 = iVar21 != -1;
        iVar21 = iVar21 + 1;
      } while (bVar18);
      param_3 = param_3 - 0x15b0;
      param_2 = param_2 + 0x15b0;
      param_1 = param_1 % 0xfff1;
      uVar19 = uVar19 % 0xfff1;
    } while (0x15a < param_3 >> 4);
    if (param_3 == 0) goto LAB_100000924;
    if (param_3 < 0x10) goto LAB_1000008d4;
  }
  do {
    param_3 = param_3 - 0x10;
    lVar1 = param_1 + *param_2;
    lVar2 = lVar1 + (ulong)param_2[1];
    lVar3 = lVar2 + (ulong)param_2[2];
    lVar4 = lVar3 + (ulong)param_2[3];
    lVar5 = lVar4 + (ulong)param_2[4];
    lVar6 = lVar5 + (ulong)param_2[5];
    lVar7 = lVar6 + (ulong)param_2[6];
    lVar8 = lVar7 + (ulong)param_2[7];
    lVar9 = lVar8 + (ulong)param_2[8];
    lVar10 = lVar9 + (ulong)param_2[9];
    lVar11 = lVar10 + (ulong)param_2[10];
    lVar12 = lVar11 + (ulong)param_2[0xb];
    lVar13 = lVar12 + (ulong)param_2[0xc];
    lVar14 = lVar13 + (ulong)param_2[0xd];
    lVar15 = lVar14 + (ulong)param_2[0xe];
    param_1 = lVar15 + (ulong)param_2[0xf];
    uVar19 = lVar1 + uVar19 + lVar2 + lVar3 + lVar4 + lVar5 + lVar6 + lVar7 + lVar8 + lVar9 + lVar10
             + lVar11 + lVar12 + lVar13 + lVar14 + lVar15 + param_1;
    param_2 = param_2 + 0x10;
  } while (0xf < param_3);
  for (; param_3 != 0; param_3 = param_3 - 1) {
LAB_1000008d4:
    param_1 = param_1 + *param_2;
    uVar19 = param_1 + uVar19;
    param_2 = param_2 + 1;
  }
  param_1 = param_1 % 0xfff1;
  uVar19 = uVar19 % 0xfff1;
LAB_100000924:
  return param_1 | uVar19 << 0x10;
}
```

GHOST: 257 lines, 29 gotos, 119 casts, 14 register names; matches the original when run.

```c
uint64_t cmp_l;
uint64_t cmp_r;
uint64_t x0 = in_x0;
uint64_t x1 = in_x1;
uint64_t x10;
uint64_t x11;
uint64_t x12;
uint64_t x13;
uint64_t x14;
uint64_t x15;
uint64_t x16;
uint64_t x2 = in_x2;
uint64_t x8;
uint64_t x9;
block_0:
x8 = (uint32_t)((uint32_t)(x0) >> 16u);
x9 = ((uint64_t)(x0) & (uint64_t)(65535ull));
cmp_l = x2;
cmp_r = 1ull;
if ((uint64_t)(cmp_l) != (uint64_t)(cmp_r)) goto block_2;
goto block_1;
block_1:
x10 = *(uint8_t *)(x1);
x11 = 18446744073709486095ull;
x9 = x9 + x10;
x10 = x9 + x11;
x11 = (uint32_t)(65520u);
cmp_l = x9;
cmp_r = 65520ull;
x9 = (uint64_t)(cmp_l) > (uint64_t)(cmp_r) ? x10 : x9;
x8 = x9 + x8;
cmp_l = x8;
cmp_r = 65520ull;
x8 = x8 << 16ull;
x10 = 18446744073709486080ull;
x10 = 18446744069415567360ull;
x10 = x8 + x10;
x8 = (uint64_t)(cmp_l) > (uint64_t)(cmp_r) ? x10 : x8;
x0 = ((uint64_t)(x8) | (uint64_t)(x9));
return x0;
block_2:
if ((uint64_t)(x1) == (uint64_t)(0ull)) goto block_7;
goto block_3;
block_3:
cmp_l = x2;
cmp_r = 16ull;
if ((uint64_t)(cmp_l) >= (uint64_t)(cmp_r)) goto block_8;
goto block_4;
block_4:
if ((uint64_t)(x2) == (uint64_t)(0ull)) goto block_6;
goto block_5;
block_5:
x10 = *(uint8_t *)(x1);
x1 = x1 + 1;
x9 = x9 + x10;
x8 = x9 + x8;
cmp_l = x2;
cmp_r = 1ull;
x2 = x2 - 1;
if ((uint64_t)(cmp_l) != (uint64_t)(cmp_r)) goto block_5;
goto block_6;
block_6:
x10 = 18446744073709486095ull;
x10 = x9 + x10;
x11 = (uint32_t)(65520u);
cmp_l = x9;
cmp_r = 65520ull;
x9 = (uint64_t)(cmp_l) > (uint64_t)(cmp_r) ? x10 : x9;
x10 = 50637ull;
x10 = 221234637ull;
x10 = 966588876237ull;
x10 = 4223091239536077ull;
x10 = (uint64_t)((uint128_t)x8 * x10 >> 64);
x11 = x8 - x10;
x10 = ((uint64_t)(x10) + ((uint64_t)(x11) >> 1ull));
x10 = (uint64_t)(x10) >> 15ull;
x11 = (uint32_t)(65521u);
x8 = x8 - x10 * x11;
x0 = ((uint64_t)(x9) | ((uint64_t)(x8) << 16ull));
return x0;
block_7:
x0 = (uint32_t)(1u);
return 1ull;
block_8:
x10 = (uint64_t)(x2) >> 4ull;
cmp_l = x10;
cmp_r = 347ull;
if ((uint64_t)(cmp_l) < (uint64_t)(cmp_r)) goto block_15;
goto block_9;
block_9:
x10 = 18446744073709546064ull;
x11 = (uint32_t)(5552u);
x12 = 50637ull;
x12 = 221234637ull;
x12 = 966588876237ull;
x12 = 4223091239536077ull;
x13 = (uint32_t)(65521u);
goto block_10;
block_10:
x14 = (uint32_t)(4294966949u);
x15 = x1;
goto block_11;
block_11:
x16 = *(uint8_t *)(x15);
x9 = x9 + x16;
x8 = x9 + x8;
x16 = *(uint8_t *)(x15 + 1);
x9 = x9 + x16;
x8 = x8 + x9;
x16 = *(uint8_t *)(x15 + 2);
x9 = x9 + x16;
x8 = x8 + x9;
x16 = *(uint8_t *)(x15 + 3);
x9 = x9 + x16;
x8 = x8 + x9;
x16 = *(uint8_t *)(x15 + 4);
x9 = x9 + x16;
x8 = x8 + x9;
x16 = *(uint8_t *)(x15 + 5);
x9 = x9 + x16;
x8 = x8 + x9;
x16 = *(uint8_t *)(x15 + 6);
x9 = x9 + x16;
x8 = x8 + x9;
x16 = *(uint8_t *)(x15 + 7);
x9 = x9 + x16;
x8 = x8 + x9;
x16 = *(uint8_t *)(x15 + 8);
x9 = x9 + x16;
x8 = x8 + x9;
x16 = *(uint8_t *)(x15 + 9);
x9 = x9 + x16;
x8 = x8 + x9;
x16 = *(uint8_t *)(x15 + 10);
x9 = x9 + x16;
x8 = x8 + x9;
x16 = *(uint8_t *)(x15 + 11);
x9 = x9 + x16;
x8 = x8 + x9;
x16 = *(uint8_t *)(x15 + 12);
x9 = x9 + x16;
x8 = x8 + x9;
x16 = *(uint8_t *)(x15 + 13);
x9 = x9 + x16;
x8 = x8 + x9;
x16 = *(uint8_t *)(x15 + 14);
x9 = x9 + x16;
x8 = x8 + x9;
x16 = *(uint8_t *)(x15 + 15);
x9 = x9 + x16;
x8 = x8 + x9;
x15 = x15 + 16;
cmp_l = (uint32_t)(x14);
cmp_r = (uint32_t)(1u);
x14 = (uint32_t)(((uint32_t)(x14) + (uint32_t)(1u)));
if ((!(((uint32_t)((uint32_t)(cmp_l) + (uint32_t)(cmp_r)) < (uint32_t)(cmp_l))))) goto block_11;
goto block_12;
block_12:
x2 = x2 + x10;
x1 = x1 + x11;
x14 = (uint64_t)((uint128_t)x9 * x12 >> 64);
x15 = x9 - x14;
x14 = ((uint64_t)(x14) + ((uint64_t)(x15) >> 1ull));
x14 = (uint64_t)(x14) >> 15ull;
x9 = x9 - x14 * x13;
x14 = (uint64_t)((uint128_t)x8 * x12 >> 64);
x15 = x8 - x14;
x14 = ((uint64_t)(x14) + ((uint64_t)(x15) >> 1ull));
x14 = (uint64_t)(x14) >> 15ull;
x8 = x8 - x14 * x13;
x14 = (uint64_t)(x2) >> 4ull;
cmp_l = x14;
cmp_r = 346ull;
if ((uint64_t)(cmp_l) > (uint64_t)(cmp_r)) goto block_10;
goto block_13;
block_13:
if ((uint64_t)(x2) == (uint64_t)(0ull)) goto block_19;
goto block_14;
block_14:
cmp_l = x2;
cmp_r = 16ull;
if ((uint64_t)(cmp_l) < (uint64_t)(cmp_r)) goto block_17;
goto block_15;
block_15:
x2 = x2 - 16;
x10 = *(uint8_t *)(x1);
x9 = x9 + x10;
x8 = x9 + x8;
x10 = *(uint8_t *)(x1 + 1);
x9 = x9 + x10;
x8 = x8 + x9;
x10 = *(uint8_t *)(x1 + 2);
x9 = x9 + x10;
x8 = x8 + x9;
x10 = *(uint8_t *)(x1 + 3);
x9 = x9 + x10;
x8 = x8 + x9;
x10 = *(uint8_t *)(x1 + 4);
x9 = x9 + x10;
x8 = x8 + x9;
x10 = *(uint8_t *)(x1 + 5);
x9 = x9 + x10;
x8 = x8 + x9;
x10 = *(uint8_t *)(x1 + 6);
x9 = x9 + x10;
x8 = x8 + x9;
x10 = *(uint8_t *)(x1 + 7);
x9 = x9 + x10;
x8 = x8 + x9;
x10 = *(uint8_t *)(x1 + 8);
x9 = x9 + x10;
x8 = x8 + x9;
x10 = *(uint8_t *)(x1 + 9);
x9 = x9 + x10;
x8 = x8 + x9;
x10 = *(uint8_t *)(x1 + 10);
x9 = x9 + x10;
x8 = x8 + x9;
x10 = *(uint8_t *)(x1 + 11);
x9 = x9 + x10;
x8 = x8 + x9;
x10 = *(uint8_t *)(x1 + 12);
x9 = x9 + x10;
x8 = x8 + x9;
x10 = *(uint8_t *)(x1 + 13);
x9 = x9 + x10;
x8 = x8 + x9;
x10 = *(uint8_t *)(x1 + 14);
x9 = x9 + x10;
x8 = x8 + x9;
x10 = *(uint8_t *)(x1 + 15);
x9 = x9 + x10;
x8 = x8 + x9;
x1 = x1 + 16;
cmp_l = x2;
cmp_r = 15ull;
if ((uint64_t)(cmp_l) > (uint64_t)(cmp_r)) goto block_15;
goto block_16;
block_16:
if ((uint64_t)(x2) == (uint64_t)(0ull)) goto block_18;
goto block_17;
block_17:
x10 = *(uint8_t *)(x1);
x1 = x1 + 1;
x9 = x9 + x10;
x8 = x9 + x8;
cmp_l = x2;
cmp_r = 1ull;
x2 = x2 - 1;
if ((uint64_t)(cmp_l) != (uint64_t)(cmp_r)) goto block_17;
goto block_18;
block_18:
x10 = 50637ull;
x10 = 221234637ull;
x10 = 966588876237ull;
x10 = 4223091239536077ull;
x11 = (uint64_t)((uint128_t)x9 * x10 >> 64);
x12 = x9 - x11;
x11 = ((uint64_t)(x11) + ((uint64_t)(x12) >> 1ull));
x11 = (uint64_t)(x11) >> 15ull;
x12 = (uint32_t)(65521u);
x9 = x9 - x11 * x12;
x10 = (uint64_t)((uint128_t)x8 * x10 >> 64);
x11 = x8 - x10;
x10 = ((uint64_t)(x10) + ((uint64_t)(x11) >> 1ull));
x10 = (uint64_t)(x10) >> 15ull;
x8 = x8 - x10 * x12;
goto block_19;
block_19:
x0 = ((uint64_t)(x9) | ((uint64_t)(x8) << 16ull));
return x0;
```

