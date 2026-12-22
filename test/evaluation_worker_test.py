"""Real-filesystem tests for the isolated worker's result provenance."""
import json
from pathlib import Path
import runpy
from contextlib import contextmanager
import shutil
import uuid


@contextmanager
def fixture_dir():
    # Inherit workspace ACL (Python 3.12's 0700 temp dir can exclude sandbox users on Windows).
    path = Path(__file__).resolve().parent / ('evaluation-test-' + uuid.uuid4().hex)
    path.mkdir()
    try:
        yield path
    finally:
        shutil.rmtree(path)
import unittest

collect = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'packages/testing/dsh' / 'evaluation-worker.py'))['collect']


class ResultEvidence(unittest.TestCase):
    def test_only_numeric_metrics_from_run_results(self):
        with fixture_dir() as tmp:
            current = Path(tmp, 'runA', 'outputs')
            for base, kind, name, payload in [
                (current, 'results', 'gsm8k', {'accuracy': 0, 'score': True, 'f1': '99'}),
                (current, 'results', 'bad', {'accuracy': 100, 'error': 'eval failed'}),
                (current, 'predictions', 'ignored', {'accuracy': 90}),
                (Path(tmp, 'runB', 'outputs'), 'results', 'stale', {'accuracy': 90}),
            ]:
                path = base / 'stamp' / kind / 'chat' / (name + '.json')
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(json.dumps(payload), encoding='utf-8')
            (current / 'stamp/results/chat/broken.json').write_text('{', encoding='utf-8')
            self.assertEqual(collect(current), [dict(dataset='gsm8k', metric='accuracy', value=0,
                source='outputs/stamp/results/chat/gsm8k.json')])

    def test_split_evidence_matches_real_predictions_details_and_aggregate(self):
        worker = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'packages/testing/dsh/evaluation-worker.py'))
        with fixture_dir() as tmp:
            root = Path(tmp).resolve()
            source = 'outputs/stamp/results/chat/gsm8k.json'
            path = root / source
            path.parent.mkdir(parents=True)
            pred = root / 'outputs/stamp/predictions/chat/gsm8k.jsonl'
            pred.parent.mkdir(parents=True)
            rows = [dict(id=i, prediction='3', origin_prompt='Test question %d?' % i) for i in range(1319)]
            split = [dict(question=row['origin_prompt'], answer='#### 3') for row in rows]
            details = {str(row['id']):dict(correct=True, references='3', predictions='3', origin_prediction='3') for row in rows}
            path.write_text(json.dumps(dict(accuracy=100, details=details)))
            metrics = collect(root / 'outputs')
            def verify():
                pred.write_text('\n'.join(map(json.dumps,rows)))
                return worker['gsm8k_evidence'](root, metrics, split)
            self.assertEqual(verify()['valid'], 1319)
            self.assertEqual(verify()['incorrectIds'], [])
            rows[-1]['id'] = 0
            self.assertIsNone(verify())
            rows[-1]['id'] = 1318
            metrics[0]['value'] = 99
            self.assertIsNone(verify())
            metrics[0]['value'] = 100
            split[0]['question'] = 'wrong split'
            self.assertIsNone(verify())
            self.assertEqual(worker['verified_split'](pred), [])

    def test_aime2024_matches_samples_and_rejects_partial_or_corrupt_outputs(self):
        worker = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'packages/testing/dsh/evaluation-worker.py'))
        with fixture_dir() as tmp:
            root = tmp.resolve()
            source = 'outputs/stamp/results/chat/aime2024.json'
            result = root / source
            result.parent.mkdir(parents=True)
            pred = root / 'outputs/stamp/predictions/chat/aime2024.jsonl'
            pred.parent.mkdir(parents=True)
            split = {i:dict(origin_prompt='Question %d?' % i, gold_answer='3') for i in range(30)}
            rows = [dict(id=i, prediction='response', gold='3', success=True,
                         origin_prompt=[{'prompt': row['origin_prompt']}]) for i,row in split.items()]
            details = {str(i):dict(correct=[i < 27], references=['3'], origin_prediction='response') for i in split}
            metrics = [dict(source=source, metric='accuracy', dataset='aime2024', value=90)]
            def verify(items):
                result.write_text(json.dumps(dict(accuracy=90, details=details)))
                pred.write_text('\n'.join(map(json.dumps,items)))
                return worker['aime2024_evidence'](root,metrics,split)
            self.assertEqual(verify(rows[::-1])['correct'],27)
            self.assertEqual(len(verify(rows[::-1])['incorrectIds']),3)
            self.assertIsNone(verify(rows[:-1]))
            self.assertIsNone(verify(rows[:-1] + rows[:1]))
            for changes in ({'success':False},{'prediction':''},{'gold':'4'},{'origin_prompt':'wrong question'}):
                self.assertIsNone(verify([{**rows[0],**changes},*rows[1:]]))
            details['29']['correct'] = [1]
            self.assertIsNone(verify(rows))
            self.assertEqual(worker['aime2024_split'](b'invalid'),{})

    def test_missing_result_no_score(self):
        with fixture_dir() as tmp:
            self.assertEqual(collect(Path(tmp, 'missing')), [])


class NewDatasetPreflight(unittest.TestCase):
    def test_lcb_predictions_reject_missing_and_duplicate_samples(self):
        worker = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'packages/testing/dsh/evaluation-worker.py'))
        with fixture_dir() as tmp:
            pred = tmp / 'stamp/predictions/chat/lcb_code_generation_v4_v5_v6.jsonl'
            pred.parent.mkdir(parents=True)
            rows = [dict(id=i, success=True, prediction='answer') for i in range(worker['LCB_COUNT'])]
            def check(items):
                pred.write_text('\n'.join(map(json.dumps, items)), encoding='utf-8')
                return worker['lcb_predictions'](tmp)
            self.assertEqual(check(rows), pred)
            self.assertIsNone(check(rows[:-1]))
            self.assertIsNone(check(rows[:-1] + rows[:1]))
            rows[-1]['success'] = False
            self.assertIsNone(check(rows))

    def test_registry_rejects_unverified_data_and_collects_pass_at_one(self):
        worker = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'packages/testing/dsh/evaluation-worker.py'))
        with fixture_dir() as tmp:
            self.assertFalse(worker['valid_aime2026'](tmp / 'missing.jsonl'))
            self.assertFalse(worker['valid_lcb_data'](tmp))
            run = tmp / 'outputs'
            result = run / 'stamp/results/chat/lcb_code_generation_v4_v5_v6.json'
            result.parent.mkdir(parents=True)
            result.write_text('{"pass@1":12.5,"accuracy":99}', encoding='utf-8')
            self.assertEqual([(m['metric'], m['value']) for m in collect(run, livecodebench=True)], [('pass@1', 12.5)])
            compile(worker['LCB_SCORE'], '<offline-scorer-bootstrap>', 'exec')


if __name__ == '__main__':
    unittest.main()
