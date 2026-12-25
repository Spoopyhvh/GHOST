"""Measure one omitted live-out once and stop at overwrites and intervening calls."""
from audit_modeled import audit, first_reads


def test_audit():
    def ins(pc, flow, op, args="", reads=(), writes=(), **other):
        return dict(address=hex(pc), size=4, flow=flow, mnemonic=op, operands=args,
                    reads=reads, writes=writes, **other)

    returned = dict(address="0x4", text="return x0;")
    helper = dict(address="0x0", end="0x8", semantic=dict(status="modeled", lines=[returned]))
    caller = dict(address="0x8", end="0x1c", semantic=dict(status="partial"))
    instructions = [
        ins(0, "next", "mov", "w8, #1", writes=["w8"]), ins(4, "return", "ret"),
        ins(8, "call", "bl", target="0x0"), ins(12, "conditional", "cbz", target="0x14"),
        ins(16, "next", "lsr", "x8, x2, #1", reads=["x8", "x2"], writes=["x8"]),
        ins(20, "next", "mov", "x0, x8", reads=["x8"], writes=["x0"]), ins(24, "return", "ret")]
    report = dict(functions=[helper, caller], instructions=instructions)
    assert audit(report, True)["candidates"] == {
        "0x0": {"x8": dict(write="0x0", call="0x8", read="0x14", via_branch=True)}}
    helper["integerLeafLines"] = [dict(address="0x0", text="x8 = 1;"), returned]
    assert not audit(report, True)["candidates"]
    del helper["integerLeafLines"]
    instructions[3]["target"] = "0x10"
    assert not audit(report, True)["candidates"]
    instructions[4] = ins(16, "call", "blr", "x4")
    assert not audit(report, True)["candidates"]
    code = {0: ins(0, "next", "xor", "edx, edx", ["edx"], ["edx"]),
            4: ins(4, "next", "mov", "rax, rdx", ["rdx"], ["rax"])}
    assert not first_reads(code, 0, {"rdx"}, (0, 8), False)


if __name__ == "__main__":
    test_audit()
    print("PASS modeled output audit detects omitted writes and respects aliases and kills")
