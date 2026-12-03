"""Run a prompt through the Antigravity CLI (Gemini) with OS-enforced file limits.

Shared by agy-readonly.py and agy-write.py. Tested 2026-12-03 (agy CLI on Fedora):

- agy's own allow-list does NOT confine the agent. Bare tool names ("read_file")
  are rejected as invalid grants, and print mode runs in `auto` mode, where an
  LLM monitor approved writes anywhere and shell commands. `--sandbox` only
  restricts the terminal, not file writes.
- Deny rules do work and beat auto mode (`write_file(/)`, `command(*)`,
  `mcp(*)`; edits are checked as write_file). But deny always wins over allow,
  so "write only under X" cannot be expressed in agy settings.

So agy runs under bubblewrap: the whole filesystem is mounted read-only except
agy's state (~/.gemini, ~/.cache/antigravity, ~/.cache/agy-bridge), a private
/tmp, and the one --write folder, if any. On top of that, agy settings deny the
shell, MCP tools and writes into its own state folder.

There is no directory listing inside the sandbox: prompts must name every file
Gemini should read by its absolute path.
"""
import json
import os
import shlex
import shutil
import stat
import tempfile
from pathlib import Path

from agy_headless_bridge.bridge import run

REPO = Path(__file__).resolve().parent.parent
HOME = Path.home()
STATE_DIRS = [(HOME / d).resolve() for d in (".gemini", ".cache/antigravity", ".cache/agy-bridge")]


def run_sandboxed(prompt: str, model: str, out: str, write_dir: str | None = None, read_dirs=()) -> str:
    agy = shutil.which("agy")
    bwrap = shutil.which("bwrap")
    if not agy or not bwrap:
        raise SystemExit("needs `agy` and `bwrap` on PATH")

    write = Path(write_dir).resolve() if write_dir else None
    if write:
        write.mkdir(parents=True, exist_ok=True)
        system = [Path("/tmp"), HOME, *STATE_DIRS]
        if write == REPO or REPO.is_relative_to(write) or any(d.is_relative_to(write) for d in system):
            raise SystemExit(f"--write must be a dedicated folder, not {write}")
    reads = [REPO] + [Path(d).resolve() for d in read_dirs]

    deny = ["command(*)", "mcp(*)"] + [f"write_file({d})" for d in STATE_DIRS]
    if not write:
        deny.append("write_file(/)")
    settings = {"permissions": {
        "allow": [f"read_file({d})" for d in reads] + ([f"write_file({write})"] if write else []),
        "deny": deny,
    }}

    binds = ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp"]
    for d in STATE_DIRS:
        d.mkdir(parents=True, exist_ok=True)
        binds += ["--bind", str(d), str(d)]
    if write:
        binds += ["--bind", str(write), str(write)]

    # The bridge spawns $AGY_PATH inside a pty; point it at a bwrap launcher.
    with tempfile.TemporaryDirectory() as tmp:
        launcher = Path(tmp) / "agy-sandboxed"
        args = " ".join(shlex.quote(a) for a in [bwrap, *binds, "--die-with-parent", "--", agy])
        launcher.write_text(f'#!/bin/sh\nexec {args} "$@"\n')
        launcher.chmod(launcher.stat().st_mode | stat.S_IXUSR)
        os.environ["AGY_PATH"] = str(launcher)
        try:
            text = run(
                prompt, timeout=3500, idle_timeout=1200, model=model,
                add_dirs=[str(d) for d in ([write] if write else []) + reads],
                extra_args=["--settings", json.dumps(settings)],
            )
        except Exception as e:  # keep partial output for debugging
            text = f"[agy] ERROR {type(e).__name__}: {e}\n{getattr(e, 'output', '') or getattr(e, 'partial', '')}"
    Path(out).write_text(text)
    return text
