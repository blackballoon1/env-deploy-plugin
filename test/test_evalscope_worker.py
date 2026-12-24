"""Offline EvalScope contract tests. No endpoint or third-party runtime needed."""
import json
import runpy
import sqlite3
import shutil
import unittest
from contextlib import closing
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4


worker = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'packages/testing/dsh/evalscope-worker.py'))


class EvalScopeTest(unittest.TestCase):
    def setUp(self):
        # Inherit the workspace ACL (Windows sandbox denies the private ACL
        # applied by TemporaryDirectory). Only clean up our own new directory.
        self.root = Path(__file__).resolve().parent / ('evalscope-fixture-' + str(uuid4()))
        self.root.mkdir()
        self.addCleanup(shutil.rmtree, self.root)
        self.payload = dict(runId=str(uuid4()), cwd=str(self.root), modelConfig='demo',
                            performance=dict(concurrency=1, numPrompts=2))
        self.file = self.root / 'evalscope-models.json'
        self.config = dict(url='http://localhost:8000/v1/chat/completions', model='demo')
        self.file.write_text(json.dumps({'demo': self.config}), encoding='utf-8')
        self.summary = {'Concurrency': 1, 'Total Requests': 2, 'Success Requests': 2, 'Failed Requests': 0,
                        'Req Throughput (req/s)': 2, 'Output Throughput (tok/s)': 20}
        self.rows = [{'Percentiles': '50%', 'Latency (s)': 0.4, 'TTFT (ms)': 50},
                     {'Percentiles': '95%', 'Latency (s)': 0.6, 'TTFT (ms)': 100}]
        key = 'parallel_1_number_2'
        self.result = {key: dict(metrics=SimpleNamespace(to_dict=lambda: self.summary),
                                 percentiles=SimpleNamespace(to_list=lambda: self.rows))}
        db = self.root / 'raw' / key / 'benchmark_data.db'
        db.parent.mkdir(parents=True)
        self.db = db
        with closing(sqlite3.connect(db)) as con:
            con.execute('CREATE TABLE result(success,is_stream,prompt_tokens,completion_tokens,first_chunk_latency,latency)')
            con.execute('INSERT INTO result VALUES (1,1,12,10,0.05,0.4),(1,1,12,10,0.1,0.6)')
            con.commit()

    def collect(self):
        return worker['collect'](self.root, self.payload, self.result)

    def test_fixed_budget(self):
        args = worker['configuration'](self.payload)
        self.assertEqual((args['parallel'], args['number'], args['max_tokens']), ([1], [2], 128))
        self.assertTrue(args['stream'] and args['apply_chat_template'] and args['no_test_connection'])
        self.assertEqual(args['warmup_num'], 1)
        self.assertFalse(args['prompt'].startswith('@'))
        self.assertNotIn('api_key', args)

    def test_rejects_unsafe_configuration(self):
        for change in [{'url': 'http://a:b@host/v1/chat/completions'}, {'url': self.config['url']+'?key=abc'},
                       {'api_key': 'abc'}, {'prompt': '@file'}, {'model': 'a\nb'}]:
            self.file.write_text(json.dumps({'demo': dict(self.config, **change)}), encoding='utf-8')
            with self.assertRaises(ValueError):
                worker['configuration'](self.payload)

    def test_rejects_invalid_load(self):
        for c, n in [(True, 2), (0, 2), (65, 65), (2, 1), (1, 257), (1, 2.0)]:
            with self.assertRaises(ValueError):
                worker['configuration'](dict(self.payload, performance=dict(concurrency=c, numPrompts=n)))

    def test_aime_requires_exact_questions_and_no_prompt_fallback(self):
        self.payload['dataset'] = 'evalscope_aime2024'
        args = worker['configuration'](self.payload)
        self.assertEqual(args['dataset'], 'custom')
        self.assertNotIn('prompt', args)
        (self.root / 'aime2024.jsonl').write_text('wrong')
        with self.assertRaises(ValueError):
            worker['questions'](self.payload)
        with closing(sqlite3.connect(self.db)) as con:
            con.execute('ALTER TABLE result ADD COLUMN request TEXT')
            for i, text in enumerate(['B', 'A'], 1):
                con.execute('UPDATE result SET request=? WHERE rowid=?',
                            (json.dumps(dict(messages=[dict(role='user', content=text)])), i))
            con.commit()
        with self.assertRaises(ValueError):
            worker['collect'](self.root, self.payload, self.result, ['A', 'A'])
        result = worker['collect'](self.root, self.payload, self.result, ['A', 'B'])
        self.assertEqual(result['performanceEvidence']['matchedPrompts'], 2)
        self.assertEqual(result['metrics'][0]['dataset'], self.payload['dataset'])

    def test_evidence(self):
        result = self.collect()
        self.assertEqual(result['performanceEvidence']['successful'], 2)
        self.assertEqual({m['metric']: m['value'] for m in result['metrics']}, {
            'ttft_p50': 50, 'ttft_p95': 100, 'e2e_p50': 400, 'e2e_p95': 600,
            'request_throughput': 2, 'output_throughput': 20})
        for metric in result['metrics']:
            self.assertTrue((self.root / metric['source']).is_file())
            self.assertEqual(metric['dataset'], 'evalscope_prompt')
            self.assertIn('/performances/dsh_perf_' + self.payload['runId'].replace('-', '') + '/', metric['source'])

    def test_invalid_summary_and_percentiles(self):
        for key, value in [('Concurrency', 2), ('Total Requests', 1), ('Success Requests', True),
                           ('Failed Requests', 1), ('Output Throughput (tok/s)', float('nan')),
                           ('Req Throughput (req/s)', -1)]:
            original = self.summary[key]
            self.summary[key] = value
            with self.assertRaises(ValueError):
                self.collect()
            self.summary[key] = original
        self.rows[0]['TTFT (ms)'] = 49
        with self.assertRaises(ValueError):
            self.collect()
        self.rows.append(self.rows[0])
        with self.assertRaises(ValueError):
            self.collect()

    def test_invalid_samples(self):
        with closing(sqlite3.connect(self.db)) as con:
            for sql in ['UPDATE result SET is_stream=0', 'UPDATE result SET completion_tokens=0',
                        'UPDATE result SET completion_tokens=129', 'DELETE FROM result']:
                con.execute(sql)
                con.commit()
                with self.assertRaises(ValueError):
                    self.collect()
                if sql.startswith('UPDATE'):
                    con.execute('UPDATE result SET is_stream=1,completion_tokens=10')
                    con.commit()


if __name__ == '__main__':
    unittest.main()
