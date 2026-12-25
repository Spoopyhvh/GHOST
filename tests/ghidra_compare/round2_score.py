"""Totals-only replay of SDS and libfixmath. See ROUND2_PREFLIGHT.md and FRESH_NATIVE.md.

    python3 tests/ghidra_compare/round2_score.py --score CLI_SHA256 [--archives DIR] [--jobs N]

The counting rules, builds and adapter are those of fresh_native.py. Only the
pinned libraries differ. No per-function result is printed or kept.
"""
import fresh_native
import round2_preflight

if __name__ == "__main__":
    fresh_native.FRESH = round2_preflight.SOURCES
    fresh_native.main()
