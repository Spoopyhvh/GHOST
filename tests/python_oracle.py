"""Compile trusted source to bytecode and report disassembly without executing it."""
import dis
import json
import os
import py_compile
import sys
import types

source, output, mode, optimize = sys.argv[1:]
display = os.path.basename(source)
invalidation = {
    "timestamp": py_compile.PycInvalidationMode.TIMESTAMP,
    "checked-hash": py_compile.PycInvalidationMode.CHECKED_HASH,
    "unchecked-hash": py_compile.PycInvalidationMode.UNCHECKED_HASH,
}[mode]
py_compile.compile(source, output, dfile=display, doraise=True,
                   optimize=int(optimize), invalidation_mode=invalidation)

with open(source, "rb") as stream:
    root = compile(stream.read(), display, "exec", optimize=int(optimize))

modern = sys.version_info >= (3, 11)

def describe(code, rows):
    if modern:
        locations = list(code.co_positions())
        instructions = dis.get_instructions(code, show_caches=True)
    else:
        changes = dict(dis.findlinestarts(code))
        locations = []
        line = code.co_firstlineno
        for offset in range(0, len(code.co_code), 2):
            line = changes.get(offset, line)
            locations.append((line, None, None, None))
        instructions = dis.get_instructions(code)

    records = []
    for instruction in instructions:
        locations_at_instruction = locations[instruction.offset // 2]
        target = instruction.argval if instruction.opcode in dis.hasjrel + dis.hasjabs else None
        records.append({
            "mnemonic": instruction.opname,
            "offset": instruction.offset,
            # GhostPython preserves cache bytes as data and assigns no argument.
            "argument": None if instruction.opname == "CACHE" else instruction.arg,
            "target": target,
            "line": locations_at_instruction[0],
            "endLine": locations_at_instruction[1],
            "startColumn": locations_at_instruction[2],
            "endColumn": locations_at_instruction[3],
        })

    regions = getattr(dis.Bytecode(code), "exception_entries", [])
    rows.append({
        "name": code.co_name,
        "qualifiedName": getattr(code, "co_qualname", None),
        "locals": list(code.co_varnames),
        "free": list(code.co_freevars),
        "cells": list(code.co_cellvars),
        "constants": len(code.co_consts),
        "firstLine": code.co_firstlineno,
        "exceptions": [
            {
                "start": region.start,
                "end": region.end,
                "handler": region.target,
                "stackDepth": region.depth,
                "preservesLastInstruction": region.lasti,
            }
            for region in regions
        ],
        "instructions": records,
    })
    for item in code.co_consts:
        if isinstance(item, types.CodeType):
            describe(item, rows)

rows = []
describe(root, rows)
print(json.dumps({"version": list(sys.version_info[:3]), "functions": rows}, sort_keys=True))
