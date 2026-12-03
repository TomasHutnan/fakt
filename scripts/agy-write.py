"""Run a prompt through the Antigravity CLI (Gemini) that may write in one folder only.

Usage: python scripts/agy-write.py <model> <prompt-file> <out-file> --write <dir> [--read <dir>]...
e.g.   python scripts/agy-write.py gemini-4-hydrogen-high task.md task.out --write docs/.agy-work/t1

agy runs under bubblewrap: everything is read-only except --write (and agy's own
state). No shell, no MCP. Check `git status` after each run anyway.
"""
import argparse
from pathlib import Path

from agy_sandbox import run_sandboxed

p = argparse.ArgumentParser()
p.add_argument("model")
p.add_argument("prompt_file")
p.add_argument("out")
p.add_argument("--write", required=True)
p.add_argument("--read", action="append", default=[])
a = p.parse_args()
run_sandboxed(Path(a.prompt_file).read_text(), a.model, a.out, write_dir=a.write, read_dirs=a.read)
