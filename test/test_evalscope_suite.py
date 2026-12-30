import json
import runpy
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

worker = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'packages/testing/dsh/evalscope-worker.py'))


class CharTokenizer:
    def encode(self, text, **kwargs):
        return list(text)

    def decode(self, tokens, **kwargs):
        return ''.join(tokens)

    def apply_chat_template(self, messages, **kwargs):
        return list('chat' + messages[0]['content'])


class Metrics:
    def to_dict(self):
        return {'Concurrency': 2, 'Total Requests': 2, 'Success Requests': 2, 'Failed Requests': 0,
                'Req Throughput (req/s)': 1, 'Output Throughput (tok/s)': 3, 'Total Throughput (tok/s)': 153}


class SuiteTests(unittest.TestCase):
    def test_live_progress_counts_interleaved_results_without_prompt_data(self):
        import asyncio
        from types import SimpleNamespace
        events = []

        async def consume(queue):
            while not queue.empty():
                item = await queue.get()
                self.assertEqual(item.private, 'secret')
                queue.task_done()
            return 'original result'

        async def run():
            pipeline = SimpleNamespace(statistic_benchmark_metric=consume)
            queue = asyncio.Queue()
            for warm, ok in [(True, True), (False, True), (True, True), (False, False)]:
                queue.put_nowait(SimpleNamespace(is_warmup=warm, is_transition=False, success=ok,
                                                first_chunk_latency=.125, completion_tokens=8, private='secret'))
            original = worker['observe_results'](pipeline, dict(count=2, warmupNum=2),
                                                 lambda **event: events.append(event))
            self.assertIs(original, consume)
            self.assertEqual(await pipeline.statistic_benchmark_metric(queue), 'original result')
            await queue.join()
        asyncio.run(run())
        self.assertEqual(len(events), 2)
        live = events[-1]['progress']['live']
        self.assertEqual((live['warm'], live['completed'], live['failed'], live['ttft']), (2, 2, 1, 125))
        self.assertNotIn('secret', json.dumps(events))

    def test_large_stage_limits_and_file_descriptors(self):
        from types import SimpleNamespace
        args = dict(model='demo', url='http://localhost/v1/chat/completions')
        point = dict(c=4096, count=32768, cursor=0, warm=False)
        load = dict(total=262144, identity=None, suite=dict(source='repeat', lengths=[], output=128))
        def inputs(**updates):
            payload = dict(cwd='.', performance=dict(load, point={**point, **updates}))
            return worker['suite_inputs'](payload, args)
        with patch.dict(worker['suite_inputs'].__globals__, check_socket_capacity=lambda c: None):
            self.assertEqual(len(inputs()[0]), 32768)
            self.assertEqual(len(inputs(warm=True, count=4096)[0]), 4096)
            for bad in (dict(c=4097), dict(count=32769), dict(count=4097, warm=True), dict(count=4095)):
                with self.assertRaises(ValueError):
                    inputs(**bad)
            load['total'] += 1
            with self.assertRaises(ValueError):
                inputs()
        resource = SimpleNamespace(RLIMIT_NOFILE=7, RLIM_INFINITY=-1, getrlimit=lambda key: (512, 1024))
        with patch.dict('sys.modules', resource=resource), patch('sys.platform', 'linux'), patch('os.listdir', return_value=['0','1','2','3']):
            with self.assertRaises(worker['DirectError']) as caught:
                worker['check_socket_capacity'](768)
            self.assertEqual(caught.exception.result,dict(failure='suite-fds',target=768,actual=509))

    def test_768_concurrency_verifies_all_3072_sqlite_rows_and_rejects_extras(self):
        n = 3072
        key = 'parallel_768_number_3072'
        class LargeMetrics(Metrics):
            def to_dict(self):
                return {**super().to_dict(), 'Concurrency':768, 'Total Requests':n, 'Success Requests':n}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            out = root / 'raw' / key
            out.mkdir(parents=True)
            texts = [str(i) for i in range(n)]
            def collect():
                return worker['suite_collect'](root, {key:{'metrics':LargeMetrics()}},
                    dict(point=dict(c=768,count=n),suite=dict(output=3,exact=True)),texts,None,'a'*64)
            with closing(sqlite3.connect(out / 'benchmark_data.db')) as db:
                db.execute('CREATE TABLE result(success,is_stream,prompt_tokens,completion_tokens,first_chunk_latency,latency,cached_tokens,request)')
                db.executemany('INSERT INTO result VALUES(1,1,100,3,0.1,0.2,0,?)',
                               [(json.dumps(dict(messages=[dict(role='user',content=x)])),) for x in texts])
                db.commit()
                self.assertEqual(collect()['point']['success'],n)
                db.execute('INSERT INTO result SELECT * FROM result LIMIT 1')
                db.commit()
                self.assertEqual(collect()['failure'],'suite-length')

    def test_direct_fixed_questions_and_template(self):
        import base64
        import sys
        import zlib
        from types import SimpleNamespace
        from unittest.mock import MagicMock
        data = Path(__file__).resolve().parents[1] / 'packages/testing/skills/llm-serving-perf/questions.json'
        s = dict(source='gsm8k', lengths=[131072], weights=[100], output=1024, seed=1,
                 serviceUrl='test', thinking=False, exact=True, prefixes=1, share=90)
        point = dict(c=1, count=1, cursor=0, group='single', round=1)
        load = dict(suite=s, point=point, total=1, identity=None,
                    questions=base64.b64encode(zlib.compress(data.read_bytes())).decode())
        tokenizer = CharTokenizer()
        tokenizer.is_fast = True
        tokenizer.chat_template = '{% if enable_thinking %}think{% endif %}'
        tokenizer.apply_chat_template = MagicMock(wraps=tokenizer.apply_chat_template)
        tokenizer.backend_tokenizer = SimpleNamespace(to_str=lambda: 'tok')
        auto = MagicMock()
        auto.from_pretrained.return_value = tokenizer
        with tempfile.TemporaryDirectory() as directory:
            cwd = Path(directory).resolve()
            model = '/models'
            (cwd / 'tokenizers' / '%2Fmodels').mkdir(parents=True)
            payload = dict(runId='test', modelConfig=model, performance=load, cwd=cwd)
            with patch.dict(sys.modules, transformers=SimpleNamespace(AutoTokenizer=auto)), \
                 patch.dict(worker['suite_inputs'].__globals__, context_limit=lambda *_: 140000):
                args = dict(model=model, url='test')
                prompts, lengths, _ = worker['suite_inputs'](payload, args)
            self.assertEqual(args['extra_args']['chat_template_kwargs'], {'enable_thinking': False})
            for call in tokenizer.apply_chat_template.call_args_list:
                self.assertIs(call.kwargs['enable_thinking'], False)
                self.assertNotIn('thinking', call.kwargs)
            self.assertEqual(lengths, [131072])
            self.assertEqual(len(prompts[0])+4, 131072)

    def test_oscillation_repaired_and_impossible_length_diagnosed(self):
        class BoundaryTokenizer(CharTokenizer):
            def decode(self, tokens, **kwargs):
                return 'x' * (len(tokens) // 2 * 2)

        s = dict(weights=[100], lengths=[200], share=90, prefixes=1, seed=7, thinking=False)
        point = dict(c=1, count=1, cursor=0, group='none', round=1)
        def generate(tokenizer):
            return worker['fixed_texts'](tokenizer, ['abcde'*20], s, point, 'salt')
        texts, _ = generate(BoundaryTokenizer())
        self.assertEqual(len(texts[0])+4, 200)
        self.assertEqual(texts, generate(BoundaryTokenizer())[0])

        class OddTokenizer(CharTokenizer):
            def apply_chat_template(self, messages, **kwargs):
                return range((len(messages[0]['content'])//2)*2+5)

        for group, part, target in [('none','input',200), ('single','prefix',180)]:
            point['group'] = group
            with self.assertRaises(worker['DirectError']) as caught:
                generate(OddTokenizer())
            result = caught.exception.result
            self.assertEqual(result['failure'], 'suite-'+part)
            self.assertEqual(result['target'], target)
            self.assertEqual(abs(result['actual']-target), 1)
            self.assertEqual(result['sample'], 1)

    def test_template_error_does_not_expose_input(self):
        class Broken(CharTokenizer):
            chat_template = '{% if thinking %}'
            def apply_chat_template(self, messages, **kwargs):
                raise RuntimeError('private prompt')
        self.assertEqual(worker['template_options'](Broken(), True), {'thinking': True})
        with self.assertRaises(worker['DirectError']) as caught:
            worker['fixed_texts'](Broken(), ['x'*50], dict(weights=[100], lengths=[200], seed=1, thinking=False),
                                  dict(c=1, count=1, cursor=0, group='none', round=1), 'salt')
        self.assertEqual(caught.exception.result, {'failure':'suite-template'})

    def test_native_warmup_runs_once_and_only_formal_prompts_are_verified(self):
        from unittest.mock import Mock
        benchmark = Mock(return_value={})
        stage = worker['benchmark_stage']
        load = dict(point=dict(warmupNum=2, count=3))
        with patch.dict(stage.__globals__, suite_collect=Mock()) as scope:
            stage(benchmark, Path('out'), dict(number=[3], parallel=[2], model='m', url='u'), load,
                  ['a', 'b', 'c', 'd', 'e'], [1, 2, 3, 4, 5], 'identity', Mock())
            benchmark.assert_called_once_with(dict(number=[3], parallel=[2], model='m', url='u', outputs_dir='out', warmup_num=2))
            scope['suite_collect'].assert_called_once_with(Path('out'), {}, load, ['c', 'd', 'e'], [3, 4, 5], 'identity')

    def test_command_inputs_keep_only_runtime_fields(self):
        args = dict(model='/models', url='http://10.1.2.3:8000/v1/chat/completions',
                    max_prompt_length=901, extra_args={'chat_template_kwargs': {'enable_thinking':False}},
                    api_key='not-for-display', prompt='private')
        self.assertEqual(worker['command_inputs'](args), dict(
            model='/models', url=args['url'], maxPromptLength=901, thinkingKey='enable_thinking'))

    def test_openai_direct_model_and_optional_context(self):
        url = 'http://10.1.2.3:8000/v1/chat/completions'
        args = worker['direct_endpoint']('/models', url)
        self.assertEqual(args['model'], '/models')
        for host in ['127.0.0.1', '169.254.169.254', 'localhost', 'user@host', '224.0.0.1']:
            with self.assertRaises(ValueError):
                worker['direct_endpoint']('/models', url.replace('10.1.2.3', host))
        for rows in [[], [{'id':'/models'}]]:
            with patch.dict(worker['context_limit'].__globals__, service_models=lambda _: rows):
                self.assertIsNone(worker['context_limit'](args, 2048))

    def test_modelarts_route(self):
        from unittest.mock import MagicMock
        url = 'http://113.46.2.168/v2/infer/11111111-2222-3333-4444-555555555555/v1/chat/completions'
        model = 'DeepSeek-V4.1-Flash'
        args = worker['direct_endpoint'](model, url)
        with self.assertRaises(ValueError):
            worker['direct_endpoint'](model, url.replace('113.46.2.168', '127.0.0.1'))
        conn = MagicMock()
        reply = conn.getresponse.return_value.__enter__.return_value
        reply.status = 200
        reply.read.return_value = json.dumps({'data':[dict(id=model, max_model_len=140000)]}).encode()
        with patch('http.client.HTTPConnection', return_value=conn):
            self.assertEqual(worker['context_limit'](args, 132096), 140000)
            conn.request.assert_called_once_with('GET', '/v2/infer/11111111-2222-3333-4444-555555555555/v1/models')
            with self.assertRaises(ValueError):
                worker['context_limit'](args, 150000)

    def test_prompts_distinct_cache_prefix_shared_across_warmup_only(self):
        s = dict(weights=[60, 40], lengths=[200, 400], share=90, prefixes=2, seed=7, thinking=False)
        point = dict(c=2, count=5, cursor=0, group='multi', round=1)
        def prompts(**changes):
            return worker['fixed_texts'](CharTokenizer(), ['abcde'*20], s, {**point, **changes}, 'salt')
        first, sizes = prompts()
        native, mixed = prompts(warmupNum=1)
        self.assertEqual(len(set(native)), 6)
        self.assertEqual(mixed[1:], sizes)
        formal, _ = prompts(cursor=5)
        self.assertEqual(sorted(sizes), [200]*3+[400]*2)
        self.assertEqual([len(x)+4 for x in first], sizes)
        self.assertEqual(first[0][:176], formal[0][:176])
        self.assertNotEqual(first[0][:176], first[1][:176])
        self.assertNotEqual(first[0][:176], prompts(c=4)[0][0][:176])
        self.assertTrue(set(first).isdisjoint(formal))

    def test_only_questions_and_identity_frozen(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            source = root / 'gsm8k.jsonl'
            source.write_text(''.join(json.dumps(dict(question=str(i), answer='hidden'))+'\n' for i in range(6)))
            args = dict(model='demo', url='http://localhost/v1/chat/completions')
            payload = dict(cwd=str(root), performance=dict(total=6, identity=None,
                           suite=dict(source='gsm8k', lengths=[], output=128), point=dict(count=2, c=1, cursor=2)))
            texts, _, digest = worker['suite_inputs'](payload, args)
            self.assertEqual(texts, ['2','3'])
            payload['performance']['total'] = 7
            with self.assertRaises(worker['DirectError']) as caught:
                worker['suite_inputs'](payload, args)
            self.assertEqual(caught.exception.result, dict(failure='suite-quantity', target=7, actual=6))
            payload['performance']['total'] = 6
            payload['performance']['identity'] = digest
            with self.assertRaises(ValueError):
                worker['suite_inputs'](payload, {**args,'model':'other'})

    def test_verify_evidence_per_prompt(self):
        key = 'parallel_2_number_2'
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            out = root / 'raw' / key
            out.mkdir(parents=True)
            with closing(sqlite3.connect(out / 'benchmark_data.db')) as db:
                db.execute('CREATE TABLE result(success,is_stream,prompt_tokens,completion_tokens,first_chunk_latency,latency,cached_tokens,request)')
                for i in (1, 2):
                    request = json.dumps(dict(messages=[dict(role='user', content=str(i))]))
                    db.execute('INSERT INTO result VALUES(1,1,?,3,?,?,?,?)', (100*i, i/10, i/10+.1, 50*i, request))
                db.commit()
            def collect(texts):
                return worker['suite_collect'](root, {key:{'metrics':Metrics()}},
                    dict(point=dict(c=2,count=2),suite=dict(output=3,exact=True)),texts,[100,200],'a'*64)
            row = collect(['1','2'])['point']
            self.assertAlmostEqual(row['tpot']['p95'],50)
            self.assertEqual(row['ttft']['p95'],200)
            self.assertEqual(row['cache'],50)
            self.assertEqual([b['tokens'] for b in row['buckets']],[100,200])
            self.assertEqual(collect(['2','1'])['failure'],'suite-length')

    def test_context_before_load(self):
        with patch('http.client.HTTPConnection') as client:
            response = client.return_value.getresponse.return_value.__enter__.return_value
            response.status = 200
            response.read.return_value = b'{"data":[{"id":"demo","max_model_len":2048}]}'
            args = dict(url='http://localhost/v1/chat/completions', model='demo')
            self.assertEqual(worker['context_limit'](args,2048),2048)
            with self.assertRaises(worker['DirectError']) as caught:
                worker['context_limit'](args,2049)
            self.assertEqual(caught.exception.result, dict(failure='suite-context', target=2049, actual=2048))


if __name__ == '__main__':
    unittest.main()
