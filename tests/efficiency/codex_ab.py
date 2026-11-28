#!/usr/bin/env python3
"""Bounded model-driven A/B sessions with the installed Codex CLI.

A: legacy catalog (Full profile with the compound tools hidden through Codex
   disabled_tools), skill disabled.
B: Compact profile with the ghost-analysis skill.
Same model, same reasoning effort, identical prompts, fresh synthetic fixture.
Usage: codex_ab.py FIXTURE_JSON OUT_JSON [--effort low] [--only 1,2]
"""
import argparse, json, subprocess, sys, time
from pathlib import Path

HERE = Path(__file__).resolve().parent


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("fixture")
    ap.add_argument("out")
    ap.add_argument("--effort", default="low")
    ap.add_argument("--only")
    a = ap.parse_args()
    fx = json.loads(Path(a.fixture).read_text())
    P, L, V2 = fx["ids"]["native"], fx["ids"]["lua"], fx["ids"]["nativeV2"]
    tail = " Use only the ghost MCP server tools (no shell). Be concise and cite addresses or lines."
    tasks = {
        1: f"Explain what the native function classify (address {fx['fns']['classify']}) in GHOST project {P} does.",
        2: f"Explain what the Lua function clamp in GHOST project {L} does and who calls it.",
        3: f"Explain how the functions classify, helper and dispatch in GHOST project {P} relate and what each does.",
        4: f"Compare GHOST projects {P} (before) and {V2} (after): which functions changed and how?",
        8: f"Resume the shared GHOST investigation for project {P}: what is established, what is still open, and what remains to do?",
    }
    only = {int(x) for x in a.only.split(",")} if a.only else set(tasks)
    rows = []
    for tid, prompt in tasks.items():
        if tid not in only:
            continue
        for cond in ("A", "B"):
            out = Path(a.out).with_name(f"codex-{cond}{tid}.json")
            args = [sys.executable, str(HERE / "codex_session.py"), "--store", fx["store"], "--out", str(out),
                    "--effort", a.effort, "--prompt", prompt + tail]
            args += ["--profile", "full", "--legacy-only", "--no-skill"] if cond == "A" else ["--profile", "compact"]
            t = time.monotonic()
            subprocess.run(args, check=False)
            r = json.loads(out.read_text())
            rows.append({"task": tid, "condition": cond, "exit": r["exit"], "wallSeconds": r["wallSeconds"], "usage": r["usage"],
                         "mcpCalls": len(r["mcpCalls"]), "tools": [c["tool"] for c in r["mcpCalls"]],
                         "otherItems": [c.get("other") for c in r["otherItems"]],
                         "toolOutputBytes": r["modelVisibleToolOutputBytes"], "skillListed": r["skillListed"],
                         "skillRead": r["skillRead"], "final": r["final"]})
            Path(a.out).write_text(json.dumps(rows, indent=1))
            print(tid, cond, r["usage"], len(r["mcpCalls"]), round(time.monotonic() - t, 1), flush=True)


if __name__ == "__main__":
    main()
