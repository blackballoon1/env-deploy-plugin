"""One isolated EvalScope 1.16.0 perf invocation (python -I -c)."""
import base64
import csv
import hashlib
import json
import math
import os
import re
import sqlite3
import sys
from contextlib import closing
from importlib.metadata import version
from pathlib import Path
from urllib.parse import urlsplit
from uuid import UUID


DATASET = 'evalscope_prompt'
AIME = 'evalscope_aime2024'
AIME_SHA256 = '9caf1c9710b8f7c32fe4718c6d5759ad56fdc77c56ccb055ee4bffe87978f507'
PROMPT = 'Explain how a rainbow forms in three short sentences.'
MAX_TOKENS = 128


def require(condition):
    if not condition:
        raise ValueError('invalid benchmark input or evidence')


def unique(pairs):
    obj = dict(pairs)
    require(len(obj) == len(pairs))
    return obj


def questions(payload):
    path = Path(payload['cwd']) / 'aime2024.jsonl'
    require(path.resolve() == path and path.is_file() and 0 < path.stat().st_size <= 12963)
    raw = path.read_bytes()
    require(hashlib.sha256(raw).hexdigest() == AIME_SHA256)
    rows = [json.loads(line, object_pairs_hook=unique) for line in raw.splitlines()]
    require(len(rows) == 30 and {r['index'] for r in rows} == set(range(30)))
    prompts = [' '.join(r['origin_prompt'].splitlines()).strip() for r in rows]
    require(len(set(prompts)) == 30 and all(prompts))
    return prompts[:payload['performance']['numPrompts']]


def configuration(payload):
    require(set(payload) - {'dataset'} == {'runId', 'modelConfig', 'cwd', 'performance'})
    dataset = payload.get('dataset', DATASET)
    require(dataset in (DATASET, AIME))
    require(str(UUID(payload['runId'])) == payload['runId'])
    load = payload['performance']
    require(set(load) == {'concurrency', 'numPrompts'})
    parallel, number = load['concurrency'], load['numPrompts']
    require(type(parallel) is int and type(number) is int)
    require(1 <= parallel <= 64 and parallel <= number <= (30 if dataset == AIME else 256))
    cwd = Path(payload['cwd'])
    require(cwd.is_absolute() and cwd.is_dir())
    path = cwd / 'evalscope-models.json'
    require(not path.is_symlink() and path.is_file() and path.stat().st_size <= 1048576)
    models = json.loads(path.read_text(encoding='utf-8'), object_pairs_hook=unique)
    require(isinstance(models, dict) and isinstance(payload['modelConfig'], str) and payload['modelConfig'])
    config = models[payload['modelConfig']]
    require(isinstance(config, dict) and set(config) == {'model', 'url'})
    require(re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_./:+-]{0,199}', config['model']))
    url = config['url']
    # Direct, trusted endpoints only. No URL credentials, API keys, custom
    # headers or token-bearing paths: EvalScope persists its arguments.
    require(re.fullmatch(r'https?://(?:[a-zA-Z0-9.-]+|\[[a-fA-F0-9:]+\])(?::[0-9]{1,5})?/v1/chat/completions', url))
    parsed = urlsplit(url)
    require(parsed.hostname and parsed.port != 0)
    return dict(model=config['model'], url=url, api='openai',
                **({'prompt': PROMPT} if dataset == DATASET else {'dataset': 'custom'}),
                parallel=[parallel], number=[number], max_tokens=MAX_TOKENS,
                stream=True, apply_chat_template=True, temperature=0.0,
                warmup_num=0, no_test_connection=True, open_loop=False,
                connect_timeout=15, total_timeout=300, no_timestamp=True,
                name='raw', data_source='local')


def positive(value):
    require(type(value) in (int, float) and math.isfinite(value) and value > 0)
    return value


def collect(root, payload, results, prompts=None):
    dataset = payload.get('dataset', DATASET)
    require(dataset in (DATASET, AIME))
    load = payload['performance']
    c, n = load['concurrency'], load['numPrompts']
    key = f'parallel_{c}_number_{n}'
    require(isinstance(results, dict) and set(results) == {key})
    # v1.16.0 perf/utils/perf_models.py: BenchmarkSummary and PercentileResult.
    summary = results[key]['metrics'].to_dict()
    rows = results[key]['percentiles'].to_list()
    success, failed = summary['Success Requests'], summary['Failed Requests']
    require(type(success) is int and type(failed) is int and success > 0 and failed >= 0 and success + failed == n)
    for field, expected in [('Concurrency', c), ('Total Requests', n)]:
        require(type(summary[field]) is int and summary[field] == expected)

    # Verify every successful stream has usage and latency. Never unpickle the
    # response_messages column; even the raw DB stays on the evaluator.
    db = root / 'raw' / key / 'benchmark_data.db'
    with closing(sqlite3.connect(db.as_uri() + '?mode=ro', uri=True)) as conn:
        samples = conn.execute('SELECT success,is_stream,prompt_tokens,completion_tokens,'
                               'first_chunk_latency,latency FROM result LIMIT 257').fetchall()
        if dataset == AIME:
            require(prompts and len(prompts) == n)
            observed = []
            for request, in conn.execute('SELECT request FROM result LIMIT 31'):
                body = json.loads(request, object_pairs_hook=unique)
                message, = body['messages']
                require(message['role'] == 'user')
                observed.append(message['content'])
            require(sorted(observed) == sorted(prompts))
    require(len(samples) == n)
    ttfts, latencies = [], []
    for ok, stream, inputs, outputs, ttft, latency in samples:
        require(ok in (0, 1) and stream == 1)
        if ok:
            require(type(inputs) is int and inputs > 0 and type(outputs) is int and 1 <= outputs <= MAX_TOKENS)
            require(positive(ttft) <= positive(latency))
            ttfts.append(ttft * 1000)
            latencies.append(latency)
    require(len(ttfts) == success)
    rates = {'request_throughput': positive(summary['Req Throughput (req/s)']),
             'output_throughput': positive(summary['Output Throughput (tok/s)'])}
    delays = {}
    for p in (50, 95):
        row, = [item for item in rows if item['Percentiles'] == f'{p}%']
        # EvalScope db_util.calculate_percentiles: nearest rank, 4 decimals.
        index = math.ceil(success * p / 100) - 1
        ttft, latency = positive(row['TTFT (ms)']), positive(row['Latency (s)'])
        require(ttft == round(sorted(ttfts)[index], 4) and latency == round(sorted(latencies)[index], 4))
        delays[f'ttft_p{p}'] = ttft
        delays[f'e2e_p{p}'] = positive(latency * 1000)

    # The shared performanceResult protocol binds both normalized files to
    # one run stem. Keep originals under raw/ for independent verification.
    uid = payload['runId'].replace('-', '')
    folder = Path('outputs') / uid / 'performances' / ('dsh_perf_' + uid)
    (root / folder).mkdir(parents=True)
    stem = folder / dataset
    evidence = dict(load, successful=success, failed=failed)
    if dataset == AIME:
        evidence.update(splitSha256=AIME_SHA256, matchedPrompts=n)
    with (root / stem.with_suffix('.json')).open('x', encoding='utf-8') as out:
        json.dump(dict(evidence, **rates), out, allow_nan=False)
    with (root / stem.with_suffix('.csv')).open('x', encoding='utf-8', newline='') as out:
        writer = csv.writer(out)
        writer.writerow(['metric', 'milliseconds'])
        writer.writerows(delays.items())
    metrics = [dict(dataset=dataset, metric=name, value=value,
                    unit={'request_throughput': 'req/s', 'output_throughput': 'token/s'}.get(name, 'ms'),
                    source=stem.with_suffix('.json' if name in rates else '.csv').as_posix())
               for name, value in {**rates, **delays}.items()]
    return dict(metrics=metrics, performanceEvidence=evidence)


def main():
    # Keep protocol on its own descriptor, including while native code prints.
    protocol = os.fdopen(os.dup(1), 'w', encoding='ascii')
    with open(os.devnull, 'w') as sink:
        os.dup2(sink.fileno(), 1)
        os.dup2(sink.fileno(), 2)

    def emit(**message):
        print(json.dumps(message, allow_nan=False), file=protocol, flush=True)

    emit(phase='preflight')
    failure = 'performance-config'
    try:
        payload = json.loads(base64.b64decode(sys.argv[1], validate=True), object_pairs_hook=unique)
        if not Path(payload['cwd']).is_dir() or not payload['cwd']:
            return emit(result={'failure': 'missing-cwd'})
        args = configuration(payload)
        require(version('evalscope') == '1.16.0')
        root = Path('/tmp') / ('dsh-evalscope-' + payload['runId'])
        os.umask(0o077)
        root.mkdir(mode=0o700)
        prompts = None
        if payload.get('dataset') == AIME:
            prompts = questions(payload)
            source = root / 'questions.txt'
            source.write_text('\n'.join(prompts) + '\n', encoding='utf-8')
            args['dataset_path'] = str(source)
        os.chdir(root)
        for key in list(os.environ):
            if key.lower().endswith(('_proxy', '_api_key', '_token')):
                del os.environ[key]
        os.environ.update(NETRC=os.devnull, HF_HUB_OFFLINE='1', HF_DATASETS_OFFLINE='1', MODELSCOPE_OFFLINE='1')
        from evalscope.perf.main import run_perf_benchmark
        failure = 'performance-result'
        emit(phase='evaluating')
        results = run_perf_benchmark(dict(args, outputs_dir=str(root)))
        emit(phase='collecting')
        emit(result=collect(root, payload, results, prompts))
    except (Exception, SystemExit):
        emit(result={'failure': failure})


if __name__ == '__main__':
    main()
