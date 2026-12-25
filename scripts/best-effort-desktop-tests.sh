#!/bin/bash
# Runs the app's best-effort code: the real Studio, loader and engine.
set -eu
cd "$(dirname "$0")/.."
work=$(mktemp -d "${TMPDIR:-/tmp}/ghost-best-effort-desktop.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
cp dist/GhostCLI dist/libcapstone.5.dylib "$work/"
python3 - "$work" <<'PY'
import pathlib, sys
folder = pathlib.Path(sys.argv[1])
branches = "".join(f" cbz x{n % 8},1f\n add x0,x0,#{n % 9}\n1: eor x0,x0,#1\n" for n in range(140))
folder.joinpath("a.s").write_text(
    ".text\n.p2align 2\n.globl _plus,_empty,_large\n_plus: add x0,x0,#1\n ret\n"
    ".globl _edge\n_edge:\n.rept 1023\n rbit x0,x0\n.endr\n ret\n"
    "_empty: .space 32\n_large:\n" + branches + " ret\n")
folder.joinpath("a.c").write_text(
    "extern int outside(int); int shared;\n"
    "struct record { unsigned id; unsigned long count; unsigned short tag; };\n"
    "unsigned long update(unsigned long input, struct record *p) { p->id = input; return p->count + p->tag; }\n"
    "int calls(int x) { int y = outside(x) + 3; return y * x; }\n" +
    "".join(f"int many{n}(int *p, int x) {{ p[{n}] = outside(x + {n}); return p[1] + {n}; }}\n" for n in range(80)) +
    "int outside(int x) { __asm__ volatile(\"\"); shared += x; return shared; }\n")
PY
clang -arch arm64 -O1 -fno-inline -dynamiclib "$work/a.c" "$work/a.s" -o "$work/fixture.dylib"
# A saved project as an engine without boundary revisions left it.
cp dist/ghost-project "$work/"
export GHOST_STORE="$work/store"
old=$("$work/ghost-project" approve "$work/fixture.dylib")
python3 - "$work/store/projects.sqlite3" <<'PY'
import json, sqlite3, sys
db = sqlite3.connect(sys.argv[1])
for key, text in db.execute("SELECT id, report FROM projects").fetchall():
    report = json.loads(text)
    assert report.pop("boundaryRevision") and '"bestEffort"' not in text
    db.execute("UPDATE projects SET report=? WHERE id=?", (json.dumps(report), key))
db.commit()
PY
sources=$(ls Sources/GhostUI/*.swift | grep -v GhostApp.swift)
swiftc -Onone -parse-as-library -target arm64-apple-macos14.0 $sources tests/best_effort_app.swift -o "$work/check"
"$work/check" "$work" "$old"
