// Only wrap bundled code. The evaluator's login home is resolved on that machine.
// Python 3.9 lacks sys.orig_argv, so pass the source explicitly on re-exec.
export function evalscopeLauncher(source) {
  return `import os, sys
from pathlib import Path
worker_source = ${JSON.stringify(source)}
candidate = Path.home() / '.dsh/evalscope/venv/bin/python'
if candidate.is_file():
    os.execv(str(candidate), [str(candidate), '-I', '-c', worker_source, sys.argv[1]])
exec(worker_source)
`
}
