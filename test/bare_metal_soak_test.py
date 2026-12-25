import contextlib
import importlib.util
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location('soak', Path(__file__).resolve().parents[1] /
                                              'packages/testing/dsh/soak-worker.py')
soak = importlib.util.module_from_spec(spec)
spec.loader.exec_module(soak)


class SoakTest(unittest.TestCase):
    def setUp(self):
        stack = contextlib.ExitStack()
        self.addCleanup(stack.close)
        stack.enter_context(contextlib.chdir(stack.enter_context(tempfile.TemporaryDirectory())))
        stack.enter_context(patch.object(soak.time, 'sleep'))
        stack.enter_context(patch.object(soak, 'health', return_value=100))
        self.events = stack.enter_context(patch.object(soak, 'emit'))
        self.args = dict(binary='evalscope', url='http://service', model='model', data='small.jsonl',
                         output=1024, parallel=512, number=1000000, ignoreEos=False, seconds=0,
                         interval=30, stall=60, health='http://service/health', reserve=0)

    def test_two_rounds_then_stop(self):
        calls = []
        def spawn(cmd, **options):
            calls.append(cmd)
            self.assertTrue(options['start_new_session'])
            self.assertEqual(cmd[cmd.index('--parallel') + 1], '512')
            self.assertEqual(cmd[cmd.index('--number') + 1], '1000000')
            self.assertEqual(cmd[cmd.index('--dataset-path') + 1], 'small.jsonl')
            folder = Path(cmd[cmd.index('--outputs-dir') + 1])
            (folder/'benchmark_summary.json').write_text('{"Success Requests":1000000,"Failed Requests":0}')
            return Mock(returncode=0, poll=Mock(return_value=0))

        self.assertEqual(soak.run(self.args, lambda: len(calls) == 2, spawn), 'stopped')
        self.assertEqual(self.events.call_args.kwargs['completed'], 2000000)

    def test_progress_windows(self):
        folder = Path.cwd()
        with contextlib.closing(sqlite3.connect('benchmark_data.db')) as db:
            db.execute('create table result(success,first_chunk_latency,time_per_output_token)')
            db.executemany('insert into result values(?,?,?)', [(1,2,.02),(1,4,.01),(0,None,None)])
            db.commit()
            p = soak.window(folder, 0)
            self.assertEqual(p, dict(count=3, failed=1, offset=3, ttft=3000, tpot=15))
            self.assertEqual(soak.window(folder, p['offset'])['count'], 0)

    def test_errors_do_not_loop(self):
        spawn = Mock(side_effect=[Mock(returncode=1, poll=Mock(return_value=1))])
        self.assertEqual(soak.run(self.args, lambda: False, spawn), 'evalscope_error')
        spawn.assert_called_once()

    def test_stop_in_flight(self):
        child = Mock(pid=42, poll=Mock(return_value=None))
        spawn = Mock(return_value=child)
        with patch.object(soak.os, 'killpg', create=True) as kill:
            soak.run(self.args, lambda: spawn.called, spawn)
            kill.assert_called_once_with(42, soak.signal.SIGTERM)
            child.wait.assert_called_once()

    def test_disk(self):
        self.args['reserve'] = 10
        with patch.object(soak.shutil, 'disk_usage', return_value=Mock(free=1)):
            self.assertEqual(soak.run(self.args, lambda: False), 'low_disk')


if __name__ == '__main__':
    unittest.main()
