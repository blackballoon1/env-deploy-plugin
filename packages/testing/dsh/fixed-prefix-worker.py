"""Standalone, data-only vLLM completions benchmark. No AISBench config is executed.

CLI: python -I -c <this source> <base64 JSON>. Only the trusted host adapter may
select cwd/modelConfig. The load cannot supply a URL, credentials, or tokenizer.
"""
import ast
import base64
from concurrent.futures import ThreadPoolExecutor
import hashlib
import http.client
import json
import math
import os
from pathlib import Path
import random
import re
import secrets
import stat
import sys
import time
from urllib.parse import urlsplit


def require(test):
    if not test:
        raise ValueError('unsupported or incomplete evidence')


def integer(x, lo, hi):
    return type(x) is int and lo <= x <= hi


def ramp_levels(cap):
    levels, c = [], 1
    while c < cap:
        levels.append(c)
        c *= 2
    return levels + [cap]


def validate_load(p):
    keys = {'mode', 'inputTokens', 'outputTokens', 'multiPrefixes', 'concurrency', 'numPrompts'}
    require(type(p) is dict and keys <= p.keys() <= keys | {'cardCount', 'cardCountSource', 'ramp', 'slaTtftMs', 'slaTpotMs'} and p['mode'] == 'fixed_prefix')
    i, o, m, c, n = (p[k] for k in ('inputTokens', 'outputTokens', 'multiPrefixes', 'concurrency', 'numPrompts'))
    require(integer(i, 16, 262144) and integer(o, 1, 4096) and integer(m, 2, 32) and integer(c, 1, 32)
            and integer(n, max(c, 2*m), 256) and 3*n*(i+o) <= 32_000_000)
    if p.keys() & {'ramp','slaTtftMs','slaTpotMs'}:
        require(p.get('ramp') is True and o >= 2 and all(type(p.get(k)) in (float,int) and math.isfinite(p[k]) and p[k] > 0 for k in ('slaTtftMs','slaTpotMs')))
        levels = len(ramp_levels(c))
        require(levels*(3*n+1+m) <= 800 and levels*(3*n*(i+o)+(1+m)*(i+1)) <= 32_000_000)
    if 'cardCount' in p or 'cardCountSource' in p:
        require(integer(p.get('cardCount'), 1, 512) and p.get('cardCountSource') == 'user_confirmed')


def fields(expr):
    require(isinstance(expr, ast.Call) and isinstance(expr.func, ast.Name) and expr.func.id == 'dict' and not expr.args)
    values = {kw.arg: kw.value for kw in expr.keywords}
    require(None not in values and len(values) == len(expr.keywords))
    return values


def literal(expr):
    value = ast.literal_eval(expr)
    require(type(value) in (str, int, float, bool, type(None)))
    return value


# Standalone workers are sent as one script. Keep this resolver identical across all three.
class ModelConfigError(ValueError):
    pass


def model_bytes(cwd, name):
    if not re.fullmatch(r'[A-Za-z][A-Za-z0-9_-]{0,119}', name):
        raise ModelConfigError('model-invalid')
    root = cwd / 'ais_bench/benchmark/configs/models'
    data = None
    try:
        if not root.is_dir():
            raise ModelConfigError('model-root')
        if not root.is_absolute() or '..' in root.parts or any(
                p.is_symlink() or (hasattr(p, 'is_junction') and p.is_junction())
                for p in (root, *root.parents)):
            raise ModelConfigError('model-invalid')
        root = root.resolve(strict=True)

        def fail(error):
            raise error
        for folder, _, files in os.walk(root, onerror=fail):
            if name + '.py' not in files:
                continue
            # Only accept aliases whose final regular file stays inside the model tree.
            path = (Path(folder) / (name + '.py')).resolve(strict=True)
            if root not in path.parents or not stat.S_ISREG(path.lstat().st_mode):
                raise ModelConfigError('model-invalid')
            flags = getattr(os, 'O_NONBLOCK', 0) | getattr(os, 'O_NOFOLLOW', 0)
            with open(path, 'rb', opener=lambda p, mode: os.open(p, mode | flags)) as src:
                info = os.fstat(src.fileno())
                if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= 65536:
                    raise ModelConfigError('model-invalid')
                candidate = src.read(65537)
            if len(candidate) != info.st_size:
                raise ModelConfigError('model-invalid')
            if data is not None and data != candidate:
                raise ModelConfigError('model-conflict')
            data = candidate
    except (OSError, RuntimeError) as error:
        raise ModelConfigError('model-invalid') from error
    if data is None:
        raise ModelConfigError('model-missing')
    return data


def model_spec(cwd, name):
    data = model_bytes(cwd, name)
    allowed_models = {'VLLMCustomAPI', 'VLLMCustomAPIChat'}
    allowed = {'ais_bench.benchmark.models': allowed_models,
               'ais_bench.benchmark.utils.postprocess.model_postprocessors': {'extract_non_reasoning_content'}}
    imports, spec = set(), None
    for node in ast.parse(data.decode('utf8')).body:
        if isinstance(node, ast.ImportFrom) and not node.level and node.module in allowed:
            for alias in node.names:
                require(not alias.asname and alias.name in allowed[node.module]); imports.add(alias.name)
        else:
            require(isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name)
                    and node.targets[0].id == 'models' and spec is None and isinstance(node.value, ast.List) and len(node.value.elts) == 1)
            spec = fields(node.value.elts[0])
    require(spec is not None)
    kind = spec.pop('type', None)
    require(isinstance(kind, ast.Name) and kind.id in imports & allowed_models)
    if 'pred_postprocessor' in spec:
        pp = fields(spec.pop('pred_postprocessor'))
        require(set(pp) == {'type'} and isinstance(pp['type'], ast.Name) and pp['type'].id == 'extract_non_reasoning_content' in imports)
    if 'generation_kwargs' in spec:
        for key, val in fields(spec.pop('generation_kwargs')).items():
            require(key in {'temperature','top_p','top_k','ignore_eos','seed','repetition_penalty','presence_penalty','frequency_penalty'}); literal(val)
    require(spec.keys() <= {'attr','abbr','path','model','stream','request_rate','use_timestamp','retry','api_key',
                            'host_ip','host_port','url','max_out_len','batch_size','trust_remote_code'})
    spec = {k:literal(v) for k,v in spec.items()}
    require(spec.get('attr') == 'service' and spec.get('trust_remote_code', False) is False
            and isinstance(spec.get('model'), str) and 0 < len(spec['model']) <= 256)
    url = spec.get('url')
    if not url:
        host, port = spec['host_ip'], spec['host_port']
        require(isinstance(host, str) and re.fullmatch(r'[\w.\-]+|\[[a-fA-F0-9:]+\]', host)
                and str(port).isdecimal() and 1 <= int(port) <= 65535)
        url = 'http://%s:%s' % (host, port)
    require(isinstance(url, str) and not any(ord(ch) <= 32 or ch == '\\' for ch in url))
    u = urlsplit(url)
    require(u.scheme in ('http','https') and u.hostname and u.username is None and u.password is None and not u.query and not u.fragment)
    # Never rewrite an arbitrary proxy route. Accept only the standard vLLM paths.
    require(u.path.rstrip('/') in ('','/v1','/v1/completions','/v1/chat/completions'))
    key = spec.get('api_key') or ''
    require(isinstance(key, str) and len(key) <= 4096 and all(32 <= ord(ch) <= 126 for ch in key))
    tokenizer = Path(spec['path']); require(tokenizer.is_absolute() and tokenizer.is_dir())
    return dict(url=u, model=spec['model'], key=key, tokenizer=tokenizer, configSha256=hashlib.sha256(data).hexdigest())


def json_vocab_ids(path):
    # Completions consume IDs directly, so no encoding or tokenizer code is needed.
    with path.open(encoding='utf-8') as source:
        data = json.load(source)
    model = data['model']
    vocab = model['vocab']
    if model['type'] == 'Unigram':
        require(isinstance(vocab, list) and all(
            isinstance(row, list) and len(row) == 2 and isinstance(row[0], str)
            and type(row[1]) in (int, float) and math.isfinite(row[1]) for row in vocab))
        ids = range(len(vocab))
    else:
        require(model['type'] in ('BPE', 'WordPiece', 'WordLevel') and isinstance(vocab, dict))
        ids = vocab.values()
    added = data.get('added_tokens', [])
    require(isinstance(added, list))
    excluded = [token['id'] for token in added]
    require(all(integer(v, 0, 2**31-1) for v in ids))
    require(all(integer(v, 0, 2**31-1) for v in excluded))
    unique = set(ids)
    require(len(unique) == len(vocab))
    return sorted(unique.difference(excluded))


def vocab_ids(directory):
    path = directory / 'tokenizer.json'
    require(path.is_file() and 0 < path.stat().st_size <= 256*1024*1024)
    try:
        from tokenizers import Tokenizer
    except ModuleNotFoundError as error:
        if error.name != 'tokenizers':
            raise
        return json_vocab_ids(path)
    tok = Tokenizer.from_file(str(path))
    specials = set(tok.get_added_tokens_decoder())
    ids = sorted(set(tok.get_vocab(with_added_tokens=False).values()) - specials)
    require(all(integer(v, 0, 2**31-1) for v in ids))
    return ids


def dump(obj):
    return json.dumps(obj, separators=(',', ':'), allow_nan=False).encode('ascii')


def digest(ids):
    return hashlib.sha256(dump(ids)).hexdigest()


class Prompts:
    """Disjoint scenario first IDs and unique suffix heads, including warmed suffixes."""
    def __init__(self, ids, p, levels=1):
        self.rng = random.Random(secrets.randbits(256))
        self.ids, self.p = ids, p
        self.starts = iter(self.rng.sample(ids, levels*(p['numPrompts'] + p['multiPrefixes'] + 1)))

    def group(self, count):
        n, i = self.p['numPrompts'], self.p['inputTokens']
        length = i*9//10 if count else 0
        prefixes = [[next(self.starts)] + self.rng.choices(self.ids, k=length-1) for _ in range(count)]
        heads = self.rng.sample(self.ids, n+count) if count else [next(self.starts) for _ in range(n)]
        warmup = [prefix + [heads[n+j]] + self.rng.choices(self.ids, k=i-length-1) for j,prefix in enumerate(prefixes)]
        # Per-request seeds keep memory O(concurrency * inputTokens) even for large batches.
        seeds = [self.rng.getrandbits(128) for _ in range(n)]
        def prompt(j):
            return (prefixes[j % count] if count else []) + [heads[j]] + random.Random(seeds[j]).choices(self.ids, k=i-length-1)
        return warmup, prefixes, prompt


def connect(spec, timeout):
    u = spec['url']
    cls = http.client.HTTPSConnection if u.scheme == 'https' else http.client.HTTPConnection
    return cls(u.hostname, u.port, timeout=timeout)  # Direct; no proxy env or redirects.


def headers(spec):
    return {'Authorization':'Bearer ' + spec['key']} if spec['key'] else {}


def context_limit(spec, required):
    """Fail closed before the first inference if the selected service cannot prove capacity."""
    conn = connect(spec, 15)
    try:
        conn.request('GET', '/v1/models', headers=headers(spec))
        with conn.getresponse() as resp:
            require(resp.status == 200)
            raw = resp.read(1024*1024+1); require(len(raw) <= 1024*1024)
        entries = json.loads(raw)['data']; require(isinstance(entries,list))
        models = [row for row in entries if row.get('id') == spec['model']]
        require(len(models) == 1)
        limit = models[0].get('max_model_len'); require(integer(limit, required, 2**31-1))
        return limit
    finally:
        conn.close()


def stream(response, model, started, now=time.monotonic_ns):
    require(response.status == 200 and response.getheader('Content-Type','').split(';')[0].strip().lower() == 'text/event-stream')
    first = last = usage = finish = stream_id = None
    total = 0
    while True:
        line = response.readline(512*1024+1); arrival = now()
        total += len(line)
        require(line and len(line) <= 512*1024 and total <= 16*1024*1024 and arrival-started <= 600*10**9)
        line = line.strip()
        if not line or line.startswith(b':'):
            continue
        require(line.startswith(b'data:'))
        payload = line[5:].strip()
        if payload == b'[DONE]':
            break
        event = json.loads(payload)
        require(event.get('model') == model and isinstance(event.get('id'), str) and event['id']
                and stream_id in (None,event['id']) and 'error' not in event and usage is None)
        stream_id = event['id']
        choices = event['choices']; require(isinstance(choices, list) and len(choices) <= 1)
        if choices:
            item = choices[0]; require(item.get('index') == 0 and isinstance(item.get('text'), str) and finish is None)
            if item['text']:
                if first is None: first = arrival
                last = arrival
            finish = item.get('finish_reason'); require(finish in (None, 'stop','length'))
        if event.get('usage') is not None:
            usage = event['usage']
    require(first is not None and finish and isinstance(usage, dict))
    i, o = usage['prompt_tokens'], usage['completion_tokens']
    require(integer(i, 1, 2**31-1) and integer(o, 1, 2**31-1) and type(usage.get('total_tokens')) is int and usage['total_tokens'] == i+o)
    details = usage.get('prompt_tokens_details') or {}
    cached = details.get('cached_tokens'); require(cached is None or integer(cached, 0, i))
    return dict(promptTokens=i, completionTokens=o, cachedTokens=cached, startNs=started, firstNs=first, lastNs=last, doneNs=arrival,
                finishReason=finish, responseIdSha256=hashlib.sha256(stream_id.encode()).hexdigest())


def request(spec, ids, output):
    body = dump(dict(model=spec['model'], prompt=ids, max_tokens=output, ignore_eos=True, temperature=0,
                     add_special_tokens=False, n=1, stream=True, stream_options={'include_usage':True}))
    # Allow long prefill before the first event; gate complete streams at 10 minutes as well.
    conn = connect(spec, 600)
    try:
        started = time.monotonic_ns()
        conn.request('POST', '/v1/completions', body, {**headers(spec), 'Content-Type':'application/json','Accept':'text/event-stream'})
        with conn.getresponse() as resp:
            return stream(resp, spec['model'], started)
    finally:
        conn.close()


def counters(spec):
    """Optional same-origin diagnostic only. Global service counters never prove attribution."""
    conn = connect(spec, 2)
    try:
        conn.request('GET', '/metrics', headers=headers(spec))
        with conn.getresponse() as resp:
            if resp.status != 200: return None
            text = resp.read(1024*1024+1)
        require(len(text) <= 1024*1024)
        result = {}
        for line in text.decode().splitlines():
            m = re.fullmatch(r'(vllm:prefix_cache_(?:hits|queries)_total)(\{[^\n]*\})?\s+([0-9.eE+\-]+)', line)
            if m:
                key = m.group(1,2); v = float(m[3]); require(key not in result and math.isfinite(v) and v >= 0)
                result[key] = v
        return result or None
    except Exception:
        return None
    finally:
        conn.close()


def counter_delta(before, after):
    if not before or not after or before.keys() != after.keys() or any(after[k] < before[k] for k in before): return None
    out = {}
    for key in before:
        name = key[0].split(':')[1]; out[name] = out.get(name,0) + after[key] - before[key]
    if set(out) != {'prefix_cache_hits_total','prefix_cache_queries_total'}: return None
    return dict(hits=out['prefix_cache_hits_total'], queries=out['prefix_cache_queries_total'], scope='service-global-unattributed')


def stats(values):
    if not values: return None, None
    return sum(values)/len(values), sorted(values)[math.ceil(.95*len(values))-1]


def summarize(p, scenario, count, rows, start, end):
    n = p['numPrompts']; require(end > start and len(rows) == n)
    ok = [r for r in rows if r['success']]
    ins, outs = [r['promptTokens'] for r in ok], [r['completionTokens'] for r in ok]
    ti, to = sum(ins), sum(outs); seconds = (end-start)/1e9
    ttft = stats([(r['firstNs']-r['startNs'])/1e6 for r in ok])
    tpot = stats([(r['lastNs']-r['firstNs'])/1e6/(r['completionTokens']-1) for r in ok if r['completionTokens'] > 1])
    hits = [r['cachedTokens'] for r in ok]; cache = sum(hits)/ti if len(hits)==n and None not in hits else None
    im, om = ins.count(p['inputTokens']), outs.count(p['outputTokens'])
    cards = p.get('cardCount')
    return dict(scenario=scenario, prefixCount=count, prefixTokens=p['inputTokens']*9//10 if count else 0,
                warmupRequests=count,numPrompts=n, successful=len(ok), failed=n-len(ok), elapsedSeconds=seconds,
                promptTokens=ti,completionTokens=to,inputLengthMatches=im,outputLengthMatches=om,inputMatchRatio=im/n,outputMatchRatio=om/n,
                minInputTokens=min(ins,default=None),maxInputTokens=max(ins,default=None),minOutputTokens=min(outs,default=None),maxOutputTokens=max(outs,default=None),
                cacheHitRate=cache,cacheSource='usage.prompt_tokens_details.cached_tokens' if cache is not None else None,
                ttftMeanMs=ttft[0],ttftP95Ms=ttft[1],tpotMeanMs=tpot[0],tpotP95Ms=tpot[1],outputTokensPerSecond=to/seconds,
                logicalTokensPerSecond=(ti+to)/seconds,requestsPerSecond=len(ok)/seconds,outputTokensPerSecondPerCard=to/seconds/cards if cards else None)


def emit(obj):
    print(dump(obj).decode(), flush=True)


def benchmark(spec, ids, p, root, generator=None):
    generator = generator or Prompts(ids,p)
    evidence = dict(**p, runId=spec['runId'],modelConfig=spec['modelConfig'],groups=[],maxModelLen=spec['maxModelLen'],source='summary.json',details='requests.jsonl', configSha256=spec['configSha256'])
    evidence.setdefault('cardCount',None); evidence.setdefault('cardCountSource',None)
    metrics, result = [], {'performanceEvidence':evidence}
    result['metrics'] = metrics
    with (root/'requests.jsonl').open('xb') as details:
        for scenario,count in [('none',0), ('single',1), ('multi',p['multiPrefixes'])]:
            warmup, prefixes, prompt = generator.group(count)
            length = p['inputTokens']*9//10 if count else 0
            def one(j, is_warm=False):
                ids = warmup[j] if is_warm else prompt(j)
                row = dict(scenario=scenario,index=j,warmup=is_warm,promptIdSha256=digest(ids),
                           prefixIdSha256=digest(ids[:length]) if length else None,group=j%count if count else None)
                try:
                    row.update(request(spec,ids,1 if is_warm else p['outputTokens']),success=True)
                except Exception:
                    row.update(success=False,error='transport-or-stream-evidence')  # Never return endpoint error bodies or keys.
                return row
            for j in range(count):
                warm = one(j, True); details.write(dump(warm)+b'\n'); details.flush()
                if not warm['success'] or warm['promptTokens']!=p['inputTokens'] or warm['completionTokens']!=1:
                    result['failure']='fixed-prefix-warmup'; break
            if 'failure' in result: break
            before = counters(spec)
            with ThreadPoolExecutor(max_workers=p['concurrency']) as pool:
                start = time.monotonic_ns(); rows = list(pool.map(one, range(p['numPrompts']))); end = time.monotonic_ns()
            after = counters(spec)
            for row in rows: details.write(dump(row)+b'\n')
            details.flush()
            g = summarize(p,scenario,count,rows,start,end)
            g.update(serviceCacheCounterDelta=counter_delta(before, after),startNs=start,endNs=end,prefixSha256=[digest(x) for x in prefixes])
            evidence['groups'].append(g)
            for key, unit in [('ttftMeanMs','ms'),('ttftP95Ms','ms'),('tpotMeanMs','ms'),('tpotP95Ms','ms'),('outputTokensPerSecond','token/s'),
                              ('logicalTokensPerSecond','token/s'),('requestsPerSecond','req/s'),('outputTokensPerSecondPerCard','token/s/card'),('cacheHitRate','ratio')]:
                if g[key] is not None: metrics.append(dict(metric=key,value=g[key],unit=unit,source='summary.json',dataset=scenario))
            if g['failed'] or g['inputMatchRatio'] != 1 or g['outputMatchRatio'] != 1:
                result['failure']='fixed-prefix-result'; break
    with (root/'summary.json').open('xb') as summary:
        summary.write(dump(evidence))
    return result


def ramp_benchmark(spec, ids, p, root):
    levels = ramp_levels(p['concurrency'])
    generator = Prompts(ids,p,len(levels))
    evidence = dict(**p,runId=spec['runId'],modelConfig=spec['modelConfig'],levels=[])
    result = {'rampEvidence': evidence}
    for c in levels:
        folder = root/('level-%d' % c)
        folder.mkdir(mode=0o700,exist_ok=False)
        try:
            batch = benchmark(spec,ids,dict(p,concurrency=c),folder,generator)
        except Exception:
            result['failure'] = 'fixed-prefix-result'
            break
        ev = batch['performanceEvidence']
        evidence['levels'].append(ev)
        if batch.get('failure'):
            result['failure'] = batch['failure']
            break
        if any(g['ttftMeanMs'] > p['slaTtftMs'] or g['tpotMeanMs'] > p['slaTpotMs'] for g in ev['groups']):
            break
    with (root/'summary.json').open('xb') as summary:
        summary.write(dump(evidence))
    return result


def run(args):
    emit({'phase':'preflight'})
    try:
        require(re.fullmatch(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}',args['runId']))
        p = args['performance']; validate_load(p)
        cwd = Path(args.get('cwd') or '/tmp/poc/bench/benchmark'); require(cwd.is_absolute())
        spec = model_spec(cwd,args['modelConfig'])
        try:
            ids = vocab_ids(spec['tokenizer'])
            levels = len(ramp_levels(p['concurrency'])) if p.get('ramp') else 1
            require(len(ids) >= levels*(p['numPrompts']+p['multiPrefixes']+1))
        except Exception:
            return {'failure':'fixed-tokenizer'}
        spec.update(maxModelLen=context_limit(spec,p['inputTokens']+p['outputTokens']),runId=args['runId'],modelConfig=args['modelConfig'])
        root = Path('/tmp','dsh-aisbench-'+args['runId']); root.mkdir(mode=0o700,exist_ok=False)
    except ModelConfigError as error:
        return {'failure':str(error)}
    except Exception:
        return {'failure':'fixed-prefix-config'}
    emit({'phase':'evaluating'})
    try:
        result = (ramp_benchmark if p.get('ramp') else benchmark)(spec,ids,p,root)
        emit({'phase':'collecting'})
        return result
    except Exception:
        return {'failure':'fixed-prefix-result'}


if __name__ == '__main__':
    try: emit({'result':run(json.loads(base64.b64decode(sys.argv[1],validate=True)))})
    except Exception: emit({'result':{'failure':'fixed-prefix-config'}})
