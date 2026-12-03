"""Run a prompt through the Antigravity CLI (Gemini) without any file writes or shell.

Usage: python scripts/agy-readonly.py <model> <prompt-file> <out-file> [--read <dir>]...
e.g.   python scripts/agy-readonly.py gemini-4-hydrogen-high /tmp/review.md /tmp/review.out

agy runs under bubblewrap with the filesystem read-only (see agy_sandbox.py for
why agy's own allow-list is not enough). Reads are pre-approved in the repo and
any --read folder. Callers apply any changes themselves.
"""
import argparse
from pathlib import Path

from agy_sandbox import run_sandboxed

p = argparse.ArgumentParser()
p.add_argument("model")
p.add_argument("prompt_file")
p.add_argument("out")
p.add_argument("--read", action="append", default=[])
a = p.parse_args()
run_sandboxed(Path(a.prompt_file).read_text(), a.model, a.out, read_dirs=a.read)
