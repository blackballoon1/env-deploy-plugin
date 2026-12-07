"""Trusted Linux worker. The sole argument is data, never Python or shell code."""
import base64
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import selectors
import signal
import stat
import subprocess
import sys
import time


# https://api.github.com/repos/openai/grade-school-math/contents/grade_school_math/data/test.jsonl
GSM8K_BLOB = 'e4c2ff4942b9a78bd74f04141224c11e28d12dc9'
AIME2026_SHA256 = '52822957957a3f577d1e9706c36a66a8108a3f99b6aff424cfb72dff0094a9ee'
LCB_ABBR = 'lcb_code_generation_v4_v5_v6'
LCB_COUNT = 443
LCB_FILES = {
    'test.jsonl': (1252609773, '2bd02b38beb48e8c46b5b9987095d999ff38cd8efc255ea5d58974317c48f63f'),
    'test2.jsonl': (713377060, '095df7c5daf15f882c51a9deb84085cff1e073495a5dbcf95015a564d485f3a3'),
    'test3.jsonl': (623360766, '28ed26cc83363ce3f1fe2d5fad9f8393077beb1907b167a31bd3b32f80801b79'),
    'test4.jsonl': (1204644685, 'd711138ddaebfcf5f8ec6a4283ee677298c0f5c5d374a235af92aaf0584510da'),
    'test5.jsonl': (557699297, '7f77571c2a6df0c2a72a3277650309f67e01e0008e18117e624633df53f81214'),
    'test6.jsonl': (134303240, 'bb4c364f71921c4495a6ad15abe1a927350b720009f4933e2e71f8af0f6fd1f5'),
}


def read_fixed_file(path, length):
    if not stat.S_ISREG(path.lstat().st_mode):
        raise ValueError('expected regular file')
    with path.open('rb') as f:
        info = os.fstat(f.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size != length:
            raise ValueError('unexpected file size')
        return f.read(length + 1)


def valid_aime2026(path):
    try:
        raw = read_fixed_file(path, 13101)
        if hashlib.sha256(raw).hexdigest() != AIME2026_SHA256:
            return False
        rows = [json.loads(line, object_pairs_hook=unique_object) for line in raw.splitlines()]
        return (len(rows) == 30 and {r['id'] for r in rows} == set(range(1, 31))
                and all(type(r['id']) is int and type(r['answer']) is int and 0 <= r['answer'] <= 999
                        and isinstance(r['problem'], str) and r['problem'].strip() for r in rows)
                and len({r['problem'] for r in rows}) == 30)
    except (OSError, ValueError, KeyError, TypeError):
        return False


def valid_lcb_data(directory, snapshot=None):
    try:
        names = ['code_generation_lite.py', *LCB_FILES]
        if directory.resolve() != directory or any((directory / name).is_symlink() for name in names):
            return False
        script = read_fixed_file(directory / names[0], 5013)
        if hashlib.sha1(b'blob 5013\0' + script).hexdigest() != 'c71eaf4560b476b6f5c21a5732b10457ce543321':
            return False
        if snapshot is not None:
            snapshot.mkdir(parents=True, exist_ok=False)
            (snapshot / names[0]).write_bytes(script)
        for name, (size, expected) in LCB_FILES.items():
            if not stat.S_ISREG((directory / name).lstat().st_mode):
                return False
            with (directory / name).open('rb') as f:
                info = os.fstat(f.fileno())
                if not stat.S_ISREG(info.st_mode) or info.st_size != size:
                    return False
                digest = hashlib.sha256()
                if snapshot is None:
                    for block in iter(lambda: f.read(1024 * 1024), b''):
                        digest.update(block)
                else:
                    with (snapshot / name).open('xb') as dest:
                        remaining = size
                        while remaining:
                            block = f.read(min(1024 * 1024, remaining))
                            if not block:
                                return False
                            dest.write(block)
                            digest.update(block)
                            remaining -= len(block)
                        if f.read(1):
                            return False
                if digest.hexdigest() != expected:
                    return False
        return True
    except (OSError, ValueError):
        return False


def unique_object(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError('duplicate JSON key')
    return result


def verified_split(file):
    if not file.is_file() or file.stat().st_size > 1024 * 1024:
        return []
    raw = file.read_bytes().replace(b'\r\n', b'\n')
    blob = hashlib.sha1(('blob %d\0' % len(raw)).encode() + raw).hexdigest()
    if blob != GSM8K_BLOB:
        return []
    return [json.loads(line) for line in raw.splitlines()]


def prompt_contains(prompt, question):
    if isinstance(prompt, str):
        return question in prompt
    if isinstance(prompt, list):
        return any(prompt_contains(item, question) for item in prompt)
    if isinstance(prompt, dict):
        return any(prompt_contains(item, question) for item in prompt.values())
    return False


def one_of(value, kind):
    """AISBench wraps per-prediction values in single-element lists; accept both shapes."""
    if isinstance(value, kind):
        return value
    if isinstance(value, list) and len(value) == 1 and isinstance(value[0], kind):
        return value[0]
    return None


def gsm8k_evidence(root, metrics, split):
    acc = [m for m in metrics if m['metric'] == 'accuracy']
    if len(split) != 1319 or len(acc) != 1 or not acc[0]['dataset'].lower().startswith('gsm8k'):
        return None
    path = root / acc[0]['source']
    pred = path.parents[2] / 'predictions' / path.parent.name / (path.stem + '.jsonl')
    if (pred.resolve() != pred or not pred.is_file() or pred.stat().st_size > 128 * 1024 * 1024):
        return None
    result = json.loads(path.read_bytes(), object_pairs_hook=unique_object)
    details = result['details']
    if not isinstance(details, dict) or len(details) != 1319:
        return None
    seen = set()
    correct = 0
    with pred.open('rb') as handle:
        for line in handle:
            row = json.loads(line, object_pairs_hook=unique_object)
            i = row['id']
            if type(i) != int or i in seen or not 0 <= i < 1319 or row.get('error'):
                return None
            seen.add(i)
            detail = details[str(i)]
            ref = split[i]['answer'].rsplit('#### ', 1)[-1].strip().replace(',', '')
            flag = one_of(detail['correct'], bool)
            references = one_of(detail['references'], str)
            if (not isinstance(row['prediction'], str) or not row['prediction'].strip()
                or row['prediction'] != detail['origin_prediction'] or flag is None
                or not prompt_contains(row['origin_prompt'], split[i]['question'])
                or references is None or references.strip().replace(',', '') != ref):
                return None
            extracted = one_of(detail.get('predictions'), str)
            if extracted is None or not extracted.strip():
                return None
            matches = extracted == ref
            if not matches:
                try:
                    matches = abs(float(extracted) - int(ref)) < 1e-6
                except (ValueError, OverflowError):
                    pass
            if matches != flag:
                return None
            correct += int(flag)
    if len(seen) == 1319 and math.isclose(100 * correct / 1319, acc[0]['value'], rel_tol=0, abs_tol=1e-6):
        return dict(expected=1319, valid=1319, correct=correct, source=acc[0]['source'], splitBlob=GSM8K_BLOB)
    return None


def collect(directory, livecodebench=False):
    """Only this invocation's AISBench results/<model>/<dataset>.json files."""
    metrics = []
    if directory.is_symlink() or not directory.is_dir():
        return metrics
    seen = 0
    for base, dirs, files in os.walk(directory, followlinks=False):
        relative = Path(base).relative_to(directory).parts
        if len(relative) > 4:
            dirs[:] = []
            continue
        if len(relative) < 2 or relative[-2] != 'results':
            continue
        dirs[:] = []
        for name in sorted(files):
            if not re.fullmatch(r'[\w.-]{1,160}\.json', name):
                continue
            seen += 1
            if seen > 512:
                return metrics
            path = Path(base, name)
            info = path.lstat()
            if not stat.S_ISREG(info.st_mode) or info.st_size > 32 * 1024 * 1024:
                continue
            try:
                with path.open(encoding='utf-8') as handle:
                    result = json.load(handle)
            except (OSError, UnicodeError, ValueError, RecursionError):
                continue
            if not isinstance(result, dict) or 'error' in result:
                continue
            if livecodebench and path.stem != LCB_ABBR:
                continue
            for key in (('pass@1',) if livecodebench else ('accuracy', 'score', 'exact_match', 'f1')):
                value = result.get(key)
                if type(value) in (float, int) and -1e10 < value < 1e10 and math.isfinite(value):
                    metrics.append(dict(dataset=path.stem, metric=key, value=value, source=path.relative_to(directory.parent).as_posix()))
            if len(metrics) >= 512:
                return metrics[:512]
    return metrics


def lcb_container(image, dataset):
    # A dedicated rootless account and an administrator-reviewed local image are required.
    if (os.geteuid() == 0 or not re.fullmatch(r'[a-z0-9][a-z0-9./:_-]*@sha256:[a-f0-9]{64}', image)
            or not shutil.which('podman') or re.search(r'[:,\n\r]', str(dataset))):
        return None
    try:
        info = subprocess.check_output(['podman', 'info', '--format', '{{.Host.Security.Rootless}} {{.Host.CgroupVersion}}'],
                                       timeout=20, stderr=subprocess.DEVNULL, text=True).strip()
        if info != 'true v2':
            return None
    except (OSError, subprocess.SubprocessError):
        return None
    return ['podman', 'run', '--rm', '--pull=never', '--log-driver=none', '--network=none', '--http-proxy=false',
            '--cap-drop=all', '--security-opt=no-new-privileges', '--read-only', '--read-only-tmpfs=false', '--image-volume=ignore',
            '--pids-limit=128', '--memory=6g', '--memory-swap=6g', '--cpus=4', '--ulimit=fsize=134217728:134217728',
            '--userns=keep-id:uid=10001,gid=10001', '--user=10001:10001', '--tmpfs=/tmp:rw,nosuid,nodev,noexec,size=3g,mode=1777',
            '--env=HOME=/tmp', '--env=HF_HOME=/tmp/hf', '--env=HF_HUB_OFFLINE=1', '--env=HF_DATASETS_OFFLINE=1', '--env=HF_DATASETS_CACHE=/tmp/hf/datasets', '--env=HF_MODULES_CACHE=/tmp/hf/modules',
            '--env=AIS_BENCH_DATASETS_CACHE=/data', '--workdir=/tmp', '--entrypoint=python3',
            '--volume', f'{dataset}:/data/ais_bench/datasets/code_generation_lite:ro']


# No online model config, credentials or writable host bind mounts reach the scorer.
LCB_SCORE = r'''
import json, shutil, subprocess, sys
from pathlib import Path
abbr, dataset, config = sys.argv[1:]
job = Path('/tmp/jobs/run')
pred = job / 'predictions' / abbr / (dataset + '.jsonl')
pred.parent.mkdir(parents=True)
shutil.copyfile('/input.jsonl', pred)
models = Path('/tmp/scorer/models')
models.mkdir(parents=True)
(models / 'dsh_lcb_offline_model.py').write_text(
    'from ais_bench.benchmark.models import VLLMCustomAPIChat\n'
    'models = [dict(type=VLLMCustomAPIChat, attr="service", abbr=' + repr(abbr) + ')]\n', encoding='utf-8')
subprocess.run(['ais_bench', '--config-dir', '/tmp/scorer', '--models', 'dsh_lcb_offline_model',
                '--datasets', config, '--mode', 'eval', '--reuse', 'run', '--work-dir', '/tmp/jobs'],
               stdin=subprocess.DEVNULL, stdout=sys.stderr, check=True)
result = job / 'results' / abbr / (dataset + '.json')
with result.open('rb') as f:
    raw = json.loads(f.read(16 * 1024 * 1024))
print(json.dumps({'pass@1': raw['pass@1']}, allow_nan=False))
'''


def lcb_predictions(output):
    seen = set()
    try:
        found = [p for p in output.glob(f'*/predictions/*/{LCB_ABBR}.jsonl')
                 if p.resolve() == p and p.is_file() and p.stat().st_size <= 128 * 1024 * 1024
                 and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,159}', p.parent.name)]
        if len(found) != 1:
            return None
        with found[0].open('rb') as f:
            for line in f:
                row = json.loads(line, object_pairs_hook=unique_object)
                index = row['id']
                if (type(index) is not int or index in seen or not 0 <= index < LCB_COUNT
                    or row.get('success') is not True or not isinstance(row.get('prediction'), str)
                    or not row['prediction'].strip()):
                    return None
                seen.add(index)
        return found[0] if len(seen) == LCB_COUNT else None
    except (OSError, ValueError, KeyError, TypeError, RecursionError):
        return None


def run_command(command, cwd, log, timeout, env=None, stdout=None):
    process = subprocess.Popen(command, cwd=cwd, stdin=subprocess.DEVNULL, stdout=log if stdout is None else stdout,
                               stderr=subprocess.STDOUT if stdout is None else log, start_new_session=True, env=env)
    try:
        return process.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        os.killpg(process.pid, signal.SIGKILL)
        process.wait()
        return None


def run(args):
    emit({'phase': 'preflight'})
    os.umask(0o077)
    root = Path('/tmp', 'dsh-aisbench-' + args['runId'])
    root.mkdir(mode=0o700, exist_ok=False)
    base = Path('/tmp/poc/bench')
    executable = shutil.which('ais_bench')
    installed = base / '.venv/bin/ais_bench'
    if not executable and installed.is_file() and os.access(installed, os.X_OK):
        # /tmp is shared. Never execute from another user's or writable installation.
        chain = [installed, *[p for p in installed.parents if p not in (Path('/tmp'), Path('/'))]]
        if all(not p.is_symlink() and p.stat().st_uid == os.geteuid() and not (p.stat().st_mode & 0o022) for p in chain):
            executable = str(installed)
    uses_bench = executable and Path(executable).resolve() == installed.resolve()
    cwd = Path(args['cwd'] or (base / 'benchmark' if uses_bench else Path.home()))
    if not executable:
        return {'failure': 'missing-cli'}
    if not cwd.is_dir():
        return {'failure': 'missing-cwd'}
    config = args['datasetConfig']
    lcb = config == 'livecodebench_0_shot_chat_v4_v5_v6'
    env = None
    container = None
    if config == 'aime2026_gen_0_shot_chat_prompt' or lcb:
        data_root = Path(os.environ.get('AIS_BENCH_DATASETS_CACHE') or cwd).resolve()
        env = dict(os.environ, AIS_BENCH_DATASETS_CACHE=str(data_root))
        if lcb:
            data = data_root / 'ais_bench/datasets/code_generation_lite'
            snapshot_root = root / 'lcb-dataset'
            snapshot_data = snapshot_root / 'ais_bench/datasets/code_generation_lite'
            container = lcb_container(args.get('lcbImage', ''), snapshot_data)
            if not container:
                return {'failure': 'lcb-isolation'}
            if not valid_lcb_data(data, snapshot_data):
                return {'failure': 'lcb-data'}
            env.update(AIS_BENCH_DATASETS_CACHE=str(snapshot_root), HF_HOME=str(root / 'hf'), HF_DATASETS_CACHE=str(root / 'hf/datasets'),
                       HF_MODULES_CACHE=str(root / 'hf/modules'), HF_HUB_OFFLINE='1', HF_DATASETS_OFFLINE='1')
        elif not valid_aime2026(data_root / 'ais_bench/datasets/aime2026/aime2026.jsonl'):
            return {'failure': 'aime2026-data'}
    output = root / 'outputs'
    command = [executable, '--models', args['modelConfig'], '--datasets', config,
               '--mode', 'infer' if lcb else 'all', '--dump-eval-details', '--merge-ds', '--work-dir', str(output)]
    with (root / 'aisbench.log').open('xb') as log:
        if lcb:
            # Confirm the actual constrained container can start before sending inference traffic.
            probe = container + ['--timeout=450', args['lcbImage'], '-I', '-c',
                                 'import os, shutil; from ais_bench.benchmark.cli.workers import WORK_FLOW; '
                                 'from ais_bench.benchmark.configs.datasets.livecodebench.'
                                 'livecodebench_0_shot_chat_v4_v5_v6 import LCB_datasets; '
                                 'from ais_bench.benchmark.datasets import LCBCodeGenerationDataset; '
                                 'assert os.geteuid() != 0 and shutil.which("ais_bench"); '
                                 'cfg = LCB_datasets[0]; '
                                 'ds = LCBCodeGenerationDataset.load(cfg["path"], release_version=cfg["release_version"])["test"]; '
                                 'assert cfg["abbr"] == "lcb_code_generation_v4_v5_v6" and len(set(ds["question_id"])) == len(ds) == 443']
            if run_command(probe, cwd, log, 480) != 0:
                return {'failure': 'lcb-isolation'}
        emit({'phase': 'evaluating'})
        code = run_command(command, cwd, log, 12 * 3600 if lcb else 24 * 3600, env=env)
        if code is None:
            return {'failure': 'timeout'}
        if code != 0:
            return {'failure': 'cli-exit', 'code': code}
        if lcb:
            pred = lcb_predictions(output)
            if not pred:
                return {'failure': 'lcb-predictions'}
            # Copy just this run's bounded, inert JSONL; never mount the online run directory.
            snapshot = root / 'lcb-input.jsonl'
            shutil.copyfile(pred, snapshot)
            snapshot.chmod(0o444)
            name = 'dsh-lcb-' + args['runId']
            command = container + ['--name', name, '--timeout', '39600', '--volume', f'{snapshot}:/input.jsonl:ro',
                                   args['lcbImage'], '-I', '-c', LCB_SCORE, pred.parent.name, LCB_ABBR, config]
            result = pred.parents[2] / 'results' / pred.parent.name / (LCB_ABBR + '.json')
            result.parent.mkdir(parents=True, exist_ok=False)
            deadline = time.monotonic() + 11 * 3600
            with subprocess.Popen(command, cwd=cwd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                  stderr=subprocess.DEVNULL, start_new_session=True) as proc:
                raw = bytearray()
                timed_out = False
                try:
                    with selectors.DefaultSelector() as ready:
                        ready.register(proc.stdout, selectors.EVENT_READ)
                        while len(raw) <= 1024:
                            remaining = deadline - time.monotonic()
                            if remaining <= 0 or not ready.select(remaining):
                                raise subprocess.TimeoutExpired(command, 11 * 3600)
                            chunk = os.read(proc.stdout.fileno(), 1025 - len(raw))
                            if not chunk:
                                break
                            raw.extend(chunk)
                    if len(raw) <= 1024:
                        proc.wait(timeout=max(0, deadline - time.monotonic()))
                except subprocess.TimeoutExpired:
                    timed_out = True
                finally:
                    if proc.poll() is None:
                        proc.kill()
                        proc.wait()
                        try:
                            subprocess.run(['podman', 'rm', '--force', name], stdout=log, stderr=log, timeout=60, check=False)
                        except (OSError, subprocess.SubprocessError):
                            pass
                if timed_out:
                    return {'failure': 'timeout'}
                if proc.returncode != 0 or len(raw) > 1024:
                    return {'failure': 'lcb-scoring'}
            try:
                score = json.loads(raw, object_pairs_hook=unique_object)['pass@1']
                if type(score) not in (int, float) or not 0 <= score <= 100:
                    return {'failure': 'lcb-scoring'}
            except (ValueError, TypeError, KeyError):
                return {'failure': 'lcb-scoring'}
            with result.open('x', encoding='utf-8') as f:
                json.dump({'pass@1': score}, f, allow_nan=False)
    emit({'phase': 'collecting'})
    metrics = collect(output, livecodebench=lcb)
    evidence = None
    if config == 'gsm8k_gen_0_shot_cot_chat_prompt':
        try:
            split = verified_split(Path(args.get('gsm8kTest') or cwd / 'ais_bench/datasets/gsm8k/test.jsonl'))
            evidence = gsm8k_evidence(root, metrics, split)
        except (KeyError, ValueError, IndexError, OSError, TypeError, RecursionError):
            pass  # Unsupported/partial evidence is never a completed benchmark.
    return {'metrics': metrics, 'evidence': evidence}


def emit(message):
    print(json.dumps(message, allow_nan=False), flush=True)


if __name__ == '__main__':
    emit({'result': run(json.loads(base64.b64decode(sys.argv[1])))})
