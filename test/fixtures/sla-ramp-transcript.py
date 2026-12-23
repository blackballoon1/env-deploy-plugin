"""Generate a no-network transcript from the actual worker, for JS adapter integration tests."""
import json
import runpy
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch

worker = runpy.run_path(str(Path(__file__).resolve().parents[2] / 'packages/testing/dsh/fixed-prefix-worker.py'))
globals_ = worker['run'].__globals__
spec = dict(runId=sys.argv[1], modelConfig='fixture_chat', maxModelLen=4096, configSha256='a'*64)
params = dict(mode='fixed_prefix', inputTokens=64, outputTokens=8, multiPrefixes=2, numPrompts=4, concurrency=4, ramp=True, slaTtftMs=10, slaTpotMs=10)
formal = 0

def stream(_spec, ids, out):
    global formal
    if out != 1:
        formal += 1
    # First level (3 groups × 4 requests) passes. The next exceeds TTFT only.
    ttft = 20_000_000 if formal > 12 else 1_000_000
    return dict(promptTokens=len(ids), completionTokens=out, cachedTokens=None, startNs=0, firstNs=ttft, lastNs=ttft+(out-1)*1_000_000, doneNs=ttft+out*1_000_000)

with tempfile.TemporaryDirectory() as tmp, patch.dict(globals_, request=stream, counters=lambda _:None), patch.object(globals_['time'], 'monotonic_ns', side_effect=range(1_000_000_000,100_000_000_000,10_000_000)):
    # Exercise run() as in a real request, isolating preflight and the artifact root.
    root = Path(tmp)
    actual_path = Path
    def path(*parts):
        return root / parts[1] if len(parts)==2 and str(parts[0])=='/tmp' else actual_path(*parts)
    vocab = {str(i): i for i in range(128)}
    (root / 'tokenizer.json').write_text(json.dumps(dict(model=dict(type='BPE', vocab=vocab))))
    with patch.dict(sys.modules, tokenizers=None), patch.dict(globals_, Path=path, model_spec=lambda *_:dict(spec), context_limit=lambda *_:4096):
        spec['tokenizer']=root
        result=worker['run'](dict(runId=spec['runId'], modelConfig=spec['modelConfig'], performance=params, cwd=str(root)))
    print(json.dumps({'result':result}))
