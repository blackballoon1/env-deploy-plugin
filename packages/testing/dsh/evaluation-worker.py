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
AIME2024_SHA256 = '9caf1c9710b8f7c32fe4718c6d5759ad56fdc77c56ccb055ee4bffe87978f507'
AIME2024_PATH = Path('ais_bench/datasets/aime/aime.jsonl')
AIME2024_CONFIG = 'aime2024_gen_0_shot_chat_prompt'
AIME2026_SHA256 = '52822957957a3f577d1e9706c36a66a8108a3f99b6aff424cfb72dff0094a9ee'
AIME2026_CONFIG = 'aime2026_gen_0_shot_chat_prompt'
AIME2026_CONFIG_REVISION = '48cd5261f602f0e7975af6b4e3a2f96a17e8fa9d'
AIME2026_CONFIG_GIT_BLOB = '934f021160e6f2bbb60fd09ddda34ff1eeb0a8d3'
AIME2026_CONFIG_SHA256 = '3273fc1f15759c8ea5d30da94167a6b75f35e28ae6b01e0bf0e47a6f2c757ff8'
AIME2026_CONFIG_PATH = Path('ais_bench/benchmark/configs/datasets/aime2026/aime2026_gen_0_shot_chat_prompt.py')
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

# AISBench/benchmark@48cd5261 configs/datasets/textvqa/textvqa_gen_base64.py, pinned
# by content digest. The val split itself is user-managed, so it is not pinned:
# instead every selected image is verified, bounded and copied into this run's
# private snapshot, and every request is re-checked against that copy.
TEXT_VQA_CONFIG = 'textvqa_gen_base64'
TEXT_VQA_DATASET = 'textvqa'
TEXT_VQA_TEMPLATE_SHA256 = '76e5b0ff06da4a5a531eb636cd370a81e9bb361d198cc7d897817b89ba63e0ef'
TEXT_VQA_PATH = Path('ais_bench/datasets/textvqa/textvqa_json/textvqa_val.jsonl')
TEXT_VQA_ANNOTATIONS = 'textvqa_val_annotations.json'
TEXT_VQA_SUFFIX = ' Answer the question using a single word or phrase.'
TEXT_VQA_MAX_PROMPTS = 32
TEXT_VQA_IMAGE_LIMIT = 4 * 1024 * 1024
TEXT_VQA_SNAPSHOT_LIMIT = 32 * 1024 * 1024
TEXT_VQA_IMAGE_PREFIX = 'data:image/jpeg;base64,'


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
        if hashlib.sha1(b'blob 5013\0' + script, usedforsecurity=False).hexdigest() != 'c71eaf4560b476b6f5c21a5732b10457ce543321':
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
    blob = hashlib.sha1(('blob %d\0' % len(raw)).encode() + raw, usedforsecurity=False).hexdigest()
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
    incorrect = []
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
            if not flag:
                incorrect.append(i)
            correct += int(flag)
    if len(seen) == 1319 and math.isclose(100 * correct / 1319, acc[0]['value'], rel_tol=0, abs_tol=1e-6):
        return dict(expected=1319, valid=1319, correct=correct, incorrectIds=sorted(incorrect), source=acc[0]['source'], splitBlob=GSM8K_BLOB)
    return None


def aime2024_split(raw):
    if hashlib.sha256(raw).hexdigest() != AIME2024_SHA256:
        return {}
    rows = [json.loads(line, object_pairs_hook=unique_object) for line in raw.splitlines()]
    indices = [row['index'] for row in rows]
    if (len(rows) != 30 or any(type(i) is not int for i in indices) or set(indices) != set(range(30))
        or len({row['origin_prompt'] for row in rows}) != 30
        or not all(isinstance(row['origin_prompt'], str) and row['origin_prompt'].strip()
                   and isinstance(row['gold_answer'], str) and re.fullmatch(r'[0-9]{1,3}', row['gold_answer']) for row in rows)):
        return {}
    return dict(zip(indices, rows))


def aime2026_split(raw):
    if len(raw) != 13101 or hashlib.sha256(raw).hexdigest() != AIME2026_SHA256:
        return {}
    try:
        rows=[json.loads(line,object_pairs_hook=unique_object) for line in raw.splitlines()]
        ids=[row['id'] for row in rows]
        if (len(rows)!=30 or any(type(i) is not int for i in ids) or set(ids)!=set(range(1,31))
            or len({row['problem'] for row in rows})!=30
            or not all(isinstance(row['problem'],str) and row['problem'].strip() and type(row['answer']) is int and 0<=row['answer']<=999 for row in rows)):
            return {}
        return {row['id']:row for row in rows}
    except (ValueError,KeyError,TypeError):
        return {}


def aime2026_template(path):
    try:
        if path.resolve()!=path or not stat.S_ISREG(path.lstat().st_mode):return False
        with path.open('rb') as handle:
            info=os.fstat(handle.fileno())
            if not stat.S_ISREG(info.st_mode) or not 0<info.st_size<=65536:return False
            raw=handle.read(65537)
        if len(raw)!=info.st_size or hashlib.sha256(raw).hexdigest()!=AIME2026_CONFIG_SHA256:return False
        digest=subprocess.run(['git','hash-object','--stdin'],input=raw,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,check=False)
        return digest.returncode==0 and digest.stdout.decode().strip()==AIME2026_CONFIG_GIT_BLOB
    except (OSError,ValueError,subprocess.SubprocessError):
        return False


def aime2026_evidence(root,metrics,split):
    acc=[m for m in metrics if m['metric']=='accuracy']
    if len(split)!=30 or len(acc)!=1 or acc[0]['dataset']!='aime2026':return None
    path=root/acc[0]['source']
    pred=path.parents[2]/'predictions'/path.parent.name/(path.stem+'.jsonl')
    if path.resolve()!=path or pred.resolve()!=pred or not pred.is_file() or pred.stat().st_size>128*1024*1024:return None
    try:
        result=json.loads(path.read_bytes(),object_pairs_hook=unique_object);details=result['details']
        if not isinstance(details,dict) or set(details)!={str(i) for i in range(1,31)}:return None
        seen,correct=set(),0
        incorrect = []
        with pred.open('rb') as handle:
            for line in handle:
                row=json.loads(line,object_pairs_hook=unique_object);i=row['id']
                if type(i) is not int or i not in split or i in seen or row.get('success') is not True or row.get('error'):return None
                seen.add(i);detail=details[str(i)];flag=one_of(detail['correct'],bool);ref=str(split[i]['answer'])
                if (not isinstance(row.get('prediction'),str) or not row['prediction'].strip() or row['prediction']!=detail.get('origin_prediction') or flag is None
                    or str(row.get('gold'))!=ref or one_of(detail.get('references'),str)!=ref
                    or not prompt_contains(row.get('origin_prompt',''),split[i]['problem'])):return None
                if not flag:
                    incorrect.append(i)
                correct+=int(flag)
        if len(seen)==30 and math.isclose(100*correct/30,acc[0]['value'],rel_tol=0,abs_tol=1e-6):
            return dict(expected=30,valid=30,correct=correct,incorrectIds=sorted(incorrect),source=acc[0]['source'],splitSha256=AIME2026_SHA256,datasetConfig=AIME2026_CONFIG,configRevision=AIME2026_CONFIG_REVISION)
    except (OSError,ValueError,KeyError,TypeError):return None
    return None


def aime2024_evidence(root, metrics, split):
    # Use the recorded AISBench evaluator decisions (including wrong/truncated answers),
    # not an alternative scoring policy. Bind every decision to its prediction and reference.
    acc = [m for m in metrics if m['metric'] == 'accuracy']
    if len(split) != 30 or len(acc) != 1 or acc[0]['dataset'] != 'aime2024':
        return None
    path = root / acc[0]['source']
    pred = path.parents[2] / 'predictions' / path.parent.name / (path.stem + '.jsonl')
    if path.resolve() != path or pred.resolve() != pred or not pred.is_file() or pred.stat().st_size > 128 * 1024 * 1024:
        return None
    result = json.loads(path.read_bytes(), object_pairs_hook=unique_object)
    details = result['details']
    if not isinstance(details, dict) or set(details) != {str(i) for i in split}:
        return None
    seen, correct = set(), 0
    incorrect = []
    with pred.open('rb') as handle:
        for line in handle:
            row = json.loads(line, object_pairs_hook=unique_object)
            i = row['id']
            if type(i) is not int or i not in split or i in seen or row.get('success') is not True or row.get('error'):
                return None
            seen.add(i)
            detail = details[str(i)]
            flag = one_of(detail['correct'], bool)
            ref = split[i]['gold_answer']
            if (not isinstance(row['prediction'], str) or not row['prediction'].strip()
                or row['prediction'] != detail['origin_prediction'] or flag is None
                or row['gold'] != ref or one_of(detail['references'], str) != ref
                or not prompt_contains(row['origin_prompt'], split[i]['origin_prompt'])):
                return None
            if not flag:
                incorrect.append(i)
            correct += int(flag)
    if len(seen) == 30 and math.isclose(100 * correct / 30, acc[0]['value'], rel_tol=0, abs_tol=1e-6):
        return dict(expected=30, valid=30, correct=correct, incorrectIds=sorted(incorrect), source=acc[0]['source'], splitSha256=AIME2024_SHA256)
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


def aime2024_result(root, metrics, cwd, raw=None):
    try:
        if raw is None:
            data_root = Path(os.environ.get('AIS_BENCH_DATASETS_CACHE') or cwd).resolve()
            raw = read_fixed_file(data_root / AIME2024_PATH, 12963)
        return aime2024_evidence(root, metrics, aime2024_split(raw))
    except (OSError, ValueError, KeyError, TypeError, IndexError, RecursionError):
        return None


# AISBench/benchmark@48cd5261: configs, CLI fill_test_range_use_num_prompts,
# DefaultPerfSummarizer and BasePerfMetricCalculator. Unknown schemas fail closed.
PERF_DATA = {
    'gsm8k_gen_0_shot_cot_chat_prompt': ('gsm8k', 'gsm8k_gen_0_shot_cot_str_perf', 1319,
        'd593af85adfd133189b15b40eb2633889a6f3dc99c0d6edaeb29d51b8cb1d9ba'),
    AIME2024_CONFIG: ('aime2024', AIME2024_CONFIG, 30,
        'f0b16899bdfac9247f17f6f30f15e2b17efed4ff21a36642f9cda09e4d3a4033'),
    TEXT_VQA_CONFIG: (TEXT_VQA_DATASET, TEXT_VQA_CONFIG, TEXT_VQA_MAX_PROMPTS, TEXT_VQA_TEMPLATE_SHA256),
}
PERF_SUMMARY = '''from ais_bench.benchmark.summarizers import DefaultPerfSummarizer
from ais_bench.benchmark.calculators import DefaultPerfMetricCalculator
summarizer = dict(attr='performance', type=DefaultPerfSummarizer,
    calculator=dict(type=DefaultPerfMetricCalculator, stats_list=['Median','P95']))
'''


def checked_path(path, limit):
    info = path.lstat()
    if path.resolve() != path or not stat.S_ISREG(info.st_mode) or info.st_size > limit:
        raise ValueError('unexpected artifact')
    return path


def perf_model(raw, concurrency, abbr, chat_only=False):
    # Treat even the admin-allowlisted config as data. Never import/run it. Only
    # permit the literal shape used by upstream vllm_api_{general,stream}_chat.
    # TextVQA carries a text part and an image part in one chat message, so a
    # non-chat completion model can never satisfy it.
    import ast
    api_types = {'VLLMCustomAPIChat'} if chat_only else {'VLLMCustomAPIChat', 'VLLMCustomAPI'}
    allowed = {'ais_bench.benchmark.models': api_types,
               'ais_bench.benchmark.utils.postprocess.model_postprocessors': {'extract_non_reasoning_content'}}
    imports, model = set(), None
    for node in ast.parse(raw.decode('utf-8') if isinstance(raw, bytes) else raw).body:
        if isinstance(node, ast.ImportFrom) and not node.level and node.module in allowed:
            for alias in node.names:
                if alias.asname or alias.name not in allowed[node.module]:
                    raise ValueError('unsupported import')
                imports.add(alias.name)
        elif (isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name)
              and node.targets[0].id == 'models' and model is None and isinstance(node.value, ast.List)
              and len(node.value.elts) == 1):
            model = node.value.elts[0]
        else:
            raise ValueError('not a static model config')

    def fields(expr):
        if not (isinstance(expr, ast.Call) and isinstance(expr.func, ast.Name) and expr.func.id == 'dict' and not expr.args):
            raise ValueError('expected static dict')
        if not all(kw.arg for kw in expr.keywords):
            reject()
        return unique_object([(kw.arg, kw.value) for kw in expr.keywords])

    def reject():
        raise ValueError('unsupported model config')

    spec = fields(model)
    kind = spec.pop('type', None)
    if not isinstance(kind, ast.Name) or kind.id not in api_types & imports:
        reject()
    if 'pred_postprocessor' in spec:
        post = fields(spec.pop('pred_postprocessor'))
        if (set(post) != {'type'} or not isinstance(post['type'], ast.Name) or post['type'].id != 'extract_non_reasoning_content'
            or post['type'].id not in imports):
            reject()
    allowed_fields = {'attr','abbr','path','model','stream','request_rate','use_timestamp','retry','api_key',
                      'host_ip','host_port','url','max_out_len','batch_size','trust_remote_code','generation_kwargs'}
    if set(spec) - allowed_fields:
        reject()
    kwargs = fields(spec.pop('generation_kwargs')) if 'generation_kwargs' in spec else {}
    if set(kwargs) - {'temperature','top_p','top_k','ignore_eos','seed','repetition_penalty','presence_penalty','frequency_penalty'}:
        reject()
    def literal(node):
        value = ast.literal_eval(node)
        if type(value) not in (str, int, float, bool):
            reject()
        return value
    data = {k: literal(v) for k,v in spec.items()}
    if data.get('attr') != 'service' or data.get('trust_remote_code', False) is not False:
        reject()
    # The performance summarizer loads the tokenizer to count tokens. Fail before
    # sending traffic when the trusted config cannot supply a readable one.
    tokenizer = data.get('path')
    if not tokenizer or not Path(tokenizer).is_absolute() or not Path(tokenizer).is_dir():
        reject()
    if not any((Path(tokenizer) / name).is_file() for name in ('tokenizer.json', 'tokenizer_config.json', 'vocab.json')):
        reject()
    data.update(abbr=abbr, stream=True, batch_size=concurrency, retry=1, request_rate=0,
                use_timestamp=False, trust_remote_code=False, generation_kwargs={k:literal(v) for k,v in kwargs.items()})
    return ('from ais_bench.benchmark.models import ' + kind.id + '\nmodels = [dict(type=' + kind.id + ','
            + ','.join(k + '=' + repr(v) for k,v in data.items()) + ')]\n')


def bounded_bytes(path, limit):
    if path.resolve() != path:
        raise ValueError('unexpected file')
    with path.open('rb') as handle:
        info = os.fstat(handle.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > limit:
            raise ValueError('unexpected file')
        data = handle.read(limit + 1)
    if len(data) != info.st_size:
        raise ValueError('unexpected file')
    return data


def textvqa_question_id(value):
    if type(value) is int:
        return 0 <= value < 10 ** 12
    return isinstance(value, str) and re.fullmatch(r'[0-9A-Za-z_-]{1,64}', value) is not None


def textvqa_rows(source, n):
    # Structural checks only: the val split is user-managed, so its digest is not
    # pinned. The image bytes are what must be real, bounded and verified below.
    if not 1 <= n <= TEXT_VQA_MAX_PROMPTS:
        raise ValueError('unsupported sample count')
    raw = bounded_bytes(source, 16 * 1024 * 1024).replace(b'\r\n', b'\n')
    lines = raw.splitlines()
    if len(lines) < n:
        raise ValueError('missing rows')
    rows, seen = [], set()
    for line in lines[:n]:
        row = json.loads(line, object_pairs_hook=unique_object)
        if not isinstance(row, dict):
            raise ValueError('unexpected row')
        qid, question, image = row.get('question_id'), row.get('question'), row.get('image')
        if (not textvqa_question_id(qid) or qid in seen or not isinstance(question, str)
            or not question.strip() or len(question) > 2048
            or not isinstance(image, str) or not image or len(image) > 4096):
            raise ValueError('unexpected row')
        seen.add(qid)
        rows.append(row)
    return rows


def textvqa_answers(directory, wanted):
    # Official annotations carry [{"answer_id":0,"answer":"...","answer_confidence":"yes"}],
    # not bare strings, and a few official answers are blank. Performance does not score,
    # so only the answers of the selected rows are checked, and blank text is accepted.
    raw = bounded_bytes(directory / TEXT_VQA_ANNOTATIONS, 16 * 1024 * 1024)
    document = json.loads(raw, object_pairs_hook=unique_object)
    items = document.get('annotations') if isinstance(document, dict) else None
    if not isinstance(items, list) or len(items) > 20000:
        raise ValueError('unexpected annotations')
    selected, answers = set(wanted), {}
    for item in items:
        if not isinstance(item, dict):
            continue  # Rows outside this batch never decide whether the batch is usable.
        qid = item.get('question_id')
        if not textvqa_question_id(qid) or qid not in selected:
            continue
        values = item.get('answers')
        if not isinstance(values, list) or len(values) > 64 or qid in answers:
            raise ValueError('unexpected annotations')
        for value in values:
            text = value.get('answer') if isinstance(value, dict) else value
            if not isinstance(text, str) or len(text) > 200:
                raise ValueError('unexpected annotations')
        answers[qid] = values
    return {qid: answers[qid] for qid in wanted if qid in answers}


def textvqa_image_source(value, dataset_root):
    """Resolve an official row's image reference to a file under train_images/.

    Official exports use a path relative to the tool root, e.g.
    data/textvqa/train_images/003a8ae2ef43b901.jpg; only the file name is used and
    it is re-rooted at <dataset_root>/train_images. Absolute paths are still
    accepted when they already point inside the data set. Traversal is rejected.
    """
    if not isinstance(value, str) or not value or len(value) > 4096:
        raise ValueError('unexpected image path')
    reference = Path(value)
    if '..' in reference.parts:
        raise ValueError('unexpected image path')
    if reference.is_absolute():
        if dataset_root not in reference.parents:
            raise ValueError('unexpected image path')
        return reference
    return dataset_root / 'train_images' / reference.name


def textvqa_image(source, limit):
    # Never block on a FIFO or follow a link: a non-regular target is rejected by
    # lstat before open, and O_NOFOLLOW plus a second fstat close the race.
    if source.resolve() != source:
        raise ValueError('unexpected image path')
    info = source.lstat()
    if not stat.S_ISREG(info.st_mode) or not 4 <= info.st_size <= limit:
        raise ValueError('unexpected image size')
    try:
        descriptor = os.open(source, os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0))
    except OSError as error:
        raise ValueError('unexpected image') from error
    try:
        info = os.fstat(descriptor)
        if not stat.S_ISREG(info.st_mode) or not 4 <= info.st_size <= limit:
            raise ValueError('unexpected image size')
        data = b''
        while len(data) <= info.st_size:
            block = os.read(descriptor, min(1024 * 1024, info.st_size + 1 - len(data)))
            if not block:
                break
            data += block
    finally:
        os.close(descriptor)
    if len(data) != info.st_size or not data.startswith(b'\xff\xd8\xff'):
        raise ValueError('unexpected image content')
    return data


def textvqa_snapshot(source, n, snapshot):
    """Copy the first n TextVQA rows and their real JPEG images into a private,
    bounded data root the loader can open, rewriting each image path to the copy.
    """
    if not 1 <= n <= TEXT_VQA_MAX_PROMPTS:
        raise ValueError('unsupported sample count')
    directory = source.parent
    dataset_root = directory.parent
    if (source.resolve() != source or directory.resolve() != directory
        or dataset_root.resolve() != dataset_root or not directory.is_dir() or not dataset_root.is_dir()):
        raise ValueError('unexpected dataset layout')
    rows = textvqa_rows(source, n)
    answers = textvqa_answers(directory, [row['question_id'] for row in rows])
    if len(answers) != len(rows):
        raise ValueError('missing annotations')
    images, payloads, total = [], [], 0
    for row in rows:
        data = textvqa_image(textvqa_image_source(row['image'], dataset_root), TEXT_VQA_IMAGE_LIMIT)
        total += len(data)
        if total > TEXT_VQA_SNAPSHOT_LIMIT:
            raise ValueError('oversized image snapshot')
        images.append(dict(sha256=hashlib.sha256(data).hexdigest(), size=len(data)))
        payloads.append(data)
    images_dir = snapshot / 'images'
    images_dir.mkdir(parents=True)
    paths = []
    for image, data in zip(images, payloads):
        destination = images_dir / (image['sha256'] + '.jpg')
        if not destination.exists():
            destination.write_bytes(data)
        paths.append(str(destination.resolve()))
    target = snapshot / TEXT_VQA_PATH
    target.parent.mkdir(parents=True, exist_ok=True)
    copied = []
    for row, path in zip(rows, paths):
        entry = dict(row)
        entry['image'] = path
        copied.append(entry)
    target.write_bytes(b'\n'.join(
        json.dumps(entry, ensure_ascii=False, allow_nan=False).encode('utf-8') for entry in copied) + b'\n')
    target.with_name(TEXT_VQA_ANNOTATIONS).write_bytes(json.dumps(
        {'annotations': [dict(question_id=row['question_id'], answers=answers[row['question_id']]) for row in rows]},
        ensure_ascii=False, allow_nan=False).encode('utf-8'))
    return snapshot, [row['question'] for row in rows], images


def perf_snapshot(args, cwd, root, dataset, n):
    base = Path(os.environ.get('AIS_BENCH_DATASETS_CACHE') or cwd).resolve()
    snapshot = root / 'data'
    if dataset == TEXT_VQA_DATASET:
        return textvqa_snapshot(base / TEXT_VQA_PATH, n, snapshot)
    if dataset == 'aime2024':
        raw = read_fixed_file(checked_path(base / AIME2024_PATH, 12963), 12963)
        if not aime2024_split(raw):
            raise ValueError('unverified split')
        rows = raw.splitlines()[:n]
        target = snapshot / AIME2024_PATH
        questions = [json.loads(line)['origin_prompt'] for line in rows]
    else:
        source = Path(args.get('gsm8kTest') or base / 'ais_bench/datasets/gsm8k/test.jsonl')
        target = snapshot / 'ais_bench/datasets/gsm8k/test.jsonl'
        for file, digest in [(source.with_name('train.jsonl'), '7d97154b91aef28d01c3301741c81ce90039a4b1'), (source, GSM8K_BLOB)]:
            raw = checked_path(file, 5*1024*1024).read_bytes().replace(b'\r\n', b'\n')
            if hashlib.sha1(('blob %d\0' % len(raw)).encode() + raw, usedforsecurity=False).hexdigest() != digest:
                raise ValueError('unverified split')
            if digest != GSM8K_BLOB:
                target.parent.mkdir(parents=True)
                target.with_name('train.jsonl').write_bytes(raw)
        rows = raw.splitlines()[:n]
        questions = [json.loads(line)['question'] for line in rows]
    if len(questions) != n:
        raise ValueError('missing rows')
    target.parent.mkdir(parents=True, exist_ok=True)
    # Physical cap as well as CLI cap: never let an ignored --num-prompts
    # expand a small request into a full data-set run.
    target.write_bytes(b'\n'.join(rows) + b'\n')
    return snapshot, questions, None


def textvqa_prompt(prompt, question, image):
    """One chat message whose two parts are exactly this question and this image.

    Upstream vllm_custom_api_chat.py records output.input = messages and
    MMPromptTemplate emits a standard content list ({'type':'text'} and
    {'type':'image_url'} with a data: URI). Anything else is not this sample.
    """
    if not (isinstance(image, dict) and set(image) == {'sha256', 'size'}
            and isinstance(image['sha256'], str) and re.fullmatch(r'[a-f0-9]{64}', image['sha256'])
            and type(image['size']) is int and 0 < image['size'] <= TEXT_VQA_IMAGE_LIMIT):
        return False
    if not (isinstance(prompt, list) and len(prompt) == 1 and isinstance(prompt[0], dict)):
        return False
    message = prompt[0]
    if set(message) - {'role', 'content', 'prompt_mm'} or 'role' not in message or 'content' not in message:
        return False
    if message['role'] not in ('user', 'HUMAN'):
        return False
    content = message['content']
    if not isinstance(content, list) or len(content) != 2:
        return False
    text_part = image_part = None
    for part in content:
        if not isinstance(part, dict):
            return False
        kind = part.get('type')
        if kind == 'text' and text_part is None and set(part) == {'type', 'text'}:
            text_part = part
        elif kind == 'image_url' and image_part is None and set(part) == {'type', 'image_url'}:
            image_part = part
        else:
            return False
    if text_part is None or image_part is None:
        return False
    if text_part['text'] != question + TEXT_VQA_SUFFIX:
        return False
    url = image_part['image_url']
    if not (isinstance(url, dict) and set(url) == {'url'} and isinstance(url['url'], str)):
        return False
    if not url['url'].startswith(TEXT_VQA_IMAGE_PREFIX):
        return False
    if len(url['url']) != len(TEXT_VQA_IMAGE_PREFIX) + 4 * ((image['size'] + 2) // 3):
        return False
    payload = url['url'][len(TEXT_VQA_IMAGE_PREFIX):]
    try:
        raw = base64.b64decode(payload, validate=True)
    except ValueError:
        return False
    return (len(raw) == image['size'] and hashlib.sha256(raw).hexdigest() == image['sha256']
            and base64.b64encode(raw).decode('ascii') == payload)


def detail_prompt(prompt, dataset, question, image):
    return textvqa_prompt(prompt, question, image) if dataset == TEXT_VQA_DATASET else prompt_contains(prompt, question)


def perf_result(root, abbr, dataset, load, questions, images=None):
    import csv, io
    n, concurrency = load['numPrompts'], load['concurrency']
    if dataset == TEXT_VQA_DATASET and (not isinstance(images, list) or len(images) != n):
        raise ValueError('missing image evidence')
    files = list((root / 'outputs').glob('*/performances/*/' + dataset + '.json'))
    if len(files) != 1 or files[0].parent.name != abbr or files[0].stem != dataset:
        raise ValueError('ambiguous summary')
    common = checked_path(files[0], 256*1024)
    summary = json.loads(common.read_bytes(), object_pairs_hook=unique_object)
    def total(key):
        row = summary[key]
        if not isinstance(row, dict) or set(row) != {'total'}:
            raise ValueError('unsupported stage')
        return row['total']
    for key, expected in [('Total Requests',n), ('Success Requests',n), ('Failed Requests',0), ('Max Concurrency',concurrency)]:
        v = total(key)
        if type(v) is not int or v != expected:
            raise ValueError('load mismatch')
    details = checked_path(common.with_name(dataset + '_details.jsonl'), 128*1024*1024)
    seen = set()
    with details.open('rb') as f:
        for line in f:
            row = json.loads(line, object_pairs_hook=unique_object)
            i = row['id']
            if (type(i) is not int or not 0 <= i < n or i in seen or row.get('data_abbr') != dataset
                or row.get('success') is not True or row.get('error_info') or not isinstance(row.get('prediction'),str)
                or not row['prediction'].strip()
                or not detail_prompt(row['input'], dataset, questions[i], images[i] if images else None)):
                raise ValueError('invalid detail')
            seen.add(i)
    if len(seen) != n:
        raise ValueError('missing evidence')
    metrics = []
    def metric(name, raw, unit, path):
        if not isinstance(raw,str) or not re.fullmatch(r'(?:[0-9]+(?:\.[0-9]+)?)(?:[eE][+-]?[0-9]+)? ' + re.escape(unit), raw):
            raise ValueError('invalid metric or unit')
        value = float(raw.split()[0])
        if not math.isfinite(value):
            raise ValueError('nonfinite metric')
        metrics.append(dict(metric=name,value=value,unit=unit,source=path.relative_to(root).as_posix(),dataset=dataset))
    metric('output_throughput',total('Output Token Throughput'),'token/s',common)
    metric('request_throughput',total('Request Throughput'),'req/s',common)
    stats = checked_path(common.with_suffix('.csv'),256*1024)
    reader = csv.DictReader(io.StringIO(stats.read_text(encoding='utf-8')), strict=True)
    if reader.fieldnames != ['Performance Parameters','Stage','Median','P95','N']:
        raise ValueError('unknown CSV')
    latency = {}
    for row in reader:
        name = row['Performance Parameters']
        if name not in ('TTFT','E2EL'):
            continue
        if None in row or row['Stage'] != 'total' or row['N'] != str(n) or name in latency:
            raise ValueError('invalid CSV row')
        latency[name] = row
    for name, key in [('TTFT','ttft'),('E2EL','e2e')]:
        metric(key+'_p50',latency[name]['Median'],'ms',stats)
        metric(key+'_p95',latency[name]['P95'],'ms',stats)
        if metrics[-1]['value'] < metrics[-2]['value']:
            raise ValueError('invalid quantiles')
    return {'metrics':metrics,'performanceEvidence':dict(concurrency=concurrency,numPrompts=n,successful=n,failed=0,
            source=common.relative_to(root).as_posix(),details=details.relative_to(root).as_posix())}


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


def performance_run(args, executable, cwd, root):
    errors = (ValueError, OSError, TypeError, KeyError, IndexError, RecursionError, SyntaxError, OverflowError)
    try:
        dataset, config, size, digest = PERF_DATA[args['datasetConfig']]
        load = args['performance']
        if not isinstance(load,dict) or set(load) != {'concurrency','numPrompts'}:
            raise ValueError('invalid load')
        c,n = load['concurrency'],load['numPrompts']
        if type(c) is not int or type(n) is not int or not 1 <= c <= 64 or not c <= n <= size:
            raise ValueError('invalid load')
        configs = cwd / 'ais_bench/benchmark/configs'
        prefix = 'dsh_perf_' + args['runId'].replace('-','')
        model = perf_model(model_bytes(cwd, args['modelConfig']), c, prefix,
                           chat_only=dataset == TEXT_VQA_DATASET)
        template = checked_path(configs/'datasets'/dataset/(config+'.py'),64*1024).read_bytes().replace(b'\r\n',b'\n')
        if hashlib.sha256(template).hexdigest() != digest:
            raise ValueError('unreviewed dataset config')
        private = root/'configs'
        for folder, text in [('datasets',template),('models',model.encode()),('summarizers',PERF_SUMMARY.encode())]:
            dest = private/folder/(prefix+'_'+folder+'.py')
            dest.parent.mkdir(parents=True)
            dest.write_bytes(text)
    except ModelConfigError as error:
        return {'failure':str(error)}
    except errors:
        return {'failure':'performance-config'}
    try:
        snapshot, questions, images = perf_snapshot(args,cwd,root,dataset,n)
    except errors:
        return {'failure':'performance-data'}
    command = [executable,'--config-dir',str(private),'--models',prefix+'_models','--datasets',prefix+'_datasets',
               '--summarizer',prefix+'_summarizers','--mode','perf','--num-prompts',str(n),'--num-warmups','0',
               '--work-dir',str(root/'outputs')]
    env = dict(os.environ,AIS_BENCH_DATASETS_CACHE=str(snapshot),HF_HUB_OFFLINE='1',HF_DATASETS_OFFLINE='1')
    with (root/'aisbench.log').open('xb') as log:
        emit({'phase':'evaluating'})
        code = run_command(command,cwd,log,24*3600,env=env)
    if code is None:
        return {'failure':'timeout'}
    if code != 0:
        return {'failure':'cli-exit','code':code}
    emit({'phase':'collecting'})
    import csv
    try:
        return perf_result(root,prefix,dataset,load,questions,images)
    except errors + (csv.Error,):
        return {'failure':'performance-result'}


def run(args):
    os.umask(0o077)
    if not re.fullmatch(r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}', args['runId']):
        raise ValueError('invalid run ID')
    if args.get('datasetConfig') == TEXT_VQA_CONFIG and 'performance' not in args:
        # TextVQA is performance-only in this plugin. The accuracy path would stream
        # the whole val split with unbounded image bytes instead of a bounded batch.
        return {'failure': 'performance-config'}
    root = Path('/tmp', 'dsh-aisbench-' + args['runId'])
    base = Path('/tmp/poc/bench')
    installed = base / '.venv/bin/ais_bench'
    executable = shutil.which('ais_bench')
    if args.get('verifyExisting') is True:
        # Evidence-only path: no subprocess, no configuration import and no remote writes.
        if args['datasetConfig'] != AIME2024_CONFIG or root.resolve() != root:
            return {'metrics': [], 'evidence': None}
        info = root.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid() or (info.st_mode & 0o077):
            return {'metrics': [], 'evidence': None}
        cwd = Path(args['cwd'] or (base / 'benchmark' if not executable or Path(executable).resolve() == installed.resolve() else Path.home()))
        metrics = collect(root / 'outputs')
        return {'metrics': metrics, 'evidence': aime2024_result(root, metrics, cwd)}
    emit({'phase': 'preflight'})
    root.mkdir(mode=0o700, exist_ok=False)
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
    if 'performance' in args:
        return performance_run(args, executable, cwd, root)
    config = args['datasetConfig']
    lcb = config == 'livecodebench_0_shot_chat_v4_v5_v6'
    env = None
    container = None
    aime2024_raw = None
    if config == AIME2026_CONFIG:
        try:
            data_root=Path(os.environ.get('AIS_BENCH_DATASETS_CACHE') or cwd).resolve()
            aime2026_raw=read_fixed_file(data_root/'ais_bench/datasets/aime2026/aime2026.jsonl',13101)
            if not aime2026_split(aime2026_raw):return {'failure':'aime2026-data'}
            aime2026_pinned_template=aime2026_template(cwd/AIME2026_CONFIG_PATH)  # unpinned installed configs may execute, but cannot earn automatic POC coverage
        except (OSError,ValueError,KeyError,TypeError,RecursionError):return {'failure':'aime2026-data'}
        snapshot=root/'aime2026-dataset';data=snapshot/'ais_bench/datasets/aime2026/aime2026.jsonl';data.parent.mkdir(parents=True);data.write_bytes(aime2026_raw)
        env=dict(os.environ,AIS_BENCH_DATASETS_CACHE=str(snapshot))
    elif config == AIME2024_CONFIG:
        try:
            data_root = Path(os.environ.get('AIS_BENCH_DATASETS_CACHE') or cwd).resolve()
            aime2024_raw = read_fixed_file(data_root / AIME2024_PATH, 12963)
            if not aime2024_split(aime2024_raw):
                return {'failure': 'aime2024-data'}
        except (OSError, ValueError, KeyError, TypeError, RecursionError):
            return {'failure': 'aime2024-data'}
        snapshot = root / 'aime2024-dataset'
        data = snapshot / AIME2024_PATH
        data.parent.mkdir(parents=True)
        data.write_bytes(aime2024_raw)
        env = dict(os.environ, AIS_BENCH_DATASETS_CACHE=str(snapshot))
    elif lcb:
        data_root = Path(os.environ.get('AIS_BENCH_DATASETS_CACHE') or cwd).resolve()
        env = dict(os.environ, AIS_BENCH_DATASETS_CACHE=str(data_root))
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
    if config == AIME2026_CONFIG:
        try:
            if aime2026_pinned_template:
                evidence=aime2026_evidence(root,metrics,aime2026_split(read_fixed_file(root/'aime2026-dataset/ais_bench/datasets/aime2026/aime2026.jsonl',13101)))
        except (OSError,ValueError,KeyError,TypeError,RecursionError):
            pass
    elif config == AIME2024_CONFIG:
        evidence = aime2024_result(root, metrics, cwd, aime2024_raw)
    elif config == 'gsm8k_gen_0_shot_cot_chat_prompt':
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
