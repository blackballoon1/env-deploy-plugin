"""Trusted Linux worker. The sole argument is data, never Python or shell code."""
import base64
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import signal
import stat
import subprocess
import sys


# https://api.github.com/repos/openai/grade-school-math/contents/grade_school_math/data/test.jsonl
GSM8K_BLOB = 'e4c2ff4942b9a78bd74f04141224c11e28d12dc9'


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


def collect(directory):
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
            for key in ('accuracy', 'score', 'exact_match', 'f1'):
                value = result.get(key)
                if type(value) in (float, int) and -1e10 < value < 1e10 and math.isfinite(value):
                    metrics.append(dict(dataset=path.stem, metric=key, value=value, source=path.relative_to(directory.parent).as_posix()))
            if len(metrics) >= 512:
                return metrics[:512]
    return metrics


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
    cwd = Path(args['cwd'] or (base / 'benchmark' if executable == str(installed) else Path.home()))
    if not executable:
        return {'failure': 'missing-cli'}
    if not cwd.is_dir():
        return {'failure': 'missing-cwd'}
    output = root / 'outputs'
    # No shell, no user-controlled switches, and no arbitrary config paths.
    command = [executable, '--models', args['modelConfig'], '--datasets', args['datasetConfig'],
               '--mode', 'all', '--dump-eval-details', '--merge-ds', '--work-dir', str(output)]
    with (root / 'aisbench.log').open('xb') as log:
        process = subprocess.Popen(command, cwd=cwd, stdin=subprocess.DEVNULL, stdout=log,
                                   stderr=subprocess.STDOUT, start_new_session=True)
        emit({'phase': 'evaluating'})
        try:
            code = process.wait(timeout=24 * 3600)
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGKILL)
            process.wait()
            return {'failure': 'timeout'}
    if code != 0:
        return {'failure': 'cli-exit', 'code': code}
    emit({'phase': 'collecting'})
    metrics = collect(output)
    evidence = None
    if args['datasetConfig'] == 'gsm8k_gen_0_shot_cot_chat_prompt':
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
