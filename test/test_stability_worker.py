"""No network, wall-clock sleeps, real evaluator or model service required."""
import json
import runpy
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch
from urllib.parse import urlsplit
from uuid import uuid4


worker = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'packages/testing/dsh/stability-worker.py'))


class Clock:
    def __init__(self):
        self.now = 17_000_000_000

    def read(self):
        return self.now

    def sleep(self, seconds):
        self.now += round(seconds * 1_000_000_000)


class StabilityTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.file = self.root / 'evalscope-models.json'
        self.config = {'url': 'https://endpoint.invalid:8080/v1/chat/completions', 'model': 'secret-model'}
        self.file.write_text(json.dumps({'demo': self.config}), encoding='utf-8')
        self.payload = dict(runId=str(uuid4()), cwd=str(self.root), modelConfig='demo',
                            stability=dict(durationSeconds=10, intervalSeconds=2, windowSeconds=10, maxConsecutiveErrors=2))
        self.messages = []
        self.clock = Clock()
        self.stop_file = self.root / ('dsh-stability-' + self.payload['runId'] + '.stop')
        self.addCleanup(lambda: self.stop_file.unlink(missing_ok=True))

    def emit(self, **msg):
        self.messages.append(msg)

    def run_script(self, responses, payload=None, stop_after=None):
        actions = iter(responses)
        calls = []

        def request(url, model, deadline, clock):
            self.assertLess(clock(), deadline)
            seconds, code = next(actions)
            self.clock.sleep(seconds)
            if stop_after is not None and len(calls) + 1 == stop_after:
                self.write_stop()
            calls.append(code)
            return code

        return worker['measure'](payload or self.payload, (None, None), self.emit,
                                 request, self.clock.read, self.clock.sleep, self.stop_file)

    def write_stop(self):
        self.stop_file.parent.mkdir(parents=True,exist_ok=True)
        self.stop_file.write_bytes(b'stop')
        self.stop_file.chmod(0o600)

    def test_reject_unknown_fields_unsafe_mapping_and_limits(self):
        self.assertEqual(worker['configuration'](self.payload), (urlsplit(self.config['url']), 'secret-model'))
        for fields in [{'runId': '../other'}, {'url': self.config['url']}, {'modelConfig': 'wrong'}, {'cwd': '.'}]:
            with self.assertRaises(ValueError):
                worker['configuration'](dict(self.payload, **fields))
        for fields in [{'durationSeconds': 9}, {'durationSeconds': 86401}, {'durationSeconds': 7201},
                       {'durationSeconds': 1441}, {'intervalSeconds': 0}, {'intervalSeconds': 11},
                       {'intervalSeconds': 1.5}, {'windowSeconds': 11}, {'windowSeconds': 9},
                       {'maxConsecutiveErrors': True}, {'maxConsecutiveErrors': 0},
                       {'maxConsecutiveErrors': 21}, {'max_tokens': 100}]:
            with self.assertRaises(ValueError):
                worker['configuration'](dict(self.payload, stability=dict(self.payload['stability'], **fields)))
        for fields in [{'url': 'https://user:pass@test/v1/chat/completions'}, {'url': self.config['url']+'?key=x'},
                       {'url': 'http://test:65536/v1/chat/completions'}, {'model': 'a\nb'}, {'api_key': 'abc'}]:
            self.file.write_text(json.dumps({'demo': dict(self.config, **fields)}), encoding='utf-8')
            with self.assertRaises(ValueError):
                worker['configuration'](self.payload)
        self.file.write_text('{"demo":{},"demo":{}}', encoding='utf-8')
        with self.assertRaises(ValueError):
            worker['configuration'](self.payload)

    def test_steady_cadence_and_recovery(self):
        evidence = self.run_script([(0.2, c) for c in ['ok', 'http', 'ok', 'invalid', 'ok']])
        self.assertEqual(evidence['stopReason'], 'duration')
        self.assertEqual(evidence['elapsedMs'], 10000)
        self.assertEqual([s['atMs'] for s in evidence['samples']], [0, 2000, 4000, 6000, 8000])
        self.assertEqual([s['latencyMs'] for s in evidence['samples']], [200] * 5)
        self.assertEqual(self.messages, [{'phase': 'evaluating', 'progress': {'completed': 1, 'failed': 0, 'elapsedMs': 200}}])

    def test_manual_stop_finishes_inflight_and_prevents_next_request(self):
        result=self.run_script([(2.5,'ok'),(0.5,'http'),(0.1,'ok')],stop_after=2)
        self.assertEqual(result['stopReason'],'manual')
        self.assertEqual([s['code'] for s in result['samples']],['ok','http'])
        self.assertEqual([s['atMs'] for s in result['samples']],[0,2500])
        self.assertFalse(self.stop_file.exists())

    def test_manual_stop_during_cadence_wait_is_polled_without_request(self):
        sleeps=[]
        def sleep(seconds):
            self.clock.sleep(seconds)
            sleeps.append(seconds)
            if len(sleeps)==1:self.write_stop()
        actions=iter([(0.1,'ok'),(0.1,'http')])
        def request(*_):
            sec,code=next(actions);self.clock.sleep(sec);return code
        result=worker['measure'](self.payload,(None,None),self.emit,request,self.clock.read,sleep,self.stop_file)
        self.assertEqual(result['stopReason'],'manual')
        self.assertEqual(len(result['samples']),1)
        self.assertEqual(sleeps,[1])

    def test_no_catchup_and_no_restart_after_deadline(self):
        result = self.run_script([(3.5, 'ok'), (0.1, 'ok'), (6, 'ok')])
        self.assertEqual([s['atMs'] for s in result['samples']], [0, 3500, 5500])
        self.assertEqual(result['elapsedMs'], 11500)
        self.assertEqual(result['stopReason'], 'duration')
        self.assertEqual(self.run_script([(0.1, 'ok'), (8, None)])['samples'],
                         [dict(atMs=0, latencyMs=100, code='ok', ok=True)])

    def test_stop_immediately_at_consecutive_error_limit(self):
        result = self.run_script([(0.1, 'timeout'), (0.1, 'ok'), (0.1, 'network'), (0.2, 'invalid')])
        self.assertEqual(result['elapsedMs'], 6200)
        self.assertEqual(result['stopReason'], 'consecutive_errors')
        self.assertEqual([s['ok'] for s in result['samples']], [False, True, False, False])

    def test_longest_protocol_fits_host_limit(self):
        payload = dict(self.payload, stability=dict(durationSeconds=86400, intervalSeconds=24,
                                                    windowSeconds=600, maxConsecutiveErrors=20))
        result = self.run_script([(14.999, 'network' if i % 20 else 'ok') for i in range(3600)], payload)
        self.assertEqual(len(result['samples']), 3600)
        times = [m['progress']['elapsedMs'] for m in self.messages]
        self.assertTrue(all(b-a >= 10000 for a, b in zip(times, times[1:])))
        self.emit(result={'stabilityEvidence': result})
        self.assertLess(sum(len(json.dumps(m, separators=(',', ':'))) + 1 for m in self.messages), 512 * 1024)

    def test_http_contract_timeout_no_proxy_redirect_or_retry(self):
        module = worker['http'].client
        with patch.dict(worker['probe'].__globals__, {'signal': Mock()}) as values, \
                patch.object(module, 'HTTPSConnection') as connection:
            client = connection.return_value
            response = client.getresponse.return_value.__enter__.return_value
            response.status = 200
            response.read.return_value = b'{"model":"secret-model","choices":[{"message":{"content":"private"}}]}'
            endpoint = worker['configuration'](self.payload)

            def once(code):
                connection.reset_mock()
                self.assertEqual(worker['probe'](*endpoint, self.clock.read()+1000, self.clock.read), code)
                connection.assert_called_once_with('endpoint.invalid', 8080, timeout=15)
                client.close.assert_called_once()
                client.request.assert_called_once()
                self.assertEqual(values['signal'].setitimer.call_args.args[-1], 0)

            once('ok')
            method, path, body, headers = client.request.call_args.args
            self.assertEqual((method, path), ('POST', '/v1/chat/completions'))
            self.assertFalse(json.loads(body)['stream'])
            self.assertEqual(json.loads(body)['max_tokens'], 32)
            self.assertNotIn('Authorization', headers)
            for data in [b'not json', b'{}', b'{"model":"other","choices":[{"message":{"content":"hello"}}]}',
                         b'{"model":"secret-model","choices":[{"message":{"content":" "}}]}',
                         b'{"model":"secret-model","choices":[]}', b'x' * (256 * 1024 + 1)]:
                response.read.return_value = data
                once('invalid')
            response.status = 302
            once('http')
            client.getresponse.side_effect = TimeoutError()
            once('timeout')
            client.getresponse.side_effect = OSError('private')
            once('network')
            connection.reset_mock()
            client.connect.side_effect = lambda: self.clock.sleep(0.5)
            self.assertIsNone(worker['probe'](*endpoint, self.clock.read()+1000, self.clock.read))
            client.request.assert_not_called()
            client.close.assert_called_once()

    def test_artifacts_redacted_fail_closed_and_no_replay(self):
        runner = Mock(side_effect=lambda *_: self.run_script([(0.1, 'ok')] * 5))
        execute = worker['execute']
        execute(self.payload, self.emit, self.root, runner)
        summary = self.root / ('dsh-stability-' + self.payload['runId']) / 'summary.json'
        self.assertEqual(json.loads(summary.read_text()), self.messages[-1]['result']['stabilityEvidence'])
        self.assertNotRegex(json.dumps(self.messages), 'secret-model|endpoint.invalid|messages|content')
        execute(self.payload, self.emit, self.root, runner)
        self.assertEqual(self.messages[-1], {'result': {'failure': 'stability-result'}})
        execute(dict(self.payload, modelConfig='other'), self.emit, self.root, runner)
        self.assertEqual(self.messages[-1], {'result': {'failure': 'stability-config'}})
        runner.assert_called_once()


if __name__ == '__main__':
    unittest.main()
