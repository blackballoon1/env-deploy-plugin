"""Bounded single-flight OpenAI chat probes. Standalone Linux worker (python -I -c)."""
import base64
import http.client
import json
import os
import re
import signal
import sys
import time
from pathlib import Path
from urllib.parse import urlsplit
from uuid import UUID


SECOND = 1_000_000_000
MS = 1_000_000
LIMITS = {'durationSeconds': (10, 86400), 'intervalSeconds': (1, 600),
          'windowSeconds': (10, 3600), 'maxConsecutiveErrors': (1, 20)}
TIMEOUT = 15
MAX_BYTES = 256 * 1024


def require(condition):
    if not condition:
        raise ValueError('invalid stability configuration or evidence')


def unique(pairs):
    obj = dict(pairs)
    require(len(obj) == len(pairs))
    return obj


def configuration(payload):
    require(isinstance(payload, dict) and set(payload) == {'runId', 'modelConfig', 'cwd', 'stability'})
    require(str(UUID(payload['runId'])) == payload['runId'])
    require(re.fullmatch(r'[A-Za-z][A-Za-z0-9_-]{0,119}', payload['modelConfig']))
    load = payload['stability']
    require(isinstance(load, dict) and set(load) == set(LIMITS))
    for name, (low, high) in LIMITS.items():
        require(type(load[name]) is int and low <= load[name] <= high)
    duration, interval, window = (load[key] for key in ('durationSeconds', 'intervalSeconds', 'windowSeconds'))
    require(interval <= window <= duration and duration <= interval * 3600 and duration <= window * 144)

    # Same administrator-owned mapping as EvalScope. No environment proxy, URL
    # credentials, headers, prompt, alternate path or endpoint in the payload.
    cwd = Path(payload['cwd'])
    require(cwd.is_absolute() and cwd.is_dir())
    path = cwd / 'evalscope-models.json'
    require(not path.is_symlink() and path.is_file() and path.stat().st_size <= 1048576)
    models = json.loads(path.read_text(encoding='utf-8'), object_pairs_hook=unique)
    require(isinstance(models, dict))
    config = models.get(payload['modelConfig'])
    require(isinstance(config, dict) and set(config) == {'model', 'url'})
    require(re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_./:+-]{0,199}', config['model']))
    require(re.fullmatch(r'https?://(?:[a-zA-Z0-9.-]+|\[[a-fA-F0-9:]+\])(?::[0-9]{1,5})?/v1/chat/completions', config['url']))
    url = urlsplit(config['url'])
    require(url.hostname and url.port != 0)
    return url, config['model']


def alarm_timeout(*_):
    raise TimeoutError()


def probe(url, model, deadline, clock=time.monotonic_ns):
    body = json.dumps({'model': model, 'stream': False, 'max_tokens': 32, 'temperature': 0,
                       'messages': [{'role': 'user', 'content': 'Reply with the word ready.'}]}).encode('ascii')
    connection = http.client.HTTPSConnection if url.scheme == 'https' else http.client.HTTPConnection
    client = None
    try:
        # Socket timeouts alone are per operation. Bound slow reads and connection
        # setup together as well. The worker has a dedicated Linux main thread.
        signal.setitimer(signal.ITIMER_REAL, TIMEOUT)
        client = connection(url.hostname, url.port, timeout=TIMEOUT)
        client.connect()
        if clock() >= deadline:
            return None  # Connection setup crossed the deadline: no POST was sent.
        client.request('POST', url.path, body, {'Content-Type': 'application/json', 'Connection': 'close'})
        with client.getresponse() as response:
            if response.status != 200:
                return 'http'
            data = response.read(MAX_BYTES + 1)
        if len(data) > MAX_BYTES:
            return 'invalid'
        parsed = json.loads(data.decode('utf-8'), object_pairs_hook=unique)
        require(isinstance(parsed, dict) and parsed.get('model') == model and not parsed.get('error'))
        choices = parsed.get('choices')
        require(isinstance(choices, list) and len(choices) == 1 and isinstance(choices[0], dict))
        message = choices[0].get('message')
        require(isinstance(message, dict) and message.get('role', 'assistant') == 'assistant')
        require(isinstance(message.get('content'), str) and message['content'].strip())
        return 'ok'
    except TimeoutError:
        return 'timeout'
    except (http.client.HTTPException, OSError):
        return 'network'
    except (ValueError, RecursionError):
        return 'invalid'
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        if client is not None:
            client.close()


def measure(payload, endpoint, emit, request=probe, clock=time.monotonic_ns, sleep=time.sleep, stop_path=None, stop_requested=lambda: False):
    load = payload['stability']
    interval = load['intervalSeconds'] * SECOND
    duration = load['durationSeconds'] * SECOND
    # Keep all 3600 samples in the final record and leave room for progress in
    # the 512 KiB Host protocol, including on long runs with sparse requests.
    report_period = max(10 * SECOND, duration // 1200)
    samples = []
    consecutive = failed = 0
    reason = 'duration'
    stop_file = Path(stop_path) if stop_path is not None else Path('/tmp') / ('dsh-stability-' + payload['runId'] + '.stop')
    manual = False
    def consume_stop():
        nonlocal manual
        if manual:
            return True
        if stop_requested():
            manual = True
            return True
        try:
            flags=os.O_RDONLY|getattr(os,'O_NOFOLLOW',0)
            fd = os.open(stop_file, flags)
        except FileNotFoundError:
            return False
        try:
            metadata=os.fstat(fd)
            require((not hasattr(os,'getuid') or metadata.st_uid==os.getuid()) and metadata.st_mode & 0o170000==0o100000
                    and metadata.st_size==4)
            if hasattr(os,'getuid'):
                require(metadata.st_mode & 0o077==0)
            require(os.read(fd,5)==b'stop')
        finally:
            os.close(fd)
        manual = True
        try:
            stop_file.unlink()
        except FileNotFoundError:
            # Host state is authoritative; a concurrently removed or already
            # consumed marker cannot be replayed as a second stop.
            pass
        return True
    start = clock()
    deadline = start + duration
    next_start = start
    next_report = start
    while True:
        now = clock()
        if now >= deadline:
            break
        if consume_stop():
            reason = 'manual'
            break
        if now < next_start:
            # Poll for the narrowly scoped manual-stop marker while waiting for
            # the next cadence. This affects no request already in flight.
            sleep(min(SECOND, min(next_start, deadline) - now) / SECOND)
            continue
        code = request(*endpoint, deadline, clock)
        end = clock()
        if code is None:
            require(end >= deadline)
            if consume_stop():
                reason = 'manual'
            break
        ok = code == 'ok'
        samples.append(dict(atMs=(now - start) // MS, latencyMs=(end - now) // MS, ok=ok, code=code))
        failed += int(not ok)
        consecutive = 0 if ok else consecutive + 1
        if end >= next_report:
            emit(phase='evaluating', progress=dict(completed=len(samples), failed=failed, elapsedMs=(end - start) // MS))
            next_report = end + report_period
        if consecutive >= load['maxConsecutiveErrors']:
            reason = 'consecutive_errors'
            break
        # No catch-up burst after a slow response or a suspended process.
        next_start = now + interval
    if consume_stop() or stop_requested():
        reason = 'manual'
    return dict(runId=payload['runId'], modelConfig=payload['modelConfig'], **load,
                elapsedMs=(clock() - start) // MS, stopReason=reason, samples=samples)


def execute(payload, emit, base=Path('/tmp'), runner=measure):
    emit(phase='preflight')
    failure = 'stability-config'
    try:
        endpoint = configuration(payload)
        failure = 'stability-result'
        root = base / ('dsh-stability-' + payload['runId'])
        root.mkdir(mode=0o700)
        emit(phase='evaluating')
        evidence = runner(payload, endpoint, emit)
        emit(phase='collecting')
        with (root / 'summary.json').open('x', encoding='ascii') as out:
            json.dump(evidence, out, allow_nan=False, separators=(',', ':'))
        emit(result={'stabilityEvidence': evidence})
    except Exception:
        emit(result={'failure': failure})


def main():
    def emit(**message):
        print(json.dumps(message, separators=(',', ':'), allow_nan=False), flush=True)
    os.umask(0o077)
    try:
        signal.signal(signal.SIGALRM, alarm_timeout)
        payload = json.loads(base64.b64decode(sys.argv[1], validate=True), object_pairs_hook=unique)
    except Exception:
        return emit(result={'failure': 'stability-config'})
    execute(payload, emit)


if __name__ == '__main__':
    main()
