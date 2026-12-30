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
from urllib.parse import quote, urlsplit
from uuid import UUID


DATASET = 'evalscope_prompt'
AIME = 'evalscope_aime2024'
AIME_SHA256 = '9caf1c9710b8f7c32fe4718c6d5759ad56fdc77c56ccb055ee4bffe87978f507'
PROMPT = 'Explain how a rainbow forms in three short sentences.'
MAX_TOKENS = 128
# Suite stages have separate limits from the legacy prompt benchmark.
SUITE_CONCURRENCY = 4096
SUITE_COUNT = 32768
SUITE_WARMUP = 4096
SUITE_TOTAL = 262144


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


def valid_model(model):
    return isinstance(model, str) and len(model) <= 120 and bool(re.fullmatch(
        r'/?[A-Za-z0-9_][A-Za-z0-9_.:+-]*(?:/[A-Za-z0-9_][A-Za-z0-9_.:+-]*)*', model))


def allowed_address(value):
    from ipaddress import ip_address, ip_network
    ip = ip_address(value)
    if ip.version == 6 and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    return not (ip.is_multicast or ip.is_reserved or ip.is_loopback or ip.is_link_local or ip.is_unspecified) and (
        ip.is_global or any(ip in ip_network(net) for net in ('10.0.0.0/8','172.16.0.0/12','192.168.0.0/16','fc00::/7')))


def guard_connections(endpoint):
    # Check actual socket destinations too, including DNS answers at connect time.
    parsed = urlsplit(endpoint)
    port = parsed.port or (443 if parsed.scheme == 'https' else 80)

    def guard(event, args):
        if event == 'socket.connect' and isinstance(args[1], tuple):
            address = args[1]
            require(address[1] == port and allowed_address(address[0]))

    sys.addaudithook(guard)


def direct_endpoint(model, url):
    from ipaddress import IPv4Address
    require(valid_model(model))
    simple = re.fullmatch(r'https?://([a-z0-9.-]+)(?::([1-9]\d{0,4}))?/v1/chat/completions', url)
    if simple:
        host, port = simple.groups()
        require(not port or int(port) <= 65535)
        if re.fullmatch(r'[0-9.]+', host):
            require(str(IPv4Address(host)) == host and allowed_address(host))
        else:
            require(len(host) <= 253 and not host.endswith('.localhost') and re.search(r'\.[a-z][a-z0-9-]*$', host))
            require(all(re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?', label) for label in host.split('.')))
        return dict(model=model, url=url)
    match = re.fullmatch(r'https?://([0-9.]+)/v2/infer/[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}/v1/chat/completions', url)
    require(match)
    ip = IPv4Address(match[1])
    require(ip.is_global and not ip.is_multicast and not ip.is_reserved)
    return dict(model=model, url=url)


def restrict_transport(endpoint):
    # EvalScope 1.16 OpenAI plugin uses aiohttp. Scope the guard to this stage process.
    import aiohttp
    original = aiohttp.ClientSession._request

    async def guarded(self, method, url, **kwargs):
        require(method == 'POST' and str(url) == endpoint)
        kwargs['allow_redirects'] = False
        return await original(self, method, url, **kwargs)

    aiohttp.ClientSession._request = guarded


def configuration(payload, service_url=None):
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
    if service_url:
        config = direct_endpoint(payload['modelConfig'], service_url)
        url = config['url']
    else:
        path = cwd / 'evalscope-models.json'
        require(not path.is_symlink() and path.is_file() and path.stat().st_size <= 1048576)
        models = json.loads(path.read_text(encoding='utf-8'), object_pairs_hook=unique)
        require(isinstance(models, dict) and isinstance(payload['modelConfig'], str) and payload['modelConfig'])
        config = models[payload['modelConfig']]
        require(isinstance(config, dict) and set(config) == {'model', 'url'})
        require(re.fullmatch(r'/?[A-Za-z0-9][A-Za-z0-9_./:+-]{0,199}', config['model']))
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
                warmup_num=parallel, no_test_connection=True, open_loop=False,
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


def source_rows(cwd, source):
    if source == 'repeat':
        return [PROMPT]
    if source == 'aime':
        return questions(dict(cwd=cwd, performance={'numPrompts': 30}))
    path = cwd / {'gsm8k': 'gsm8k.jsonl', 'custom': 'prompts.jsonl'}[source]
    require(path.resolve() == path and path.is_file() and 0 < path.stat().st_size <= 64 * 1024**2)
    rows = []
    for line in path.read_text(encoding='utf-8').splitlines():
        obj = json.loads(line, object_pairs_hook=unique)
        text = obj['question' if source == 'gsm8k' else 'prompt']
        require(isinstance(text, str) and 0 < len(text) <= 524288)
        rows.append(' '.join(text.splitlines()).strip())
    require(rows and all(rows) and len(set(rows)) == len(rows))
    return rows


def length_buckets(s, count):
    # Largest remainder, with at least one example per bucket.
    quotas = [count * weight / 100 for weight in s['weights']]
    sizes = [max(1, int(q)) for q in quotas]
    while sum(sizes) != count:
        add = sum(sizes) < count
        idx = max((i for i, n in enumerate(sizes) if add or n > 1),
                  key=lambda i: (quotas[i] - sizes[i]) * (1 if add else -1))
        sizes[idx] += 1 if add else -1
    return [length for length, n in zip(s['lengths'], sizes) for _ in range(n)]


def template_options(tokenizer, thinking):
    template = str(tokenizer.chat_template)
    key = 'enable_thinking' if 'enable_thinking' in template else 'thinking'
    return {key: thinking}


def fixed_texts(tokenizer, corpus, s, point, salt, options=None):
    from random import Random
    lengths = length_buckets(s, point['count'])
    Random(s['seed'] + point['cursor']).shuffle(lengths)
    # Preserve the exact measured mix even if concurrency is below the bucket count.
    warmup = point.get('warmupNum', 0)
    lengths = [lengths[i % len(lengths)] for i in range(warmup)] + lengths
    prefixes = s['prefixes'] if point['group'] == 'multi' else int(point['group'] == 'single')
    pool = tokenizer.encode(' '.join(corpus)[:2000000], add_special_tokens=False)
    if len(pool) < 32:
        raise DirectError('suite-pool')
    def segment(key, n):
        offset = Random(key).randrange(len(pool))
        tokens = pool[offset:offset+n]
        if len(tokens) < n:
            missing = n - len(tokens)
            tokens.extend(pool * (missing // len(pool)))
            tokens.extend(pool[:missing % len(pool)])
        return tokenizer.decode(tokens, skip_special_tokens=True, clean_up_tokenization_spaces=False).strip()

    def measure(text):
        try:
            ids = tokenizer.apply_chat_template([{'role': 'user', 'content': text}],
                                                add_generation_prompt=True, tokenize=True,
                                                return_dict=False, **(options or {'thinking': s['thinking']}))
            if hasattr(ids, 'keys'):
                ids = ids['input_ids']
            require(len(ids) > 0 and not isinstance(ids[0], (list, tuple)))
            return len(ids)
        except Exception as exc:
            raise DirectError('suite-template') from exc

    def fit(start, key, target, tail, part, sample):
        # Decoding a cut through a word and tokenizing again can skip the target
        # or oscillate. Try a different corpus boundary, then a short stable tail.
        initial = measure(start)
        best = initial
        short = None
        for attempt in range(3):
            size = target - initial
            seen = set()
            while 0 < size <= target*2 and size not in seen and len(seen) < 6:
                seen.add(size)
                text = start + segment(key if not attempt else f'{key}-{attempt}', size) + tail
                actual = measure(text)
                if actual == target:
                    return text
                if abs(actual-target) < abs(best-target):
                    best = actual
                if 0 < target-actual <= 8 and (short is None or actual > short[1]):
                    short = text, actual
                size += target - actual
            if short:
                for unit in (' a', ' 1', '.'):
                    candidate = short[0].rstrip() + unit * (target-short[1]) + tail
                    if measure(candidate) == target:
                        return candidate
        raise DirectError('suite-'+part, sample=sample, target=target, actual=best)

    shared, prompts = {}, [None]*len(lengths)
    # Preflight one real sample per bucket, longest first. Reuse it at its
    # original index so the planned mix, order and request count stay intact.
    probes = [lengths.index(n) for n in sorted(set(lengths), reverse=True)]
    for i in probes + [j for j in range(len(lengths)) if j not in probes]:
        length = lengths[i]
        key = f"{salt}-{point['group']}-{point['c']}-{point['round']}"
        group = i % max(1, prefixes)
        prefix_len = int(min(lengths) * s['share'] / 100) if prefixes else 0
        if prefixes and group not in shared:
            label = hashlib.sha256(f'{key}-{group}'.encode()).hexdigest()[:8]
            base = label + ' '
            shared[group] = fit(base, label, prefix_len, ' ', 'prefix', i+1)
        suffix = hashlib.sha256(f"{key}-{point['cursor'] + i}".encode()).hexdigest()[:10]
        start = shared.get(group, '') + suffix + ' '
        text = fit(start, suffix, length, '', 'input', i+1)
        if len(text.splitlines()) != 1:
            raise DirectError('suite-lines')
        prompts[i] = text
    if len(set(prompts)) != len(prompts):
        raise DirectError('suite-duplicates')
    return prompts, lengths


def service_models(args):
    import http.client
    url = urlsplit(args['url'])
    connection = http.client.HTTPSConnection if url.scheme == 'https' else http.client.HTTPConnection
    client = connection(url.hostname, url.port, timeout=15)
    try:
        client.request('GET', url.path.removesuffix('/chat/completions') + '/models')
        with client.getresponse() as response:
            if response.status in (404, 405, 501):
                return []
            require(response.status == 200)
            raw = response.read(1048577)
        require(len(raw) <= 1048576)
        rows = json.loads(raw, object_pairs_hook=unique)['data']
        require(isinstance(rows, list))
        return [m for m in rows if isinstance(m, dict) and isinstance(m.get('id'), str)]
    finally:
        client.close()


def context_limit(args, required):
    # OpenAI-compatible endpoints need not publish a context size.
    rows = service_models(args)
    if not rows:
        return None
    model, = [m for m in rows if m['id'] == args['model']]
    limit = model.get('max_model_len')
    if limit is None:
        return None
    require(type(limit) is int and limit > 0)
    if limit < required:
        raise DirectError('suite-context', target=required, actual=limit)
    return limit


def check_socket_capacity(concurrency):
    # A streaming request needs at least one socket. Do not change system limits.
    if sys.platform != 'linux':
        return
    import resource
    soft, _ = resource.getrlimit(resource.RLIMIT_NOFILE)
    if soft == resource.RLIM_INFINITY:
        return
    try:
        # listdir also opens a temporary descriptor for the directory.
        used = len(os.listdir('/proc/self/fd')) - 1
    except OSError:
        used = 0
    available = max(0, soft - used)
    if available < concurrency:
        raise DirectError('suite-fds', target=concurrency, actual=available)


def suite_inputs(payload, args):
    load = payload['performance']
    s, point = load['suite'], load['point']
    n, start = point['count'], point['cursor']
    warmup = point.get('warmupNum', 0)
    require(type(warmup) is int and 0 <= warmup <= SUITE_WARMUP and not (warmup and point.get('warm')))
    limit = SUITE_WARMUP if point.get('warm') else SUITE_COUNT
    require(all(type(x) is int for x in (point['c'], n, start, load['total'], s['output'])))
    require(1 <= point['c'] <= SUITE_CONCURRENCY and point['c'] <= n <= limit and
            0 <= start < start + n + warmup <= load['total'] <= SUITE_TOTAL and 1 <= s['output'] <= 4096)
    check_socket_capacity(point['c'])
    cwd = Path(payload['cwd'])
    try:
        if s.get('serviceUrl') and 'questions' in load and s['source'] == 'gsm8k':
            import zlib
            corpus = json.loads(zlib.decompress(base64.b64decode(load['questions'], validate=True)))
            require(len(corpus) == len(set(corpus)) == 256 and all(isinstance(x, str) and x for x in corpus))
            corpus = [' '.join(x.splitlines()).strip() for x in corpus]
        else:
            corpus = source_rows(cwd, s['source'])
    except Exception as exc:
        raise DirectError('direct-corpus') from exc
    digest = hashlib.sha256(json.dumps([args['model'], args['url'], corpus, s], sort_keys=True).encode())
    lengths = None
    if s['lengths']:
        problem = 'direct-model'
        try:
            digest.update(str(context_limit(args, max(s['lengths']) + s['output'])).encode())
            problem = 'suite-transformers'
            from transformers import AutoTokenizer
            problem = 'direct-tokenizer'
            folder = cwd / 'tokenizers' / quote(payload['modelConfig'], safe='')
            require(folder.resolve() == folder and folder.is_dir() and folder.parent == cwd / 'tokenizers')
            tokenizer = AutoTokenizer.from_pretrained(str(folder), local_files_only=True, trust_remote_code=False)
            require(tokenizer.is_fast and tokenizer.chat_template)
        except DirectError:
            raise
        except Exception as exc:
            raise DirectError(problem) from exc
        try:
            digest.update(tokenizer.backend_tokenizer.to_str().encode())
            digest.update(str(tokenizer.chat_template).encode())
            options = template_options(tokenizer, s['thinking'])
            args['extra_args'] = dict(chat_template_kwargs=options, ignore_eos=s['exact'])
            prompts, lengths = fixed_texts(tokenizer, corpus, s, point, payload['runId'], options)
        except DirectError:
            raise
        except Exception as exc:
            raise DirectError('suite-encoding') from exc
    elif s['source'] == 'repeat':
        prompts = corpus * (n + warmup)
    else:
        if len(corpus) < load['total']:
            raise DirectError('suite-quantity', target=load['total'], actual=len(corpus))
        prompts = corpus[start:start+n+warmup]
    if load['identity'] not in (None, digest.hexdigest()):
        raise DirectError('suite-identity')
    return prompts, lengths, digest.hexdigest()


def stats(samples):
    samples = sorted(samples)
    return dict(avg=sum(samples)/len(samples),
                **{f'p{p}': samples[math.ceil(p*len(samples)/100)-1] for p in (50, 90, 95, 99)})


def suite_collect(root, results, load, prompts, lengths, identity):
    from collections import Counter
    point, s = load['point'], load['suite']
    c, n = point['c'], point['count']
    key = f'parallel_{c}_number_{n}'
    require(set(results) == {key})
    summary = results[key]['metrics'].to_dict()
    require(summary['Concurrency'] == c and summary['Total Requests'] == n)
    if summary['Success Requests'] != n or summary['Failed Requests'] != 0:
        return {'failure': 'suite-request'}
    expected = Counter(zip(prompts, lengths or [None]*n))
    inputs, outputs, first, elapsed, per_token, cache = [], [], [], [], [], []
    db = root / 'raw' / key / 'benchmark_data.db'
    with closing(sqlite3.connect(db.as_uri()+'?mode=ro', uri=True)) as conn:
        for ok, stream, a, b, t, d, cached, request in conn.execute(
                'SELECT success,is_stream,prompt_tokens,completion_tokens,first_chunk_latency,'
                'latency,cached_tokens,request FROM result LIMIT ?', (n + 1,)):
            require(ok == stream == 1 and type(a) is int and a > 0 and type(b) is int and 1 <= b <= s['output'])
            msg, = json.loads(request, object_pairs_hook=unique)['messages']
            k = (msg['content'], a if lengths else None)
            if expected[k] <= 0 or (s['exact'] and b != s['output']):
                return {'failure': 'suite-length'}
            expected[k] -= 1
            require(msg['role'] == 'user' and positive(t) <= positive(d))
            inputs.append(a)
            outputs.append(b)
            first.append(t*1000)
            elapsed.append(d*1000)
            if b > 1 and d > t:
                per_token.append((d-t)*1000/(b-1))
            if type(cached) is int and 0 <= cached <= a:
                cache.append(cached)
    require(len(inputs) == n and not any(expected.values()))
    buckets = []
    if lengths:
        for size in sorted(set(inputs)):
            indices = [i for i, a in enumerate(inputs) if a == size]
            buckets.append(dict(tokens=size, n=len(indices), ttft=stats([first[i] for i in indices]),
                                tpot=stats([per_token[i] for i in indices]) if len(per_token) == n else None))
    return {'point': dict(count=n, success=n, concurrency=c, input=sum(inputs)/n, output=sum(outputs)/n,
                          buckets=buckets,
                          ttft=stats(first), e2e=stats(elapsed), identity=identity,
                          tpot=stats(per_token) if len(per_token) == n else None,
                          cache=100*sum(cache)/sum(inputs) if len(cache) == n else None,
                          rps=positive(summary['Req Throughput (req/s)']),
                          throughput=positive(summary['Output Throughput (tok/s)']),
                          totalRate=positive(summary['Total Throughput (tok/s)']))}


class DirectError(ValueError):
    def __init__(self, code, **details):
        super().__init__(code)
        self.result = dict(failure=code, **details)


def command_inputs(args):
    # Only publish the runtime choices that cannot be derived from the plan.
    # Never send the arguments dict, headers, credentials or prompt text.
    info = dict(model=args['model'], url=args['url'])
    if 'warmup_num' in args:
        info['warmupNum'] = args['warmup_num']
    if 'max_prompt_length' in args:
        info['maxPromptLength'] = args['max_prompt_length']
        info['thinkingKey'] = next(iter(args['extra_args']['chat_template_kwargs']))
    return info


def observe_results(pipeline, point, emit):
    """Observe EvalScope 1.16's single consumer after token accounting, before DB flush."""
    import asyncio
    from time import perf_counter as monotonic
    original = pipeline.statistic_benchmark_metric
    start = monotonic()
    warm = done = failed = tokens = 0
    last = None
    timer = None
    first = []

    def record(item):
        nonlocal warm, done, failed, tokens, timer
        if item.is_warmup:
            warm += 1
        elif not item.is_transition:
            done += 1
            if not item.success:
                failed += 1
            else:
                tokens += item.completion_tokens or 0
                first.append(item.first_chunk_latency * 1000)
        else:
            return
        now = monotonic()
        if last is not None and now-last < 3 and done+warm < point['count']+point.get('warmupNum', 0):
            if timer is None:
                timer = asyncio.get_running_loop().call_later(3-(now-last), publish)
            return
        publish()

    def publish():
        nonlocal last, timer
        if timer is not None:
            timer.cancel()
            timer = None
        now = monotonic()
        last = now
        live = dict(completed=done, failed=failed, warm=warm, elapsedMs=int((now-start)*1000))
        if first and now > start:
            live.update(rate=round(tokens/(now-start), 2), ttft=round(sorted(first)[math.ceil(.95*len(first))-1], 2))
        emit(phase='evaluating', progress={'live': live})

    class ObservedQueue:
        def __init__(self, queue):
            self.queue = queue

        def __getattr__(self, name):
            return getattr(self.queue, name)

        async def get(self):
            self.item = await self.queue.get()
            return self.item

        def task_done(self):
            self.queue.task_done()
            try:
                record(self.item)
            except (AttributeError, TypeError, ValueError, OverflowError):
                pass  # Optional telemetry must not change benchmark results.
            self.item = None

    pipeline.statistic_benchmark_metric = lambda queue, *args, **kw: original(ObservedQueue(queue), *args, **kw)
    return original


def benchmark_stage(benchmark, root, args, load, prompts, lengths, identity, emit):
    warmup = load['point'].get('warmupNum', 0)
    require(len(prompts) == warmup + load['point']['count'])
    args.update(outputs_dir=str(root), warmup_num=warmup)
    emit(phase='evaluating', progress=command_inputs(args))
    pipeline = sys.modules.get('evalscope.perf.core.pipeline')
    original = observe_results(pipeline, load['point'], emit) if hasattr(pipeline, 'statistic_benchmark_metric') else None
    try:
        results = benchmark(args)
    finally:
        if original:
            pipeline.statistic_benchmark_metric = original
    emit(phase='collecting')
    # EvalScope excludes the leading warmup rows from its metrics and DB.
    return suite_collect(root, results, load, prompts[warmup:], lengths[warmup:] if lengths else None, identity)


def run_stage(payload, emit):
    failure = 'performance-config'
    try:
        load = payload['performance']
        point, s = load['point'], load['suite']
        direct = s.get('serviceUrl')
        if direct:
            failure = 'direct-environment'
            require(sys.version_info >= (3, 11))
        args = configuration(dict(payload, dataset=DATASET, performance=dict(concurrency=1, numPrompts=1)), direct)
        require(version('evalscope') == '1.16.0')
        os.umask(0o077)
        parent = Path('/tmp') / ('dsh-evalscope-' + payload['runId'])
        if point['index'] == 0:
            parent.mkdir(mode=0o700)
        require(parent.resolve() == parent and parent.stat().st_uid == os.getuid()
                and parent.stat().st_mode & 0o077 == 0)
        root = parent / ('stage-%03d' % point['index'])
        root.mkdir(mode=0o700)
        os.chdir(root)
        for k in list(os.environ):
            if k.lower().endswith(('_proxy', '_api_key', '_token')):
                del os.environ[k]
        os.environ.update(NETRC=os.devnull, HF_HUB_OFFLINE='1', HF_DATASETS_OFFLINE='1', MODELSCOPE_OFFLINE='1')
        if direct:
            guard_connections(args['url'])
            restrict_transport(args['url'])
        failure = 'suite-data'
        prompts, lengths, identity = suite_inputs(payload, args)
        failure = 'suite-write'
        source = root / 'input.txt'
        with source.open('w', encoding='utf-8') as stream:
            for prompt in prompts:
                stream.write(prompt)
                stream.write('\n')
        failure = 'performance-config'
        args.pop('prompt')
        if lengths is None:
            args['extra_args'] = dict(ignore_eos=s['exact'], chat_template_kwargs=dict(thinking=s['thinking']))
        args.update(dataset='custom', dataset_path=str(source), number=[point['count']], parallel=[point['c']],
                    max_tokens=s['output'], max_prompt_length=max(map(len, prompts)), min_prompt_length=1,
                    seed=s['seed'], total_timeout=s['timeout'], read_timeout=s['timeout'])
        failure = 'performance-result'
        from evalscope.perf.main import run_perf_benchmark
        emit(result=benchmark_stage(run_perf_benchmark, root, args, load, prompts, lengths, identity, emit))
    except DirectError as exc:
        emit(result=exc.result)
    except (Exception, SystemExit):
        emit(result={'failure': failure})


def main():
    # Keep protocol on its own descriptor, including while native code prints.
    protocol = os.fdopen(os.dup(1), 'w', encoding='ascii')
    with open(os.devnull, 'w') as sink:
        os.dup2(sink.fileno(), 1)
        os.dup2(sink.fileno(), 2)

    def emit(**message):
        print(json.dumps(message, allow_nan=False), file=protocol, flush=True)

    failure = 'performance-config'
    try:
        payload = json.loads(base64.b64decode(sys.argv[1], validate=True), object_pairs_hook=unique)
        if set(payload) == {'discoverModels'}:
            endpoint = payload['discoverModels']
            args = direct_endpoint('discovery', endpoint)
            guard_connections(endpoint)
            ids = dict.fromkeys(m['id'] for m in service_models(args) if valid_model(m['id']))
            return emit(result={'models': list(ids)[:100]})
        if payload.get('dataset') == 'evalscope_suite' and payload['performance']['suite'].get('serviceUrl'):
            failure = 'direct-environment'
            if not payload['cwd']:
                payload['cwd'] = str(Path.home() / '.dsh' / 'evalscope')
                if not Path(payload['cwd']).is_dir():
                    Path(payload['cwd']).mkdir(mode=0o700, parents=True, exist_ok=True)
            if not Path(payload['cwd']).is_dir():
                return emit(result={'failure': failure})
        emit(phase='preflight')
        if not Path(payload['cwd']).is_dir() or not payload['cwd']:
            return emit(result={'failure': 'missing-cwd'})
        if payload.get('dataset') == 'evalscope_suite':
            return run_stage(payload, emit)
        args = configuration(payload)
        require(version('evalscope') == '1.16.0')
        root = Path('/tmp') / ('dsh-evalscope-' + payload['runId'])
        os.umask(0o077)
        root.mkdir(mode=0o700)
        prompts = None
        if payload.get('dataset') == AIME:
            prompts = questions(payload)
            source = root / 'questions.txt'
            source.write_text('\n'.join(prompts[:args['warmup_num']] + prompts) + '\n', encoding='utf-8')
            args['dataset_path'] = str(source)
        os.chdir(root)
        for key in list(os.environ):
            if key.lower().endswith(('_proxy', '_api_key', '_token')):
                del os.environ[key]
        os.environ.update(NETRC=os.devnull, HF_HUB_OFFLINE='1', HF_DATASETS_OFFLINE='1', MODELSCOPE_OFFLINE='1')
        from evalscope.perf.main import run_perf_benchmark
        failure = 'performance-result'
        emit(phase='evaluating', progress=command_inputs(args))
        results = run_perf_benchmark(dict(args, outputs_dir=str(root)))
        emit(phase='collecting')
        emit(result=collect(root, payload, results, prompts))
    except (Exception, SystemExit):
        emit(result={'failure': failure})


if __name__ == '__main__':
    main()
