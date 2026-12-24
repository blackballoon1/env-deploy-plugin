import {createHash} from 'node:crypto'

// Only wrap a worker after the evaluator has checked its bundled source.
// The detached supervisor owns the exit receipt. An SSH reader can disappear
// at any byte boundary and a subsequent reader starts at byte zero.
export function trackedWorker(script,payload,mode){
  if(!['start','attach'].includes(mode))throw Error('无效的跟踪操作。')
  const key=createHash('sha256').update(JSON.stringify(payload)).digest('hex')
  const supervisor=`import os, subprocess, sys
root=sys.argv[1]
with open(root+'/events','xb') as out:
    code=subprocess.call([sys.executable,'-I','-c',${JSON.stringify(script)},sys.argv[2]],stdout=out)
with open(root+'/exit.tmp','x') as receipt:
    receipt.write(str(code))
os.replace(root+'/exit.tmp',root+'/exit')
`
  const launch=mode==='start'?`
os.mkdir(root,0o700)
subprocess.Popen([sys.executable,'-I','-c',${JSON.stringify(supervisor)},root,sys.argv[1]],
    stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,start_new_session=True)
`:''
  return `import os, stat, subprocess, sys, time
root='/tmp/dsh-track-${key}'
${launch}
try:
    info=os.lstat(root)
except FileNotFoundError:
    sys.exit(66)
if not stat.S_ISDIR(info.st_mode) or info.st_uid!=os.geteuid() or info.st_mode & 0o077:
    sys.exit(65)
for _ in range(100):
    if os.path.exists(root+'/events'): break
    time.sleep(0.1)
with open(root+'/events','rb') as events:
    while True:
        done=os.path.exists(root+'/exit')
        chunk=events.read(65536)
        if chunk:
            sys.stdout.buffer.write(chunk)
            sys.stdout.buffer.flush()
        elif done:
            with open(root+'/exit') as receipt:
                sys.exit(0 if receipt.read()=='0' else 65)
        else:
            time.sleep(0.5)
`
}
