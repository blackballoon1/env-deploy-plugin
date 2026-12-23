#!/usr/bin/env bash
# DSH adaptation of llm-serving-perf setup_env.sh for the pinned EvalScope worker.
set -euo pipefail
umask 077
root="$HOME/.dsh/evalscope"
python3 -I -c 'import sys; sys.exit(0 if sys.version_info >= (3, 11) else "Python >= 3.11 required")'
mkdir -p "$root/tokenizers"
if ! mkdir "$root/venv"; then
  echo "Cannot create a new venv. Inspect the existing directory before continuing." >&2
  exit 1
fi
python3 -I -m venv "$root/venv"
"$root/venv/bin/python" -I -m pip install 'evalscope[perf]==1.16.0' transformers
"$root/venv/bin/python" -I -m pip check
"$root/venv/bin/python" -I -c 'from evalscope.perf.main import run_perf_benchmark; from transformers import AutoTokenizer'
