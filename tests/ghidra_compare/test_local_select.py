"""A local comparison does not supply the final flags of a helper."""
from test_arm_outputs import check, helper

g = helper([("cmp", "x0, #3", ["x0"], ["nzcv"]),
            ("csel", "x9, x0, xzr, lo", ["x0", "nzcv"], ["x9"]),
            ("cmp", "x0, #2", ["x0"], ["nzcv"]), ("ret", "", [], [])],
           [("copy", "cmp_l = x0;"), ("select", "x9 = cmp_l < cmp_r ? x0 : 0;"),
            ("integer-flags.u64", "flags = x0 == 2 ? 6 : 0;"), ("return.u64", "return x0;")],
           [], ["x9", "flags"])
g.functions[0]["semantic"]["bestEffort"]["extraState"]["producers"]["x9"] = "0x4"
lines = g.lines(0)
lines.insert(0, dict(ir="variable", text="uint64_t cmp_l, cmp_r, x9;"))
lines.insert(-3, dict(ir="copy", address="0x0", text="cmp_r = 3;"))
g.lines = lambda _: lines
bridge = """
 stp x29, x30, [sp, #-16]!
 mov x0, #2
 bl _recovered_entry
 cset w0, ne
 cmp x9, #2
 cinc w0, w0, ne
 ldp x29, x30, [sp], #16
 ret
"""
source = g.sources(0)[0]
assert "_recovered_leaf" in source
check(source, bridge, 0)
check(source.replace(" < ", " > "), bridge, 1)
check(source.replace("? 6 :", "? 0 :"), bridge, 1)
lines[-3]["text"] = "x9 = x0;"
assert "#error" in g.sources(0)[0]
print("PASS registers and final flags checked independently after local CSEL")
