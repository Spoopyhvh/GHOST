"""Totals-only replay of libfort and iniparser. See ROUND4_PREFLIGHT.md and FRESH_NATIVE.md.

    python3 tests/ghidra_compare/round4_score.py --score CLI_SHA256 [--archives DIR] [--jobs N]

The counting rules, builds and adapter are those of fresh_native.py. Only the
pinned libraries differ. No per-function result is printed or kept.
"""
import compare
import fresh_native
import round4_preflight

if __name__ == "__main__":
    download = compare.fetch

    def fetch(work):
        # prepare() downloads the sources and writes iniparser's version.h.
        compare.fetch = download
        round4_preflight.prepare(work)

    compare.fetch = fetch
    fresh_native.FRESH = round4_preflight.SOURCES
    fresh_native.main()
