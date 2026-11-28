#!/usr/bin/env python3
"""Run one bounded, real Codex session against a disposable GHOST store.

Records only what Codex itself reports: per-turn token usage from
`codex exec --json` (input, cached input, output, reasoning output) and the
MCP tool calls it made. It then reads the session rollout written by Codex to
measure the exact tool-output text that was placed in the model context.

Usage:
  codex_session.py --store DIR --profile compact|full --prompt TEXT --out FILE
                   [--effort low] [--model M] [--skill-dir DIR]
"""
import argparse, glob, json, os, subprocess, sys, time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--store", required=True)
    ap.add_argument("--profile", choices=["compact", "standard", "full"], required=True)
    ap.add_argument("--prompt", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--effort", default="low")
    ap.add_argument("--model")
    ap.add_argument("--mcp", default=str(ROOT / "dist" / "GhostMCP"))
    ap.add_argument("--timeout", type=int, default=900)
    ap.add_argument("--legacy-only", action="store_true",
                    help="hide the eight compound tools with disabled_tools (9.1-equivalent catalog)")
    ap.add_argument("--no-skill", action="store_true", help="disable the ghost-analysis skill for this session")
    a = ap.parse_args()
    cfg = [
        "-c", f'model_reasoning_effort="{a.effort}"',
        "-c", f'mcp_servers.ghost.command="{a.mcp}"',
        "-c", f'mcp_servers.ghost.args=["--profile","{a.profile}"]',
        "-c", f'mcp_servers.ghost.env={{GHOST_STORE="{a.store}"}}',
        "-c", "mcp_servers.ghost.startup_timeout_sec=20",
    ]
    if a.legacy_only:
        names = ",".join(f'"ghost_{n}"' for n in ["overview", "analyze", "search", "trace", "compare", "evidence", "resume", "batch"])
        cfg += ["-c", f"mcp_servers.ghost.disabled_tools=[{names}]"]
    if a.no_skill:
        cfg += ["-c", 'skills.config=[{name="ghost-analysis",enabled=false}]']
    if a.model:
        cfg += ["-m", a.model]
    cwd = Path(a.out).resolve().parent
    cmd = ["codex", "exec", "--json", "--skip-git-repo-check", "-s", "read-only", "-C", str(cwd), *cfg, a.prompt]
    t0 = time.monotonic()
    p = subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=a.timeout)
    wall = time.monotonic() - t0
    events = [json.loads(l) for l in p.stdout.splitlines() if l.strip().startswith("{")]
    usage = {"input_tokens": 0, "cached_input_tokens": 0, "output_tokens": 0, "reasoning_output_tokens": 0}
    turns = 0
    calls = []
    thread = None
    final = None
    for e in events:
        if e.get("type") == "thread.started":
            thread = e.get("thread_id")
        if e.get("type") == "turn.completed":
            turns += 1
            for k in usage:
                usage[k] += int((e.get("usage") or {}).get(k) or 0)
        it = e.get("item") or {}
        if e.get("type") == "item.completed":
            if it.get("type") == "mcp_tool_call":
                calls.append({"server": it.get("server"), "tool": it.get("tool"), "status": it.get("status"),
                              "arguments": it.get("arguments")})
            elif it.get("type") == "agent_message":
                final = it.get("text")
            elif it.get("type") not in ("reasoning",):
                calls.append({"other": it.get("type"), "message": str(it.get("message") or it.get("text") or "")[:300]})
    # The rollout records what the model received for each tool call.
    rollout = None
    outputs = []
    skill_listed = skill_read = False
    if thread:
        hits = glob.glob(os.path.expanduser(f"~/.codex/sessions/**/*{thread}*.jsonl"), recursive=True)
        if hits:
            rollout = hits[0]
            for line in open(rollout):
                if "ghost-analysis" in line and '"role":"developer"' in line.replace(" ", ""):
                    skill_listed = True
                if "ghost-analysis/SKILL.md" in line and ("custom_tool_call" in line or "function_call" in line):
                    skill_read = True
                try:
                    r = json.loads(line)
                except ValueError:
                    continue
                pl = r.get("payload") or {}
                if pl.get("type") in ("function_call_output", "custom_tool_call_output", "mcp_tool_call_output"):
                    out = pl.get("output")
                    text = out if isinstance(out, str) else json.dumps(out, separators=(",", ":"))
                    outputs.append({"bytes": len(text.encode()), "head": text[:240]})
    result = {
        "profile": a.profile, "effort": a.effort, "exit": p.returncode, "wallSeconds": round(wall, 2),
        "turns": turns, "usage": usage, "mcpCalls": [c for c in calls if c.get("server") == "ghost"],
        "otherItems": [c for c in calls if c.get("server") != "ghost"], "modelVisibleToolOutputs": outputs,
        "modelVisibleToolOutputBytes": sum(o["bytes"] for o in outputs), "rollout": rollout, "final": final,
        "skillListed": skill_listed, "skillRead": skill_read, "legacyOnly": a.legacy_only, "skillDisabled": a.no_skill,
        "stderrTail": p.stderr[-800:],
    }
    Path(a.out).write_text(json.dumps(result, indent=1))
    print(json.dumps({k: result[k] for k in ("profile", "exit", "wallSeconds", "turns", "usage",
                                             "modelVisibleToolOutputBytes", "skillListed", "skillRead")}))
    print("calls:", [c.get("tool") for c in result["mcpCalls"]])


if __name__ == "__main__":
    main()
