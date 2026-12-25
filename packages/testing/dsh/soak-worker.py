"""Fixed POC worker. Only the load role starts EvalScope."""
import base64
import contextlib
import json
import os
from pathlib import Path
import shutil
import signal
import sqlite3
import statistics
import subprocess
import sys
import time
import urllib.request
import uuid

# Both urllib probes and the isolated EvalScope interpreter must check the
# resolved socket address, including DNS changes and redirect destinations.
GUARD = """
import sys
from urllib.parse import urlsplit
from ipaddress import ip_address, ip_network
def guard(endpoint):
    parsed = urlsplit(endpoint)
    port = parsed.port or (443 if parsed.scheme == 'https' else 80)
    def check(event, args):
        if event != 'socket.connect' or not isinstance(args[1], tuple):
            return
        address = args[1]
        ip = ip_address(address[0])
        if ip.version == 6 and ip.ipv4_mapped:
            ip = ip.ipv4_mapped
        internal = any(ip in ip_network(net) for net in ('10.0.0.0/8','172.16.0.0/12','192.168.0.0/16','fc00::/7'))
        if (address[1] != port or ip.is_multicast or ip.is_reserved or ip.is_loopback or ip.is_link_local
                or ip.is_unspecified or not (ip.is_global or internal)):
            raise PermissionError()
    sys.addaudithook(check)
"""
CLI = GUARD + """
guard(sys.argv[sys.argv.index('--url')+1])
from evalscope.cli.cli import run_cmd
run_cmd()
"""

def emit(**point):
    print(json.dumps(dict(at=int(time.time()*1000), **point), allow_nan=False), flush=True)


def inspect_node(accelerator):
    lines = [Path('/proc/stat').read_text().splitlines()[0]]
    lines.extend(line for line in Path('/proc/meminfo').read_text().splitlines()
                 if line.startswith(('MemTotal:', 'MemAvailable:')))
    if accelerator:
        try:
            raw = subprocess.check_output(['npu-smi', 'info'], timeout=10, text=True)
            for line in raw.splitlines():
                if 'process' in line.lower():
                    break
                lines.append(line)
        except (OSError, subprocess.SubprocessError):
            pass
    emit(raw='\n'.join(lines))


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def health(url):
    try:
        with urllib.request.build_opener(NoRedirect).open(url, timeout=4) as response:
            return 100 if response.status == 200 else 0
    except OSError:
        return 0


def command(cfg, folder):
    return [cfg['binary'], '-I', '-c', CLI, 'perf', '--api', 'openai', '--url', cfg['url'],
            '--model', cfg['model'], '--stream', '--dataset', 'line_by_line',
            '--dataset-path', cfg['data'], '--max-tokens', str(cfg['output']),
            '--parallel', str(cfg['parallel']), '--number', str(cfg['number']),
            '--db-commit-interval', '1', '--max-prompt-length', '16777216', '--outputs-dir', str(folder),
            '--extra-args', json.dumps({'ignore_eos': cfg['ignoreEos']})]


def window(folder, offset):
    path = next(folder.rglob('benchmark_data.db'), None)
    if not path:
        return None
    try:
        with contextlib.closing(sqlite3.connect(path.as_uri()+'?mode=ro', uri=True, timeout=1)) as db:
            rows = db.execute('SELECT rowid,success,first_chunk_latency,time_per_output_token '
                              'FROM result WHERE rowid>? ORDER BY rowid', (offset,)).fetchall()
    except sqlite3.Error:
        return None
    def p50(i):
        values = [row[i] for row in rows if row[1] and row[i] and row[i] > 0]
        return round(statistics.median(values)*1000, 3) if values else None
    return dict(offset=rows[-1][0] if rows else offset, count=len(rows),
                failed=sum(not row[1] for row in rows), ttft=p50(2), tpot=p50(3))


def terminate(child):
    if child.poll() is None:
        try:
            os.killpg(child.pid, signal.SIGTERM)
            child.wait(timeout=15)
        except subprocess.TimeoutExpired:
            os.killpg(child.pid, signal.SIGKILL)
            child.wait()
        except ProcessLookupError:
            child.wait()


def run(cfg, stop, spawn=subprocess.Popen):
    deadline = time.monotonic()+cfg['seconds']
    rounds = completed = failed = 0
    child = None
    try:
        while True:
            now = time.monotonic()
            reason = ('stopped' if stop() else 'completed' if cfg['seconds'] and now >= deadline
                      else 'low_disk' if shutil.disk_usage('.').free < cfg['reserve']*2**30 else None)
            if child is None:
                if reason:
                    return reason
                rounds += 1
                folder = Path.cwd()/('round-'+str(rounds))
                folder.mkdir()
                with (folder/'perf.log').open('xb') as log:
                    child = spawn(command(cfg, folder), stdout=log, stderr=subprocess.STDOUT,
                                  start_new_session=True)
                offset = counted = errors = 0
                last = progress = now
                next_check = now+cfg['interval']
                emit(round=rounds, completed=completed, failed=failed, health=health(cfg['health']))
            done = child.poll() is not None
            if reason or done or now >= next_check:
                if reason:
                    terminate(child)
                    child = None
                sample = window(folder, offset)
                point = {}
                if sample is not None:
                    offset = sample['offset']
                    counted += sample['count']
                    errors += sample['failed']
                    if sample['count']:
                        progress = now
                    point = dict(ttft=sample['ttft'], tpot=sample['tpot'],
                                 qps=round(sample['count']/max(.001, now-last), 3),
                                 errorRate=100*sample['failed']/sample['count'] if sample['count'] else None)
                    last = now
                emit(round=rounds, completed=completed+counted, failed=failed+errors,
                     health=None if reason else health(cfg['health']), stalled=now-progress >= cfg['stall'],
                     missing=sample is None, **point)
                next_check = now+cfg['interval']
                if reason:
                    return reason
                if done:
                    if child.returncode:
                        return 'evalscope_error'
                    summaries = list(folder.rglob('benchmark_summary.json'))
                    if len(summaries) != 1:
                        return 'missing_summary'
                    summary = json.loads(summaries[0].read_text())
                    success = summary['Success Requests']
                    if not success:
                        return 'no_success'
                    if success + summary['Failed Requests'] != cfg['number']:
                        return 'incomplete_round'
                    completed += cfg['number']
                    failed += summary['Failed Requests']
                    emit(round=rounds, completed=completed, failed=failed, finishedRound=True)
                    child = None
                    continue
            time.sleep(1)
    finally:
        if child is not None:
            terminate(child)


def main(cfg):
    if cfg['action'] == 'sample':
        return inspect_node(cfg['accelerator'])
    root = Path(cfg['cwd'] or Path.home()/'.dsh/evalscope')
    data = root/'soak-data'/cfg['file']
    binary = Path(cfg.get('python') or root/'venv/bin/python')
    if not binary.is_file() and not cfg.get('python'):
        binary = Path(sys.executable)
    if not binary.is_absolute() or not binary.is_file() or not os.access(binary, os.X_OK):
        return emit(end='missing_evalscope')
    check = subprocess.run([str(binary), '-I', '-c',
                            "from importlib.metadata import version; print(version('evalscope'))"],
                           capture_output=True, timeout=20)
    if check.returncode or check.stdout.strip() != b'1.16.0':
        return emit(end='missing_evalscope')
    if (not data.is_file() or data.resolve() != data or data.parent.parent != root
            or not 0 < data.stat().st_size <= 512*2**20):
        return emit(end='missing_data')
    uid = str(uuid.UUID(cfg['id']))
    stop = Path('/tmp/dsh-stability-'+uid+'.stop')
    os.umask(0o077)
    directory = root/('soak-'+uid)
    directory.mkdir()
    os.chdir(directory)
    cfg.update(data=str(data), binary=str(binary))
    namespace = {}
    exec(GUARD, namespace)
    namespace['guard'](cfg['url'])
    if health(cfg['health']) != 100:
        return emit(end='unhealthy')
    emit(end=run(cfg, stop.exists))


if __name__ == '__main__':
    try:
        main(json.loads(base64.b64decode(sys.argv[1])))
    except Exception:
        emit(end='worker_error')
