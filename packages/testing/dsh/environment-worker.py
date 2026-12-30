"""Read-only probe. Run with -I -B -S: no site hooks, CLI, model imports or HTTP."""
import ast
import base64
import hashlib
from itertools import islice
import json
import os
from pathlib import Path
import re
import shutil
import stat
import sys
from urllib.parse import urlsplit


def linked(path):
    return path.is_symlink() or (hasattr(path, 'is_junction') and path.is_junction())


def direct(path):
    return (path.is_absolute() and '..' not in path.parts
            and not any(linked(p) for p in reversed(path.parents)))


def regular(path):
    try:
        if not direct(path):
            return False
        info = path.lstat()
        return stat.S_ISREG(info.st_mode) and info.st_size > 0 and os.access(path, os.R_OK)
    except OSError:
        return False


def small_file(path, limit):
    if not regular(path) or path.lstat().st_size > limit:
        raise ValueError('not a small file')
    flags = getattr(os, 'O_NONBLOCK', 0) | getattr(os, 'O_NOFOLLOW', 0)
    with open(path, 'rb', opener=lambda name, mode: os.open(name, flags | mode)) as src:
        info = os.fstat(src.fileno())
        if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= limit:
            raise ValueError('not a small file')
        data = src.read(limit + 1)
    if len(data) != info.st_size:
        raise ValueError('changed file')
    return data


def distributions(names, executable=None):
    # Do not invoke a CLI (not even --version) or follow an untrusted shebang.
    # -S may hide a venv from sys.prefix. Look for adjacent metadata explicitly.
    prefix = Path(executable or sys.executable).absolute().parent.parent
    if executable:
        roots = [root for lib in ('lib', 'lib64') for root in (prefix / lib).glob('python3.*')]
    else:
        if not (prefix / 'pyvenv.cfg').is_file():
            prefix = Path(sys.prefix)
        roots = [prefix / lib / ('python%d.%d' % sys.version_info[:2]) for lib in ('lib', 'lib64')]
    versions = {name: set() for name in names}
    for root in roots:
        for site in ('site-packages', 'dist-packages'):
            for entry in (root / site).glob('*.dist-info'):
                name = entry.name.partition('-')[0].lower()
                if name not in versions:
                    continue
                try:
                    header = small_file(entry / 'METADATA', 1048576).decode('utf8').replace('\r\n','\n').partition('\n\n')[0]
                except (OSError, ValueError):
                    continue
                package = re.findall(r'^Name: ([\w.-]+)$', header, re.M)
                value = re.findall(r'^Version: (.+)$', header, re.M)
                if len(package) == len(value) == 1 and re.sub(r'[-_.]+', '_', package[0].lower()) == name and re.fullmatch(
                        r'\d+(?:\.\d+){1,3}(?:(?:a|b|rc|\.post|\.dev)\d+)?(?:\+cpu)?', value[0]):
                    versions[name].add(value[0])
    return {name: found.pop() if len(found) == 1 else None for name, found in versions.items()}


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


def probe_model(cwd, model, result):
    if not model:
        return None
    try:
        return model_bytes(cwd, model)
    except ModelConfigError as error:
        result['modelIssue'] = str(error)
        return None


def tokenizer(data):
    if not data:
        return None
    try:
        tree = ast.parse(data.decode('utf8'))
        paths = [k.value for node in tree.body if isinstance(node, ast.Assign)
                 and len(node.targets) == 1 and getattr(node.targets[0], 'id', '') == 'models'
                 and isinstance(node.value, ast.List) and len(node.value.elts) == 1
                 and isinstance(node.value.elts[0], ast.Call)
                 for k in node.value.elts[0].keywords if k.arg == 'path']
        if len(paths) == 1 and isinstance(paths[0], ast.Constant) and isinstance(paths[0].value, str):
            directory = Path(paths[0].value)
            return directory.is_absolute() and regular(directory / 'tokenizer.json')
    except (OSError, ValueError, SyntaxError, RecursionError):
        pass
    return None


def mapping(cwd, model):
    def unique(entries):
        if len(entries) != len(dict(entries)):
            raise ValueError('duplicate')
        return dict(entries)
    if not model:
        return None
    if not cwd:
        return False
    try:
        entry = json.loads(small_file(cwd / 'evalscope-models.json', 1048576).decode('utf8'), object_pairs_hook=unique)[model]
        url = entry['url']
        return bool(set(entry) == {'model', 'url'} and re.fullmatch(r'/?[A-Za-z0-9][A-Za-z0-9_./:+-]{0,199}', entry['model'])
                    and re.fullmatch(r'https?://(?:[a-zA-Z0-9.-]+|\[[a-fA-F0-9:]+\])(?::[0-9]{1,5})?/v1/chat/completions', url)
                    and urlsplit(url).hostname and urlsplit(url).port != 0)
    except (OSError, KeyError, TypeError, ValueError, RecursionError):
        return False


# Mirror the specific inputs of evaluation-worker.py, never import a dataset
# template or read arbitrary paths obtained from its contents.
TEMPLATE_DIGESTS = {
    'gsm8k': 'd593af85adfd133189b15b40eb2633889a6f3dc99c0d6edaeb29d51b8cb1d9ba',
    'aime2024': 'f0b16899bdfac9247f17f6f30f15e2b17efed4ff21a36642f9cda09e4d3a4033',
    'textvqa': '76e5b0ff06da4a5a531eb636cd370a81e9bb361d198cc7d897817b89ba63e0ef',
    'aime2026': '3273fc1f15759c8ea5d30da94167a6b75f35e28ae6b01e0bf0e47a6f2c757ff8',
}


def pinned(path, expected, limit, normalize=False):
    if not regular(path):
        return 'missing'
    try:
        raw = small_file(path, limit)
        if normalize:
            raw = raw.replace(b'\r\n', b'\n')
        if len(expected) == 40:
            digest = hashlib.sha1(b'blob %d\0' % len(raw) + raw, usedforsecurity=False).hexdigest()
        else:
            digest = hashlib.sha256(raw).hexdigest()
        return 'verified' if digest == expected else 'mismatch'
    except (ValueError, OSError, TypeError):
        return 'unknown'


def image_sample(images):
    try:
        if not direct(images) or linked(images) or not images.is_dir():
            return 'missing'
        with os.scandir(images) as entries:
            for entry in islice(entries, 64):
                if entry.name.lower().endswith(('.jpg', '.jpeg')) and regular(Path(entry.path)):
                    return 'present'
            return 'unknown' if next(entries, None) else 'missing'
    except OSError:
        return 'unknown'


def dataset_files(key, root, gsm, parts):
    if key == 'textvqa':
        base = root / 'textvqa'
        for name in ('textvqa_val.jsonl', 'textvqa_val_annotations.json'):
            parts[name] = 'present' if regular(base / 'textvqa_json' / name) else 'missing'
        parts['train_images'] = image_sample(base / 'train_images')
    elif key == 'livecodebench':
        base = root / 'code_generation_lite'
        sizes = [1252609773, 713377060, 623360766, 1204644685, 557699297, 134303240]
        for suffix, size in zip(('', 2, 3, 4, 5, 6), sizes):
            path = base / ('test%s.jsonl' % suffix)
            parts[path.name] = 'missing'
            if not regular(path):
                continue
            try:
                parts[path.name] = 'present' if path.lstat().st_size == size else 'mismatch'
            except OSError:
                parts[path.name] = 'unknown'
        parts['code_generation_lite.py'] = pinned(base / 'code_generation_lite.py', 'c71eaf4560b476b6f5c21a5732b10457ce543321', 5013)
    if parts:
        for state in ('missing', 'mismatch', 'unknown'):
            if state in parts.values():
                return state
        return 'present'
    if key not in ('gsm8k','aime2024','aime2026'):
        return 'unknown'
    # Same pinned splits as evaluation-worker.py. Hash only the small pinned files.
    path, expected = {
        'gsm8k': (Path(gsm) if gsm else root / 'gsm8k/test.jsonl', 'e4c2ff4942b9a78bd74f04141224c11e28d12dc9'),
        'aime2024': (root / 'aime/aime.jsonl', '9caf1c9710b8f7c32fe4718c6d5759ad56fdc77c56ccb055ee4bffe87978f507'),
        'aime2026': (root / 'aime2026/aime2026.jsonl', '52822957957a3f577d1e9706c36a66a8108a3f99b6aff424cfb72dff0094a9ee')
    }[key]
    return pinned(path, expected, 1048576, normalize=key == 'gsm8k')


def inspect(args):
    from urllib.parse import quote
    engine, model, configured = args['engine'], args.get('modelConfig'), args.get('cwd')
    if model is not None and not re.fullmatch(r'[A-Za-z][A-Za-z0-9_-]{0,119}', model):
        raise ValueError('model')
    result = {'engine':engine,'python':'.'.join(map(str, sys.version_info[:3]))}
    if engine == 'evalscope':
        cwd = Path(configured) if configured and Path(configured).is_absolute() else None
        direct_model = args.get('directModel')
        python = None
        if direct_model:
            if len(direct_model) > 120 or not re.fullmatch(r'/?[A-Za-z0-9_][A-Za-z0-9_.:+-]*(?:/[A-Za-z0-9_][A-Za-z0-9_.:+-]*)*', direct_model):
                raise ValueError('model')
        home = Path.home() / '.dsh' / 'evalscope'
        if not configured:
            cwd = home
            result['canCreateVenv'] = not args.get('explicitPython') and not (home / 'venv').exists()
        # Inspect metadata only. Never execute a discovered binary during a probe.
        candidate = home / 'venv/bin/python'
        if not args.get('explicitPython') and candidate.is_file():
            python = candidate
            meta = small_file(home / 'venv/pyvenv.cfg', 65536).decode()
            match = re.search(r'^version(?:_info)?\s*=\s*(\d+\.\d+\.\d+)', meta, re.M)
            if not match:
                raise ValueError('unknown venv version')
            result['python'] = match[1]
            result['homeVenv'] = True
        versions = distributions(('evalscope', 'aiohttp', 'openai', 'transformers', 'tokenizers'), python)
        if cwd:
            result['suiteFiles'] = dict(gsm8k=regular(cwd / 'gsm8k.jsonl'), custom=regular(cwd / 'prompts.jsonl'),
                                        tokenizer=regular(cwd / 'tokenizers' / quote(direct_model or model, safe='') / 'tokenizer.json') if direct_model or model else None)
            result['aime2024'] = pinned(cwd / 'aime2024.jsonl', '9caf1c9710b8f7c32fe4718c6d5759ad56fdc77c56ccb055ee4bffe87978f507', 12963)
        result.update(version=versions.pop('evalscope'), dependencies=versions, cwd=bool(cwd and cwd.is_dir()), model=mapping(cwd, model))
    elif engine == 'fixed':
        cwd = Path(configured or '/tmp/poc/bench/benchmark')
        config = probe_model(cwd, model, result)
        result.update(version=distributions(('tokenizers',))['tokenizers'], cwd=cwd.is_absolute() and cwd.is_dir(),
                      model=bool(config) if model else None, tokenizer=tokenizer(config))
    elif engine == 'aisbench':
        base = Path('/tmp/poc/bench')
        installed = base / '.venv/bin/ais_bench'
        cli = shutil.which('ais_bench')
        if not cli and installed.is_file() and os.access(installed, os.X_OK):
            chain = [installed] + [p for p in installed.parents if p not in (Path('/tmp'), Path('/'))]
            if all(not p.is_symlink() and p.stat().st_uid == os.geteuid() and not (p.stat().st_mode & 0o022) for p in chain):
                cli = str(installed)
        cwd = Path(configured or (base / 'benchmark' if cli and Path(cli).resolve() == installed.resolve() else Path.home()))
        data = Path(os.environ.get('AIS_BENCH_DATASETS_CACHE') or cwd) / 'ais_bench/datasets'
        templates = cwd / 'ais_bench/benchmark/configs/datasets'
        versions = distributions(('ais_bench', 'ais_bench_benchmark', 'mmengine', 'torch', 'transformers'), cli) if cli else {}
        tools = {versions.pop(name, None) for name in ('ais_bench', 'ais_bench_benchmark')} - {None}
        result.update(cli=bool(cli), cwd=cwd.is_dir(), model=bool(probe_model(cwd, model, result)) if model else None,
                      version=tools.pop() if len(tools) == 1 else None, dependencies=versions)
        datasets = {}
        for key, template in args['templates'].items():
            if not re.fullmatch(r'[A-Za-z0-9_]+', template):
                raise ValueError('dataset')
            files = list(islice(templates.rglob(template + '.py'), 2))
            item = {'template':len(files) == 1 and regular(files[0]), 'parts': {}}
            item['data'] = dataset_files(key, data, args.get('gsm'), item['parts'])
            if key in TEMPLATE_DIGESTS:
                name = 'gsm8k_gen_0_shot_cot_str_perf' if key == 'gsm8k' else template
                item['revision'] = pinned(templates / key / (name + '.py'), TEMPLATE_DIGESTS[key], 65536, normalize=key != 'aime2026')
            if key == 'gsm8k':
                item['perfTemplate'] = item['revision'] != 'missing'
                source = Path(args.get('gsm') or data / 'gsm8k/test.jsonl')
                item['train'] = pinned(source.with_name('train.jsonl'), '7d97154b91aef28d01c3301741c81ce90039a4b1', 5*1024*1024, normalize=True)
                if not args.get('gsm') and data != cwd / 'ais_bench/datasets':
                    item['accuracyData'] = dataset_files(key, cwd / 'ais_bench/datasets', None, {})
            datasets[key] = item
        result['datasets'] = datasets
    else:
        raise ValueError('engine')
    return result


if __name__ == '__main__':
    print(json.dumps({'result': inspect(json.loads(base64.b64decode(sys.argv[1], validate=True)))}))
