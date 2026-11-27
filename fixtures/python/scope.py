"""Compiler-only test input for GhostPython."""
# No test imports or executes this module.

BIG = 0x123456789ABCDEF0123456789ABCDE
UNICODE = "λ\u2603\ud800"
RAW = b"\x00\x80\xff"
SAMPLE = 1.75 + 2j
FROZEN_MATCH = ("a", "b", "c")


def affine(value, /, scale=3, *, offset=5):
    tmp = value * scale
    return tmp + offset


def closure(initial):
    captured = initial

    def inner(a, *xs, **options):
        if xs:
            return a + captured + len(xs)
        return options.get("value", captured)

    return inner


def resilient(values):
    total = 0
    for value in values:
        try:
            total += 10 // value
        except ZeroDivisionError:
            continue
    return total


def sampled(values):
    yield from (value * 2 for value in values if value)


def do_not_run():
    raise RuntimeError("Static analysis must never execute this fixture")


do_not_run()
