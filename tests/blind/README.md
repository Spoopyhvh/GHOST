The `coverage` object counts compiled variants and distinct (project, source function) pairs. It records whether any or every tested variant validated. The scorer also supports a caller-owned 64-bit state output. Run `python3 tests/blind/check_recovery.py` to exercise equal-return buffer and state mismatches on both architectures.

Run from the repository root on macOS with Clang and support for running ARM64 and x86-64 executables. Put the pinned xxHash 0.8.2 and utf8proc 2.9.0 source archives in one directory as xxhash.tgz and utf8proc.tgz. The runner checks their SHA-256 hashes.

    python3 tests/blind/benchmark.py --archives "$archives" --out report.json

Each panel function is scored for an object file, a named linked executable, and a stripped copy of that executable. The scorer uses the named copy's addresses to identify entries after stripping. The decoder sees only its input binary. Stripping retains platform function-start metadata. The inventory counts entries and records whether the instruction budget was reached. Behavioral validation covers the function panel and fixed input set.

Each partial row records its first blocker in address order, or the function entry for a function-wide limitation. The summary counts blocker categories and reasons per mode. A mismatch prints the first failing input, both return values, and the earliest changed output byte, and creates a case file in a directory named after the report.

    python3 tests/blind/benchmark.py --archives "$archives" --replay report-regressions/CASE.json --out replay.json

Replay runs the saved architecture, optimization level, symbol mode, function and input case against the selected CLI. It exits successfully when the case validates. Use a different report filename to preserve the original evidence.

Pass `--compare previous-report.json` to record changes in validation status and the first blocker for each matching function and build configuration. A changed blocker identifies a different diagnostic. Successful behavioral comparisons are counted separately.


The two XXH32 canonical conversions and the utf8proc validity predicate became development targets after the original holdout. Their subsequent results measure regression coverage. The pinned upstream functions serve as behavioral oracles.

    python3 tests/blind/integer_leaves.py --archives "$archives"

This check runs both optimized configurations on ARM64 and x86-64. Each conversion is compared independently with upstream across aligned and unaligned addresses. The encoder also checks every guard byte. The predicate oracle covers the entire Unicode code-point range and seven out-of-range values. On x86-64 the predicate reconstruction describes the low return byte.

The ARM64 utf8proc encoder is also a development target. Its differential check compares the full return count, output bytes and surrounding guards with the pinned upstream function across every Unicode code point. A separate hand-written branching writer checks register definitions at joins. It runs without the archives.

    python3 tests/blind/byte_writer.py --archives "$archives"
