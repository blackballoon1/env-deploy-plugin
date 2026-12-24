import {readFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {execCommand,execStream} from './infrastructure/ssh/ssh2-exec-channel.js'
import {transferFile} from './infrastructure/ssh/poc-transfer.js'

const quote=value=>"'"+value.replaceAll("'", "'\\''")+"'"
// Check and execute the same private copy, never reopen the original after hashing.
const runner=[
  'set -eu',
  'umask 077',
  'cd -- "$(dirname -- "$1")"',
  'test -f "$1" && test ! -L "$1" || exit 65',
  'tmp=$(mktemp /tmp/poc-install.XXXXXXXXXX)',
  'trap \'rm -f -- "$tmp"\' EXIT',
  'head -c 2097153 -- "$1" > "$tmp"',
  'test "$(wc -c < "$tmp")" -le 2097152 || exit 65',
  'printf "%s  %s\\n" "$2" "$tmp" | sha256sum --check --status || { echo "SHA-256 mismatch" >&2; exit 66; }',
  'bash -- "$tmp"',
].join('\n')

function clean(text){
  return text.replace(/-----BEGIN [^\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\n]*PRIVATE KEY-----|$)/g,'[redacted]')
    .replace(/(https?:\/\/)[^\s/]+@/gi,'$1[redacted]@')
    .replace(/((?:password|token|api[_-]?key|authorization)\s*[:=]\s*|Bearer\s+)[^\r\n]*/gi,'$1[redacted]')
}

export function createMaintenance(ssh,connection){
  const acquire=ssh.maintenanceChannel(connection),grant=new AbortController(),jobs=new Map()
  const scoped=signal=>{
    grant.signal.throwIfAborted()
    signal?.throwIfAborted()
    return signal?AbortSignal.any([grant.signal,signal]):grant.signal
  }
  async function exec({command,timeoutMs=25000},signal){
    if(typeof command!=='string'||!command.trim()||command.includes('\0')||Buffer.byteLength(command)>16384)throw Error('命令不能为空或超过 16 KiB。')
    if(!Number.isInteger(timeoutMs)||timeoutMs<1000||timeoutMs>120000)throw Error('超时范围为 1–120 秒。')
    const active=scoped(signal)
    const {stdout,stderr,exitCode,truncated}=await execCommand(acquire,command,{timeout:timeoutMs,signal:active,captureResult:true})
    // A synchronous SSH close can settle the command before its abort listener runs.
    active.throwIfAborted()
    return {exitCode,stdout:clean(stdout).slice(0,16384),stderr:clean(stderr),truncated:truncated||stdout.length>16384}
  }
  function script({action,runId,path,sha256,confirmed},signal){
    scoped(signal)
    if(action==='status'){
      const job=jobs.get(runId)
      if(!job)throw Error('本次运维授权下没有该脚本记录。')
      return {...job,stdout:clean(job.stdout),stderr:clean(job.stderr)}
    }
    if(action!=='start'||confirmed!==true||typeof path!=='string'||!path.startsWith('/')||!path.endsWith('.sh')||path.length>1024||/[\x00-\x1f\x7f]/.test(path)||typeof sha256!=='string'||!/^[a-f0-9]{64}$/.test(sha256))throw Error('启动需确认远端 .sh 绝对路径、SHA-256 和 confirmed:true。')
    return launch(path,`bash -c ${quote(runner)} poc ${quote(path)} ${sha256}`,sha256)
  }
  function prepareEvalScope({confirmed,runId},signal){
    scoped(signal)
    if(runId!==undefined){
      const job=jobs.get(runId)
      if(!job||job.path!=='builtin:evalscope')throw Error('安装记录不存在。')
      return {runId,status:job.status}
    }
    if(confirmed!==true||process.env.DSH_EVALSCOPE_CWD)throw Error('需要确认在默认目录新建独立环境。')
    const bundled=readFileSync(new URL('../skills/llm-serving-perf/prepare.sh',import.meta.url),'utf8').replaceAll('\r\n','\n')
    return launch('builtin:evalscope','bash -c '+quote(bundled))
  }
  function launch(path,command,sha256){
    if([...jobs.values()].some(j=>j.status==='running'))throw Error('该评测机有环境脚本正在执行，请先查询原任务。')
    if(jobs.size>=32)jobs.delete(jobs.keys().next().value)
    const job={runId:randomUUID(),path,sha256,status:'running',startedAt:new Date().toISOString(),stdout:'',stderr:'',truncated:false}
    const handle=execStream(acquire,command,{signal:grant.signal})
    jobs.set(job.runId,job)
    for(const key of ['stdout','stderr'])handle[key].setEncoding('utf8').on('data',chunk=>{
      job.truncated ||= job[key].length+chunk.length>4096
      job[key]=(job[key]+chunk).slice(-4096)
    })
    const timer=setTimeout(()=>handle.kill(),6*3600_000)
    timer.unref()
    handle.once('error',()=>{job.error='SSH 跟踪中断，请先核对远端状态。'})
    handle.once('close',code=>{
      clearTimeout(timer)
      job.exitCode=code??null
      job.status=job.error||!Number.isInteger(code)?'unknown':code===0?'succeeded':'failed'
      job.endedAt=new Date().toISOString()
    })
    return {runId:job.runId,status:job.status}
  }
  return {exec,script,prepareEvalScope,transfer:(args,workspace,signal)=>transferFile(acquire,args,{workspace,signal:scoped(signal)}),close(){grant.abort();jobs.clear()}}
}
