"""No AISBench import, model service or network: exercise private configs and fake CLI artifacts."""
import base64
import hashlib
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tempfile
import unittest
import uuid
from unittest.mock import Mock, patch

W = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'packages/testing/dsh/evaluation-worker.py'))
G = W['performance_run'].__globals__
CONFIG = '''from ais_bench.benchmark.models import VLLMCustomAPIChat
models = [dict(type=VLLMCustomAPIChat, attr='service', model='reviewed', stream=False, batch_size=13,
    host_ip='reviewed.example', host_port=8080, path={tokenizer!r}, api_key='private', trust_remote_code=False)]
'''
FAKE = '''import sys,json,os
from pathlib import Path
a=sys.argv[1:]; val=lambda k:a[a.index(k)+1]; cfg=Path(val('--config-dir'))
assert val('--mode')=='perf' and val('--num-prompts')=='2' and val('--num-warmups')=='0' and '--reuse' not in a
assert 'P95' in (cfg/'summarizers'/(val('--summarizer')+'.py')).read_text()
s=(cfg/'models'/(val('--models')+'.py')).read_text(); assert 'stream=True' in s and 'batch_size=2,' in s and 'retry=1' in s and 'trust_remote_code=False' in s and 'reviewed.example' in s
abbr=val('--models')[:-7]; d=Path(val('--work-dir'))/'stamp'/'performances'/abbr; d.mkdir(parents=True)
assert (cfg/'datasets'/(val('--datasets')+'.py')).read_text()=='# pinned test template'
rows=[json.loads(l) for l in (Path(os.environ['AIS_BENCH_DATASETS_CACHE'])/'ais_bench/datasets/aime/aime.jsonl').read_text().splitlines()]; assert len(rows)==2
s={'Total Requests':2,'Success Requests':2,'Failed Requests':0,'Max Concurrency':2,'Output Token Throughput':'8.0 token/s','Request Throughput':'2.0 req/s'}
(d/'aime2024.json').write_text(json.dumps({k:{'total':v} for k,v in s.items()})); (d/'aime2024.csv').write_text('Performance Parameters,Stage,Median,P95,N\\nTTFT,total,20.0 ms,25.0 ms,2\\nE2EL,total,40.0 ms,45.0 ms,2\\n')
(d/'aime2024_details.jsonl').write_text('\\n'.join(json.dumps(dict(id=i,success=True,data_abbr='aime2024',input=row['origin_prompt'],prediction='reply')) for i,row in enumerate(rows)))
'''


class PerformanceWorker(unittest.TestCase):
    def tokenizer_dir(self):
        # The summarizer loads a tokenizer, so the trusted config must point at a readable one.
        directory = tempfile.mkdtemp()
        Path(directory, 'tokenizer.json').write_text('{}')
        self.addCleanup(shutil.rmtree, directory, True)
        return directory

    def test_static_configs_cannot_execute_python(self):
        tokenizer = self.tokenizer_dir()
        text = CONFIG.replace('{tokenizer!r}', repr(tokenizer))
        for mutated in [text + 'raise AssertionError()', text.replace("'reviewed'", 'evil()'),
                        text.replace('trust_remote_code=False', 'trust_remote_code=True'),
                        text.replace('batch_size=13', '**params'), text.replace('batch_size=13', 'module="anything"'),
                        text.replace(repr(tokenizer), "''"), text.replace(repr(tokenizer), "'relative/dir'"),
                        text.replace(repr(tokenizer), repr(tokenizer + '/absent'))]:
            with self.subTest(text=mutated), self.assertRaises(ValueError):
                W['perf_model'](mutated, 1, 'private')

    def test_gsm8k_and_fixed_model_resolution(self):
        workers = Path(__file__).resolve().parents[1] / 'packages/testing/dsh'
        fixed = runpy.run_path(str(workers / 'fixed-prefix-worker.py'))
        probe = runpy.run_path(str(workers / 'environment-worker.py'))
        with tempfile.TemporaryDirectory() as tmp:
            cwd = Path(tmp).resolve()
            models = cwd / 'ais_bench/benchmark/configs/models'
            name = 'qwen3-6'
            path = models / 'service' / (name + '.py')
            copy = models / 'backup' / path.name
            args = dict(datasetConfig='gsm8k_gen_0_shot_cot_chat_prompt', modelConfig=name,
                        performance=dict(concurrency=2, numPrompts=2), runId=str(uuid.uuid4()))
            load = dict(mode='fixed_prefix', inputTokens=32, outputTokens=4, multiPrefixes=2, concurrency=2, numPrompts=4)

            def blocked(issue):
                self.assertEqual(W['performance_run'](args, None, cwd, cwd/'run'), {'failure':issue})
                for extra in [{}, dict(ramp=True, slaTtftMs=100, slaTpotMs=20)]:
                    result = fixed['run'](dict(args, cwd=str(cwd), performance=dict(load, **extra)))
                    self.assertEqual(result, {'failure':issue})
                result = {}
                self.assertIsNone(probe['probe_model'](cwd, name, result))
                self.assertEqual(result['modelIssue'], issue)

            blocked('model-root')
            (models / path.name).mkdir(parents=True)
            (models / 'qwen3_6.py').write_text('not the requested config')
            blocked('model-missing')
            path.parent.mkdir()
            copy.parent.mkdir()
            raw = CONFIG.replace('{tokenizer!r}', repr(self.tokenizer_dir())).encode()
            path.write_bytes(raw)
            copy.write_bytes(raw)
            for worker in (W, fixed, probe):
                self.assertEqual(worker['model_bytes'](cwd, name), raw)
            self.assertEqual(fixed['model_spec'](cwd, name)['model'], 'reviewed')
            self.assertTrue(probe['tokenizer'](probe['probe_model'](cwd, name, {})))
            # Stop at the data check after generating the private GSM8K config.
            key = args['datasetConfig']
            ds, template, size, _ = W['PERF_DATA'][key]
            file = models.parent / 'datasets' / ds / (template+'.py')
            file.parent.mkdir(parents=True)
            file.write_bytes(b'# template')
            with patch.dict(W['PERF_DATA'], {key:(ds, template, size, hashlib.sha256(file.read_bytes()).hexdigest())}), \
                    patch.dict(G, perf_snapshot=Mock(side_effect=ValueError('stop'))):
                self.assertEqual(W['performance_run'](args, None, cwd, cwd/'run'), {'failure':'performance-data'})
            self.assertEqual(len(list((cwd/'run/configs/models').glob('*.py'))), 1)
            # Windows users without symlink privileges can still exercise the resolved-target boundary.
            outside = cwd / 'outside.py'
            outside.write_bytes(raw)
            resolve = Path.resolve
            for target in (path, outside):
                def redirect(item, *args, **kwargs):
                    return target if item == copy else resolve(item, *args, **kwargs)
                with patch.object(Path, 'resolve', redirect):
                    if target == path:
                        self.assertEqual(W['model_bytes'](cwd, name), raw)
                    else:
                        blocked('model-invalid')
            copy.write_bytes(raw + b'# other')
            blocked('model-conflict')
            copy.write_bytes(b'x'*65537)
            blocked('model-invalid')

    def test_missing_tokenizer_fails_before_any_traffic(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict(G, run_command=lambda *a, **k: self.fail('unexpected invocation')):
            cwd = Path(tmp).resolve()
            models = cwd / 'ais_bench/benchmark/configs/models'
            models.mkdir(parents=True)
            for text in [CONFIG.replace('{tokenizer!r}', "''"), CONFIG.replace('{tokenizer!r}', "'relative/dir'"),
                         CONFIG.replace('{tokenizer!r}', repr(str(cwd / 'absent')))]:
                (models / 'reviewed.py').write_text(text)
                result = W['performance_run'](dict(datasetConfig=W['AIME2024_CONFIG'], modelConfig='reviewed',
                                                   performance=dict(concurrency=2, numPrompts=2), runId=str(uuid.uuid4())),
                                              None, cwd, cwd / 'run')
                self.assertEqual(result, {'failure': 'performance-config'})

    def test_invalid_load_never_launches(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict(G, run_command=lambda *a, **k: self.fail('unexpected invocation')):
            for c, n in [(True, 1), (2, 1), (0, 1), (65, 100), (1, 0), (1, 31), (1, 1.5)]:
                r = W['performance_run'](dict(datasetConfig=W['AIME2024_CONFIG'], performance=dict(concurrency=c, numPrompts=n)), None, Path(tmp), Path(tmp))
                self.assertEqual(r, {'failure': 'performance-config'})

    def test_gsm8k_rejects_noncanonical_train_before_cli(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, AIS_BENCH_DATASETS_CACHE=tmp):
            cwd = Path(tmp).resolve()
            data = cwd / 'ais_bench/datasets/gsm8k'
            data.mkdir(parents=True)
            (data / 'train.jsonl').write_text('{}')
            (data / 'test.jsonl').write_text('{}')
            with self.assertRaises(ValueError):
                W['perf_snapshot']({}, cwd, cwd / 'run', 'gsm8k', 1)
            self.assertFalse((cwd / 'run').exists())

    def test_fake_cli_end_to_end_and_fail_closed(self):
        with tempfile.TemporaryDirectory() as tmp:
            cwd = Path(tmp).resolve()
            root = cwd / 'private'
            root.mkdir()
            conf = W['AIME2024_CONFIG']
            data = cwd / W['AIME2024_PATH']
            data.parent.mkdir(parents=True)
            records = [dict(index=i, origin_prompt='test question %d?' % i, gold_answer='2') for i in range(30)]
            raw = b'\n'.join(json.dumps(row).encode() for row in records) + b'\n'
            # Match production size with JSON whitespace in the last row, and override only fixture digests.
            raw = raw[:-1] + b' ' * (12963 - len(raw)) + b'\n'
            data.write_bytes(raw)
            configs = cwd / 'ais_bench/benchmark/configs'
            m = configs / 'models/reviewed.py'
            m.parent.mkdir(parents=True)
            original = CONFIG.replace('{tokenizer!r}', repr(self.tokenizer_dir()))
            m.write_text(original)
            template = configs / 'datasets/aime2024' / (conf + '.py')
            template.parent.mkdir(parents=True)
            template.write_bytes(b'# pinned test template')
            fake = cwd / 'fake_cli.py'
            fake.write_text(FAKE)
            args = dict(datasetConfig=conf, modelConfig='reviewed', performance=dict(concurrency=2, numPrompts=2), runId=str(uuid.uuid4()))

            def launch(cmd, cwd, log, timeout, env):
                return subprocess.run([sys.executable, '-I', str(fake), *cmd[1:]], cwd=cwd, env=env, check=True, timeout=5).returncode

            with patch.dict(G, run_command=launch, AIME2024_SHA256=hashlib.sha256(raw).hexdigest(),
                            PERF_DATA={conf: ('aime2024', conf, 30, hashlib.sha256(template.read_bytes()).hexdigest())}), \
                    patch.dict(os.environ, AIS_BENCH_DATASETS_CACHE=str(cwd)):
                result = W['performance_run'](args, 'ais_bench', cwd, root)
            self.assertEqual(result['performanceEvidence']['successful'], 2)
            self.assertEqual(len(result['metrics']), 6)
            self.assertNotIn('private', json.dumps(result))
            self.assertEqual(m.read_text(), original)
            self.assertEqual(data.read_bytes(), raw)
            evidence = root / result['performanceEvidence']['source']
            details = root / result['performanceEvidence']['details']
            csv = evidence.with_suffix('.csv')

            def check():
                return W['perf_result'](root, evidence.parent.name, 'aime2024', args['performance'], ['test question 0?', 'test question 1?'])

            summary = evidence.read_text()
            stats = csv.read_text()
            lines = details.read_text().splitlines()
            for text in [lines[0], lines[0] + '\n' + lines[0], '\n'.join(lines).replace('test question 0?', 'wrong question'), '\n'.join(lines).replace('true', 'false')]:
                details.write_text(text)
                with self.assertRaises(ValueError):
                    check()
            details.write_text('\n'.join(lines))
            evidence.write_text(summary.replace('2.0 req/s', 'NaN req/s'))
            with self.assertRaises(ValueError):
                check()
            evidence.write_text(summary.replace('"Failed Requests": {"total": 0}', '"Failed Requests": {"total": false}'))
            with self.assertRaises(ValueError):
                check()
            evidence.write_text(summary)
            csv.write_text(stats.replace(',2\n', ',1\n'))
            with self.assertRaises(ValueError):
                check()
            csv.write_text(stats)
            evidence.rename(evidence.with_suffix('.other'))
            with self.assertRaises(ValueError):
                check()


JPEG = b'\xff\xd8\xff\xe0' + b'0' * 256 + b'\xff\xd9'
TEXT_VQA = W['TEXT_VQA_CONFIG']
TEXT_VQA_FAKE = '''import base64, json, os, sys
from pathlib import Path
a = sys.argv[1:]; val = lambda k: a[a.index(k) + 1]; cfg = Path(val('--config-dir'))
assert val('--mode') == 'perf' and val('--num-prompts') == '2' and val('--num-warmups') == '0'
assert 'textvqa_gen_base64' in (cfg/'datasets'/(val('--datasets') + '.py')).read_text()
assert 'VLLMCustomAPIChat' in (cfg/'models'/(val('--models') + '.py')).read_text()
data = Path(os.environ['AIS_BENCH_DATASETS_CACHE']) / 'ais_bench/datasets/textvqa/textvqa_json'
rows = [json.loads(line) for line in (data/'textvqa_val.jsonl').read_text().splitlines()]
assert len(rows) == 2
ann = json.loads((data/'textvqa_val_annotations.json').read_text())
assert [item['question_id'] for item in ann['annotations']] == [row['question_id'] for row in rows]
abbr = val('--models')[:-7]; out = Path(val('--work-dir'))/'stamp'/'performances'/abbr; out.mkdir(parents=True)
summary = {'Total Requests': 2, 'Success Requests': 2, 'Failed Requests': 0, 'Max Concurrency': 1,
           'Output Token Throughput': '8.0 token/s', 'Request Throughput': '2.0 req/s'}
(out/'textvqa.json').write_text(json.dumps({k: {'total': v} for k, v in summary.items()}))
(out/'textvqa.csv').write_text('Performance Parameters,Stage,Median,P95,N\\nTTFT,total,20.0 ms,25.0 ms,2\\nE2EL,total,40.0 ms,45.0 ms,2\\n')
lines = []
for i, row in enumerate(rows):
    url = 'data:image/jpeg;base64,' + base64.b64encode(Path(row['image']).read_bytes()).decode()
    message = [{'role': 'user', 'content': [
        {'type': 'image_url', 'image_url': {'url': url}},
        {'type': 'text', 'text': row['question'] + ' Answer the question using a single word or phrase.'}]}]
    lines.append(json.dumps(dict(id=i, success=True, data_abbr='textvqa', input=message, prediction='reply')))
(out/'textvqa_details.jsonl').write_text('\\n'.join(lines))
'''


class TextVQAPerformance(unittest.TestCase):
    """TextVQA is text+image: the snapshot must carry real, bounded JPEGs and every
    request must be checked against the exact question and the exact image bytes."""

    def tokenizer_dir(self):
        directory = tempfile.mkdtemp()
        Path(directory, 'tokenizer.json').write_text('{}')
        self.addCleanup(shutil.rmtree, directory, True)
        return directory

    def make_dataset(self, cwd, count=2):
        data = cwd / 'ais_bench/datasets/textvqa/textvqa_json'
        pictures = cwd / 'ais_bench/datasets/textvqa/train_images'
        pictures.mkdir(parents=True)
        data.mkdir(parents=True)
        rows, payloads = [], []
        for i in range(count):
            blob = JPEG + bytes([i])
            name = '%016x.jpg' % i
            (pictures / name).write_bytes(blob)
            # Official exports store a tool-root-relative path, not an absolute one.
            rows.append(dict(question_id=i, question='Question number %d?' % i,
                             image='data/textvqa/train_images/' + name))
            payloads.append(blob)
        self.write_rows(data, rows)
        (data / W['TEXT_VQA_ANNOTATIONS']).write_text(json.dumps(dict(annotations=[
            dict(question_id=row['question_id'], answers=self.answers('a')) for row in rows])))
        return data, rows, payloads

    @staticmethod
    def answers(text):
        # Official annotations use objects; one official answer may be blank.
        return [dict(answer_id=0, answer=text, answer_confidence='yes'),
                dict(answer_id=1, answer='', answer_confidence='yes')]

    def write_rows(self, data, rows):
        (data / 'textvqa_val.jsonl').write_text('\n'.join(map(json.dumps, rows)) + '\n')

    def test_snapshot_copies_real_images_and_rewrites_paths(self):
        with tempfile.TemporaryDirectory() as tmp, \
                patch.dict(os.environ, AIS_BENCH_DATASETS_CACHE=str(Path(tmp).resolve())):
            cwd = Path(tmp).resolve()
            data, rows, payloads = self.make_dataset(cwd, 3)
            root = cwd / 'run'
            root.mkdir()
            snapshot, questions, images = W['perf_snapshot']({}, cwd, root, 'textvqa', 2)
            self.assertEqual(questions, [row['question'] for row in rows[:2]])
            self.assertEqual([image['sha256'] for image in images],
                             [hashlib.sha256(blob).hexdigest() for blob in payloads[:2]])
            self.assertEqual([image['size'] for image in images], [len(blob) for blob in payloads[:2]])
            target = snapshot / W['TEXT_VQA_PATH']
            copied = [json.loads(line) for line in target.read_text(encoding='utf-8').splitlines()]
            self.assertEqual([row['question_id'] for row in copied], [0, 1])
            for row, blob in zip(copied, payloads):
                path = Path(row['image'])
                self.assertTrue(path.is_absolute())
                self.assertTrue(str(path).startswith(str(snapshot) + os.sep))
                self.assertEqual(path.read_bytes(), blob)
            annotations = json.loads((target.parent / W['TEXT_VQA_ANNOTATIONS']).read_text(encoding='utf-8'))
            self.assertEqual([item['question_id'] for item in annotations['annotations']], [0, 1])
            # The source split is only read; it is never rewritten in place.
            self.assertEqual(json.loads((data / 'textvqa_val.jsonl').read_text().splitlines()[0])['image'],
                             rows[0]['image'])

    def test_snapshot_rejects_unbounded_or_unreal_images(self):
        def attempt(mutate, count=2, prompts=2, error=ValueError):
            with tempfile.TemporaryDirectory() as tmp, \
                    patch.dict(os.environ, AIS_BENCH_DATASETS_CACHE=str(Path(tmp).resolve())):
                cwd = Path(tmp).resolve()
                data, rows, payloads = self.make_dataset(cwd, count)
                mutate(cwd, data, rows, payloads)
                root = cwd / 'run'
                root.mkdir()
                with self.assertRaises(error):
                    W['perf_snapshot']({}, cwd, root, 'textvqa', prompts)
                self.assertFalse((root / 'data').exists())

        def picture(cwd, rows, index=0):
            return cwd / 'ais_bench/datasets/textvqa/train_images' / Path(rows[index]['image']).name

        def png(cwd, data, rows, payloads):
            picture(cwd, rows).write_bytes(b'\x89PNG\r\n\x1a\n' + b'0' * 64)

        def outside(cwd, data, rows, payloads):
            path = cwd / 'secret.jpg'
            path.write_bytes(JPEG)
            rows[0]['image'] = str(path)
            self.write_rows(data, rows)

        def oversized(cwd, data, rows, payloads):
            picture(cwd, rows).write_bytes(b'\xff\xd8\xff' + b'0' * (W['TEXT_VQA_IMAGE_LIMIT'] + 1))

        def missing_answers(cwd, data, rows, payloads):
            (data / W['TEXT_VQA_ANNOTATIONS']).write_text(json.dumps(dict(annotations=[
                dict(question_id=0, answers=self.answers('a'))])))

        def duplicate(cwd, data, rows, payloads):
            rows[1]['question_id'] = 0
            self.write_rows(data, rows)

        def missing_file(cwd, data, rows, payloads):
            picture(cwd, rows).unlink()

        for mutate in (png, outside, oversized, missing_answers, duplicate):
            with self.subTest(mutate=mutate.__name__):
                attempt(mutate)
        with self.subTest(mutate='missing_file'):
            attempt(missing_file, error=(ValueError, OSError))
        with self.subTest('too few rows'):
            attempt(lambda *args: None, count=1, prompts=2)
        with self.subTest('over the plugin cap'):
            attempt(lambda *args: None, count=3, prompts=33)

    def test_official_row_shape_maps_relative_image_and_answer_objects(self):
        # First line of hf-mirror maoxx241/textvqa_subset textvqa_val.jsonl, verbatim.
        row = {"image": "data/textvqa/train_images/003a8ae2ef43b901.jpg",
               "question": "what is the brand of this camera?", "question_id": 34602, "answer": "dakota"}
        with tempfile.TemporaryDirectory() as tmp, \
                patch.dict(os.environ, AIS_BENCH_DATASETS_CACHE=str(Path(tmp).resolve())):
            cwd = Path(tmp).resolve()
            data = cwd / 'ais_bench/datasets/textvqa/textvqa_json'
            pictures = cwd / 'ais_bench/datasets/textvqa/train_images'
            pictures.mkdir(parents=True)
            data.mkdir(parents=True)
            blob = JPEG + b'official'
            (pictures / '003a8ae2ef43b901.jpg').write_bytes(blob)
            self.write_rows(data, [row])
            (data / W['TEXT_VQA_ANNOTATIONS']).write_text(json.dumps(dict(annotations=[
                dict(question_id=34602, answers=[
                    dict(answer_id=0, answer='nous les gosses', answer_confidence='yes'),
                    dict(answer_id=1, answer='', answer_confidence='yes')]),
                # Outside this batch: never validated, so its shape cannot break the run.
                dict(question_id=1, answers='not-a-list')])))
            root = cwd / 'run'
            root.mkdir()
            snapshot, questions, images = W['perf_snapshot']({}, cwd, root, 'textvqa', 1)
            self.assertEqual(questions, ['what is the brand of this camera?'])
            self.assertEqual(images[0]['sha256'], hashlib.sha256(blob).hexdigest())
            copied = json.loads((snapshot / W['TEXT_VQA_PATH']).read_text(encoding='utf-8').splitlines()[0])
            self.assertEqual(copied['question_id'], 34602)
            self.assertEqual(copied['answer'], 'dakota')
            self.assertEqual(Path(copied['image']).read_bytes(), blob)
            self.assertEqual(Path(copied['image']).parent, snapshot / 'images')
            saved = json.loads((snapshot / W['TEXT_VQA_PATH']).with_name(W['TEXT_VQA_ANNOTATIONS'])
                               .read_text(encoding='utf-8'))
            self.assertEqual(saved['annotations'][0]['answers'][0]['answer'], 'nous les gosses')

    def test_image_reference_rejects_traversal_and_special_targets(self):
        def attempt(value):
            with tempfile.TemporaryDirectory() as tmp, \
                    patch.dict(os.environ, AIS_BENCH_DATASETS_CACHE=str(Path(tmp).resolve())):
                cwd = Path(tmp).resolve()
                data, rows, payloads = self.make_dataset(cwd)
                rows[0]['image'] = value
                self.write_rows(data, rows)
                root = cwd / 'run'
                root.mkdir()
                with self.assertRaises(ValueError):
                    W['perf_snapshot']({}, cwd, root, 'textvqa', 2)

        attempt('../secret.jpg')
        attempt('data/textvqa/train_images/../../../secret.jpg')
        attempt('data/textvqa/train_images/0000000000000000.jpg/../003a8ae2ef43b901.jpg')

        with tempfile.TemporaryDirectory() as tmp, \
                patch.dict(os.environ, AIS_BENCH_DATASETS_CACHE=str(Path(tmp).resolve())):
            cwd = Path(tmp).resolve()
            data, rows, payloads = self.make_dataset(cwd)
            pictures = cwd / 'ais_bench/datasets/textvqa/train_images'
            target = cwd / 'real.jpg'
            target.write_bytes(JPEG)
            link = pictures / Path(rows[0]['image']).name
            link.unlink()
            try:
                link.symlink_to(target)
            except (OSError, NotImplementedError):
                link.write_bytes(JPEG)  # No symlink privilege: keep the fixture usable.
            else:
                root = cwd / 'run'
                root.mkdir()
                with self.assertRaises(ValueError):
                    W['perf_snapshot']({}, cwd, root, 'textvqa', 2)
            if hasattr(os, 'mkfifo'):
                fifo = pictures / Path(rows[1]['image']).name
                fifo.unlink()
                os.mkfifo(fifo)
                fresh = cwd / 'fifo-run'
                fresh.mkdir()
                with self.assertRaises(ValueError):
                    W['perf_snapshot']({}, cwd, fresh, 'textvqa', 2)

    def test_absolute_path_inside_dataset_is_still_accepted(self):
        with tempfile.TemporaryDirectory() as tmp, \
                patch.dict(os.environ, AIS_BENCH_DATASETS_CACHE=str(Path(tmp).resolve())):
            cwd = Path(tmp).resolve()
            data, rows, payloads = self.make_dataset(cwd)
            rows[0]['image'] = str(cwd / 'ais_bench/datasets/textvqa/train_images'
                                    / Path(rows[0]['image']).name)
            self.write_rows(data, rows)
            root = cwd / 'run'
            root.mkdir()
            _, questions, images = W['perf_snapshot']({}, cwd, root, 'textvqa', 2)
            self.assertEqual(questions, [row['question'] for row in rows])
            self.assertEqual(images[0]['sha256'], hashlib.sha256(payloads[0]).hexdigest())

    def textvqa_result(self, root, abbr, questions, payloads):
        images = [dict(sha256=hashlib.sha256(blob).hexdigest(), size=len(blob)) for blob in payloads]
        folder = root / 'outputs/stamp/performances' / abbr
        folder.mkdir(parents=True)
        summary = {'Total Requests': 2, 'Success Requests': 2, 'Failed Requests': 0, 'Max Concurrency': 1,
                   'Output Token Throughput': '8.0 token/s', 'Request Throughput': '2.0 req/s'}
        (folder / 'textvqa.json').write_text(json.dumps({key: {'total': value} for key, value in summary.items()}))
        (folder / 'textvqa.csv').write_text(
            'Performance Parameters,Stage,Median,P95,N\nTTFT,total,20.0 ms,25.0 ms,2\nE2EL,total,40.0 ms,45.0 ms,2\n')
        details = folder / 'textvqa_details.jsonl'
        load = dict(concurrency=1, numPrompts=2)

        def messages(i):
            return [dict(role='user', content=[
                dict(type='image_url',
                     image_url=dict(url=W['TEXT_VQA_IMAGE_PREFIX'] + base64.b64encode(payloads[i]).decode())),
                dict(type='text', text=questions[i] + W['TEXT_VQA_SUFFIX'])])]

        def check(rows):
            details.write_text('\n'.join(map(json.dumps, rows)))
            return W['perf_result'](root, abbr, 'textvqa', load, questions, images)
        return messages, check

    def test_result_requires_exact_question_and_image(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve() / 'private'
            root.mkdir()
            questions = ['Question number 0?', 'Question number 1?']
            payloads = [JPEG + bytes([0]), JPEG + bytes([1])]
            messages, check = self.textvqa_result(root, 'dsh_perf_textvqa', questions, payloads)
            valid = [dict(id=i, success=True, data_abbr='textvqa', input=messages(i), prediction='reply')
                     for i in range(2)]
            result = check(valid)
            self.assertEqual(len(result['metrics']), 6)
            self.assertEqual(result['performanceEvidence']['successful'], 2)
            # Part order is not semantic; the same text and the same bytes are.
            swapped = [dict(valid[0], input=[dict(role='user', content=list(reversed(messages(0)[0]['content'])))]),
                       valid[1]]
            self.assertEqual(len(check(swapped)['metrics']), 6)
            broken = [
                [dict(valid[0], input=[dict(role='user', content=[messages(0)[0]['content'][0],
                                                                 dict(type='text', text=questions[0])])]), valid[1]],
                [dict(valid[0], input=messages(1)), valid[1]],
                [dict(valid[0], input=[dict(valid[0]['input'][0], role='assistant')]), valid[1]],
                [dict(valid[0], input=[dict(role='user', content=messages(0)[0]['content'][:1])]), valid[1]],
                [dict(valid[0], input=[dict(role='user', content=messages(0)[0]['content']
                                          + [dict(type='text', text='x')])]), valid[1]],
                [dict(valid[0], input=[dict(role='user', content=[
                    dict(type='image_url', image_url=dict(url=str(root / 'copy.jpg'))),
                    dict(type='text', text=questions[0] + W['TEXT_VQA_SUFFIX'])])]), valid[1]],
                valid[:1] * 2,
            ]
            for rows in broken:
                with self.assertRaises(ValueError):
                    check(rows)
            check(valid)
            with self.assertRaises(ValueError):
                W['perf_result'](root, 'dsh_perf_textvqa', 'textvqa', dict(concurrency=1, numPrompts=2), questions)

    def test_textvqa_keeps_chat_only_model_and_small_batch(self):
        tokenizer = self.tokenizer_dir()
        api = CONFIG.replace('VLLMCustomAPIChat', 'VLLMCustomAPI').replace('{tokenizer!r}', repr(tokenizer))
        with self.assertRaises(ValueError):
            W['perf_model'](api, 1, 'private', chat_only=True)
        chat = CONFIG.replace('{tokenizer!r}', repr(tokenizer))
        self.assertIn('stream=True', W['perf_model'](chat, 2, 'private', chat_only=True))
        with patch.dict(G, run_command=lambda *a, **k: self.fail('unexpected invocation')):
            result = W['performance_run'](dict(datasetConfig=TEXT_VQA, modelConfig='reviewed',
                                               performance=dict(concurrency=1, numPrompts=33), runId=str(uuid.uuid4())),
                                          None, Path(tempfile.gettempdir()), Path(tempfile.gettempdir()))
        self.assertEqual(result, {'failure': 'performance-config'})
        # TextVQA never falls back to the accuracy path (whole split, unbounded images).
        self.assertEqual(W['run'](dict(runId=str(uuid.uuid4()), datasetConfig=TEXT_VQA)),
                         {'failure': 'performance-config'})

    def test_fake_cli_end_to_end_for_text_and_image_requests(self):
        with tempfile.TemporaryDirectory() as tmp, \
                patch.dict(os.environ, AIS_BENCH_DATASETS_CACHE=str(Path(tmp).resolve())):
            cwd = Path(tmp).resolve()
            data, rows, payloads = self.make_dataset(cwd)
            configs = cwd / 'ais_bench/benchmark/configs'
            model = configs / 'models/reviewed.py'
            model.parent.mkdir(parents=True)
            model.write_text(CONFIG.replace('{tokenizer!r}', repr(self.tokenizer_dir())))
            template = configs / 'datasets/textvqa' / (TEXT_VQA + '.py')
            template.parent.mkdir(parents=True)
            template.write_bytes(b'# textvqa_gen_base64 pinned test template')
            fake = cwd / 'fake_textvqa.py'
            fake.write_text(TEXT_VQA_FAKE)
            root = cwd / 'run'
            root.mkdir()
            args = dict(datasetConfig=TEXT_VQA, modelConfig='reviewed',
                        performance=dict(concurrency=1, numPrompts=2), runId=str(uuid.uuid4()))

            def launch(command, cwd, log, timeout, env):
                return subprocess.run([sys.executable, '-I', str(fake), *command[1:]],
                                      cwd=cwd, env=env, check=True, timeout=15).returncode

            with patch.dict(G, run_command=launch,
                            PERF_DATA={TEXT_VQA: ('textvqa', TEXT_VQA, 32,
                                                  hashlib.sha256(template.read_bytes()).hexdigest())}):
                result = W['performance_run'](args, 'ais_bench', cwd, root)
            self.assertEqual(result['performanceEvidence']['successful'], 2)
            self.assertEqual(len(result['metrics']), 6)
            self.assertNotIn('private', json.dumps(result))
            # The run's own snapshot is what the loader opened, never the live split.
            snapshot = root / 'data/ais_bench/datasets/textvqa/textvqa_json/textvqa_val.jsonl'
            for line in snapshot.read_text().splitlines():
                self.assertTrue(str(root) in json.loads(line)['image'])

    def test_missing_images_fail_before_any_traffic(self):
        with tempfile.TemporaryDirectory() as tmp, \
                patch.dict(os.environ, AIS_BENCH_DATASETS_CACHE=str(Path(tmp).resolve())), \
                patch.dict(G, run_command=lambda *a, **k: self.fail('unexpected invocation')):
            cwd = Path(tmp).resolve()
            data, rows, payloads = self.make_dataset(cwd)
            (cwd / 'ais_bench/datasets/textvqa/train_images' / Path(rows[0]['image']).name).unlink()
            configs = cwd / 'ais_bench/benchmark/configs'
            model = configs / 'models/reviewed.py'
            model.parent.mkdir(parents=True)
            model.write_text(CONFIG.replace('{tokenizer!r}', repr(self.tokenizer_dir())))
            template = configs / 'datasets/textvqa' / (TEXT_VQA + '.py')
            template.parent.mkdir(parents=True)
            template.write_bytes(b'# textvqa_gen_base64 pinned test template')
            root = cwd / 'run'
            root.mkdir()
            args = dict(datasetConfig=TEXT_VQA, modelConfig='reviewed',
                        performance=dict(concurrency=1, numPrompts=2), runId=str(uuid.uuid4()))
            with patch.dict(G, PERF_DATA={TEXT_VQA: ('textvqa', TEXT_VQA, 32,
                                                     hashlib.sha256(template.read_bytes()).hexdigest())}):
                self.assertEqual(W['performance_run'](args, 'ais_bench', cwd, root),
                                 {'failure': 'performance-data'})


if __name__ == '__main__':
    unittest.main()
