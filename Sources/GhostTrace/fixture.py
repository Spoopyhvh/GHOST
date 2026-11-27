"""Run a fixed LLDB workflow against a locally built, self-authored fixture."""

import argparse
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "fixtures/debug_lab.c"
SOURCE_SHA256 = "7d3158dfba4d55cfd972d8e8b091ade3fecc5143d76a13b41a2c7405dbe45b81"


def verify_fixture():
    with tempfile.TemporaryDirectory(prefix="ghost-debug-") as directory:
        environment = {"PATH": "/usr/bin:/bin", "LC_ALL": "C", "TMPDIR": str(Path(directory).resolve())}
        with SOURCE.open("rb") as original:
            captured = original.read(4097)
        if len(captured) > 4096 or sha256(captured).hexdigest() != SOURCE_SHA256:
            raise ValueError("Owned debugger fixture no longer matches the approved source")
        source = Path(directory) / "debug_lab.c"
        source.write_bytes(captured)
        binary = Path(directory) / "trace-fixture"
        subprocess.run(
            ["/usr/bin/clang", "-g", "-O0", "-fno-omit-frame-pointer",
             str(source), "-o", str(binary)],
            cwd=directory, env=environment, capture_output=True, check=True, timeout=20,
        )
        actions = [
            ("breakpoint", "breakpoint set --name ghost_debug_mix"),
            ("launch", "run"),
            ("threads", "thread list"),
            ("stack", "thread backtrace"),
            ("source-and-registers", "frame variable input"),
            ("registers", "register read pc sp"),
            ("instruction-step", "thread step-inst"),
            ("source-step", "thread step-over"),
            ("memory", "memory read --format unsigned --size 4 --count 1 &ghost_debug_counter"),
            ("watchpoint", "watchpoint set variable ghost_debug_counter"),
            ("watchpoint-stop", "continue"),
            ("exit", "continue"),
        ]
        arguments = [
            "/usr/bin/xcrun", "lldb", "--no-lldbinit", "--batch",
            "--one-line", "settings set target.disable-aslr false",
        ]
        for _, command in actions:
            arguments.extend(["--one-line", command])
        transcript = subprocess.run(
            arguments + ["--", str(binary)], cwd=directory, env=environment,
            capture_output=True, timeout=45, encoding="utf-8",
        )
        output = transcript.stdout + transcript.stderr
        checks = {
            "breakpoint": "stop reason = breakpoint" in output,
            "watchpoint": "stop reason = watchpoint" in output and "new value: 22" in output,
            "exit": "exited with status = 0" in output,
            "input": "input = 5" in output,
            "stack": "frame #1:" in output and "main" in output,
            "registers": "pc =" in output and "sp =" in output,
            "source": "debug_lab.c:" in output,
            "memory": any(line.startswith("0x") and ": 0" in line for line in output.splitlines()),
        }
        return {
            "scope": "locally compiled Ghost-owned fixture",
            "sourceSHA256": SOURCE_SHA256,
            "backend": "Apple LLDB", "exitCode": transcript.returncode,
            "checks": checks,
            "timeline": [
                {"event": label, "command": command}
                for label, command in actions if "(lldb) " + command + "\n" in output
            ],
            "status": "verified" if transcript.returncode == 0 and all(checks.values()) else "blocked-or-failed",
            "transcript": output,
        }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--launch-fixture", action="store_true",
                        help="Explicitly authorize launching the repository's fixed fixture.")
    if not parser.parse_args().launch_fixture:
        parser.error("--launch-fixture is required")
    try:
        report = verify_fixture()
    except (OSError, ValueError, subprocess.SubprocessError) as exception:
        detail = getattr(exception, "stderr", "") or ""
        if isinstance(detail, bytes):
            detail = detail.decode("utf-8", errors="replace")
        report = {"status": "blocked-or-failed", "backend": "Apple LLDB",
                  "diagnostic": str(exception), "stderr": detail[-4096:]}
    print(json.dumps(report, indent=2))
    return 0 if report["status"] == "verified" else 1


if __name__ == "__main__":
    raise SystemExit(main())
