import {evalscopeLauncher} from './evalscope-launcher.js'
import {commandInputs,datasetConfigs} from './domain/evaluation-command.js'
import {suiteLoad,validServiceModel,schedule,verifyPoint,suiteNote,suiteSummary,suiteLimits} from './domain/evalscope-suite.js'
import {stabilityLoad,stabilityResult,stabilityProgress,maxRequests} from './domain/stability.js'
import { bindCases, finishCases, verifiedScore, verifiedSplitLabel } from './case-coverage.js'
import { createEvaluationLeases } from './domain/evaluation-leases.js'
import { createAccuracyBatches } from './accuracy-batches.js'
import { bindPerformanceCases, planPerformanceCases } from './domain/performance-cases.js'
import { deflateSync } from 'node:zlib'
import {setTimeout as delay} from 'node:timers/promises'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { evaluationLoad, performanceResult } from './domain/performance-evaluation.js'
import { fixedPrefixSchema, fixedPrefixResult, fixedBudget, rampResult } from './domain/fixed-prefix.js'
import { validateTarget } from './domain/ssh-target.js'
import {engineFor, engines, interpreterFor, modelConfigIssue, promptLoad, workerFiles} from './domain/evaluation-engines.js'

export {datasetConfigs}
// Performance-only datasets. TextVQA is image+text, so it is never part of the
// accuracy map above, `service.datasets()`, or `bindCases`: the accuracy path
// must keep rejecting it. The config name must stay identical to the perf table
// in evaluation-worker.py, and textvqa stays capped by the domain sample limit.
export const performanceDatasetConfigs = Object.freeze({
  gsm8k: datasetConfigs.gsm8k, aime2024: datasetConfigs.aime2024, textvqa: 'textvqa_gen_base64',
})
// Every dataset id either mode may submit; the tool schema advertises exactly
// this set so accuracy-only and performance-only entries are not confused.
export const evaluationDatasetIds = Object.freeze([...new Set([...Object.keys(datasetConfigs), ...Object.keys(performanceDatasetConfigs)])])
const offlineImage = () => {
  const value = process.env.DSH_AISBENCH_LCB_SCORER_IMAGE || ''
  return /^[a-z0-9][a-z0-9./:_-]*@sha256:[a-f0-9]{64}$/u.test(value) ? value : ''
}
const availableDatasets = () => Object.keys(datasetConfigs).filter(id => id !== 'livecodebench' || offlineImage())
const shortName = /^[A-Za-z][A-Za-z0-9_-]{0,119}$/u
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u
const allowedFile = rootDir => join(rootDir, 'allowed-model-configs.json')
// Optional display metadata in the admin allowlist: {name, modelId, modelVersion, quantization, endpoint}.
// Only expose the service origin, never credentials, paths or query parameters.
export const evaluationCatalog = (rootDir) => {
  const entries = (process.env.DSH_AISBENCH_MODEL_CONFIGS || '').split(',')
  if (rootDir) {
    // Host-side allowlist file: same trust plane as the environment variable, but editable without restarting DSH.
    try {
      const parsed = JSON.parse(readFileSync(allowedFile(rootDir), 'utf8'))
      if (Array.isArray(parsed)) entries.push(...parsed)
    } catch (error) { if (error.code !== 'ENOENT') throw new Error('模型配置允许清单不可读：' + allowedFile(rootDir), {cause: error}) }
  }
  const catalog = new Map()
  for (const entry of entries) {
    const name = typeof entry === 'string' ? entry.trim() : entry?.name
    if (typeof name !== 'string' || !shortName.test(name)) continue
    const details = {name}
    if (typeof entry?.modelId === 'string' && /^[\w./+-]{1,128}$/.test(entry.modelId)) details.modelId = entry.modelId
    for (const field of ['modelVersion','quantization']) {
      if (typeof entry?.[field] === 'string' && /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(entry[field])) details[field] = entry[field]
    }
    try {
      const url = new URL(entry.endpoint)
      if (['https:', 'http:'].includes(url.protocol)) details.endpoint = url.origin
    } catch { /* Older allowlists only contain config names. */ }
    catalog.set(name, {...catalog.get(name), ...details})
  }
  return [...catalog.values()]
}
export const listEvaluationModelConfigs = rootDir => evaluationCatalog(rootDir).map(row => row.name)
const failure = {
  'performance-config': '性能任务配置不兼容。请核对模型服务配置格式、本地分词器和 AISBench 性能模板版本。',
  'performance-result': '缺少与本次负载匹配的完整性能结果，请在评测机核对该运行的产物；不自动重跑。',
  'performance-data': '性能数据预检失败，请按精度流程核对相同数据根目录、数据版本及可用样本数。',
  'missing-cli': '评测机的 PATH 中没有 ais_bench，请先准备可信环境。',
  'missing-cwd': '评测机上没有已配置的工作目录。',
  'aime2024-data': 'AIME 2024 未通过数据预检：需要锁定版本的 30 题 JSONL 和匹配的 SHA-256。',
  'aime2026-config': 'AIME 2026 配置核对失败，请检查评测机的受信 AISBench 版本和全量精度模板。',
  'aime2026-data': 'AIME 2026 未通过数据预检：需要锁定版本的 30 题 JSONL 和匹配的 SHA-256。',
  'lcb-isolation': 'LiveCodeBench 需要非 root 评测账号、rootless Podman 及预先装载的离线评分镜像。',
  'lcb-data': 'LiveCodeBench 数据预检失败：需要锁定版本的加载脚本和全部六个经校验的 JSONL 分片。',
  'lcb-predictions': '未找到本次 LiveCodeBench 的唯一预测产物，未启动评分。',
  'lcb-scoring': 'LiveCodeBench 隔离评分失败，请在评测端核对本次日志。',
  timeout: 'AISBench 超过 24 小时上限。',
  'cli-exit': 'AISBench 非零退出，请在评测机检查本次私有日志。',
}
const iso = () => new Date().toISOString()
const clone = structuredClone

const phases = Object.freeze({
  preflight: '正在检查评测机的 AISBench 环境。',
  evaluating: 'AISBench 已启动；原始执行日志和逐题产物仅留评测机。',
  collecting: 'AISBench 已退出，正在提取指标并核对样本。',
})
const workerOutputLimit = 512 * 1024
const quote = value => `'${value.replaceAll("'", "'\\''")}'`

// stdout is a small worker protocol, never the AISBench terminal. Drain and discard stderr.
export function readEvaluationWorker(child, progress, signal, timeoutMs = 24 * 3600000 + 90000) {
  return new Promise((resolve, reject) => {
    let settled = false, pending = '', size = 0, result, snapshots = 0
    const decoder = new StringDecoder('utf8')
    const finish = (error, stop = false) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      if (stop) child.kill()
      if (error) reject(error)
      else resolve(result)
    }
    const abort = () => finish(new Error('评测跟踪已停止。'), true)
    const timer = setTimeout(abort, timeoutMs)
    function read(line) {
      if (!line.trim()) return
      const message = JSON.parse(line)
      // A 24-hour run can send one small snapshot every three seconds.
      // Keep the original size limit for results and unterminated lines.
      if(message?.phase==='evaluating'&&message.progress?.live&&line.length<=256&&++snapshots<=29000)
        size-=Buffer.byteLength(line)+1
      if (Object.hasOwn(phases, message?.phase)) progress(message.phase,message.progress)
      else if (message?.result && result === undefined) result = message.result
      else throw new Error('无效的评测进度消息。')
    }
    child.stdout.on('data', (chunk) => {
      if (settled) return
      try {
        size += chunk.length
        if (size > workerOutputLimit) throw new Error('评测摘要超过上限。')
        const lines = (pending + decoder.write(chunk)).split('\n')
        pending = lines.pop()
        for (const line of lines) read(line)
      } catch (error) { finish(error, true) }
    })
    child.stderr?.resume()
    child.on('error', (error) => finish(Object.assign(new Error('SSH 连接中断。',{cause:error}),{disconnected:true}), true))
    child.once('close', (code) => {
      if (settled) return
      try {
        if(code==null||code===255||(code===0&&result===undefined&&!pending.trim()))throw Object.assign(new Error('评测跟踪中断或未收到结果。'),{disconnected:true})
        read(pending + decoder.end())
        if (code !== 0 || result === undefined) throw new Error('评测跟踪中断或未收到结果。')
        finish()
      } catch (error) { finish(error) }
    })
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
  })
}

function evaluationRunner(sshStream) {
  return async (run, progress, signal, sessionId, target, sshTargets=[],control={}) => {
    const fixed = run.performance?.mode === 'fixed_prefix'
    const kind = run.engine ?? (fixed?'fixed':'aisbench')
    const script = await readFile(workerFiles[kind], 'utf8')
    const payload = {runId:run.runId,modelConfig:run.modelConfig,cwd:process.env.DSH_AISBENCH_CWD || '',...(run.performance && {performance:run.performance})}
    if(kind==='stability')Object.assign(payload,{cwd:process.env.DSH_EVALSCOPE_CWD||'',stability:run.stability})
    if(kind==='evalscope')Object.assign(payload,{cwd:process.env.DSH_EVALSCOPE_CWD||'',dataset:run.dataset})
    if(kind==='aisbench') Object.assign(payload,{datasetConfig:(run.performance ? performanceDatasetConfigs : datasetConfigs)[run.dataset],verifyExisting:run.verifyExisting === true,lcbImage:run.dataset==='livecodebench'?offlineImage():'',gsm8kTest:process.env.DSH_AISBENCH_GSM8K_TEST || ''})
    const suite=run.performance?.suite
    if(kind==='evalscope'&&suite?.serviceUrl&&(suite.lengths.length||run.performance.total<=256)&&suite.source==='gsm8k'){
      // Keep the SSH command under the Linux argument limit. Only public questions, no answers.
      const questions=await readFile(new URL('../skills/llm-serving-perf/questions.json',import.meta.url))
      payload.performance={...run.performance,questions:deflateSync(questions).toString('base64')}
    }
    const data = Buffer.from(JSON.stringify(payload)).toString('base64')
    const interpreter = interpreterFor(kind)
    if(interpreter!=='python3' && (!interpreter.startsWith('/') || /[\x00-\x1f\x7f]/.test(interpreter))) throw new Error('需要受信 Python 的绝对路径。')
    const localScript = run.location==='local'&&kind==='evalscope'&&interpreter==='python3' ? evalscopeLauncher(script) : script
    const argv = ['-I', '-c', localScript, data]
    signal.throwIfAborted()
    if(run.batchId && !run.verifyExisting && run.location==='ssh'){
      const machine=sshTargets.find(t=>t.target===run.target)
      const deadline=Date.now()+24*3600000+90000
      let tracking=control.attach?'attach':'start',wait=500
      for(;;){
        signal.throwIfAborted()
        try{
          const worker=await sshStream(run.target,script,payload,{port:run.port??machine?.port,bindingId:machine?.bindingId,sessionId,kind,interpreter,signal,tracking})
          return await readEvaluationWorker(worker,progress,signal,Math.max(1,deadline-Date.now()))
        }catch(error){
          if(!error.disconnected||Date.now()+wait>=deadline)throw error
          tracking='attach'
          await delay(wait,undefined,{signal})
          wait=Math.min(30000,wait*2)
        }
      }
    }
    const child = run.location === 'ssh'
      ? sshStream(run.target, script, payload, {port:run.port??sshTargets.find(t=>t.target===run.target)?.port,sessionId,kind,interpreter,signal})
      : spawn(interpreter, argv, { stdio: ['ignore', 'pipe', 'ignore'], shell: false })
    const worker = await child
    if(!worker||typeof worker.on!=='function'||!worker.stdout)throw new Error('SSH worker adapter did not return a child-process stream.')
    return readEvaluationWorker(worker, progress, signal, run.verifyExisting ? 60000 : undefined)
  }
}

export function createEvaluationService({rootDir, onUpdate, sshStream, sshStopStability, writeStopMarker, soakBusy=()=>false, executeRun = evaluationRunner(sshStream), platform = process.platform} = {}) {
  if (!rootDir) throw new Error('需要私有评测记录目录。')
  const active = new Map(), activeSessions = new Set(), controllers=new Map()
  const lifecycle = new AbortController()
  function folder(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId.trim() || sessionId.length > 1024) throw new Error('需要有效的会话。')
    return join(rootDir, createHash('sha256').update(sessionId).digest('hex'))
  }
  async function store(sessionId, run) {
    const dir = folder(sessionId)
    await mkdir(dir, {recursive: true, mode: 0o700})
    const temp = join(dir, `${run.runId}.${randomUUID()}.tmp`)
    await writeFile(temp, JSON.stringify(run), {flag: 'wx', mode: 0o600})
    await rename(temp, join(dir, `${run.runId}.json`))
    // Failure to notify a subscriber must not change the evaluation result.
    try { await onUpdate?.(sessionId, clone(run)) } catch {}
  }
  async function readRun(sessionId, runId, raw=false) {
    const dir = folder(sessionId)
    if (typeof runId !== 'string' || !uuid.test(runId)) return null
    try {
      // A final rename can retire the live entry while the old file is open.
      const beforeRead=active.get(runId)
      const run = JSON.parse(await readFile(join(dir, `${runId}.json`), 'utf8'))
      if (raw===true||!['running','stopping'].includes(run.status)) return run
      const current = active.get(runId)??beforeRead
      return current?.sessionId===sessionId ? clone(current) : finishCases({...run,status:'incomplete',stopReason:'interrupted',error:'Host 已失去本次执行跟踪；停止信号或远端状态均无法确认。请核对评测机，不自动重跑。'})
    } catch (e) { if (e.code === 'ENOENT') return null; throw e }
  }
  const get=(sessionId,runId)=>{
    // The queue publishes the child ID just before its first file is written.
    const current=active.get(runId)
    if(current?.sessionId===sessionId&&current.batchId&&current.phase==='submitted')return Promise.resolve(clone(current))
    return readRun(sessionId,runId)
  }
  async function list(sessionId) {
    let names
    try { names = await readdir(folder(sessionId)) } catch (e) { if (e.code === 'ENOENT') return []; throw e }
    const rows = await Promise.all(names.filter(s => s.endsWith('.json')).map(s => get(sessionId, s.slice(0, -5))))
    return rows.filter(Boolean).sort((a,b) => b.createdAt.localeCompare(a.createdAt))
  }
  class SuiteFailure extends Error {}
  async function runSuite(sessionId,run,opts,signal,attach){
    const load=run.performance,rows=[],iter=schedule(load)
    let next=iter.next()
    if(attach){
      for(const saved of run.suiteResult?.rows??[]){
        if(next.done||Object.keys(next.value).some(k=>saved[k]!==next.value[k]))throw Error('阶段记录不匹配。')
        const row=verifyPoint(load.suite,next.value,saved)
        if(rows.length&&rows[0].identity!==row.identity)throw Error('评测配置已变更。')
        rows.push(row)
        next=iter.next(row)
      }
    }
    run.suiteResult={rows}
    while(!next.done){
      signal.throwIfAborted()
      const point=next.value
      run.phase='preflight'
      run.suiteProgress=point
      run.suiteLive={updatedAt:iso()}
      const label=`并发 ${point.c} · 第 ${point.round} 轮 · ${point.group}`
      run.logs.push(label+' · 检查环境和负载')
      await store(sessionId,run)
      if(run.stopRequestedAt&&!attach)break
      const child={...run,performance:{suite:load.suite,point,total:load.total,identity:rows[0]?.identity??null}}
      const result=await executeRun(child,(phase,progress)=>{
        if(progress?.live){
          const {completed,failed,warm,elapsedMs,rate,ttft}=progress.live
          const prev=run.suiteLive
          if(phase!=='evaluating'||![completed,failed,warm,elapsedMs].every(n=>Number.isSafeInteger(n)&&n>=0)
            ||completed>point.count||warm>(point.warmupNum??0)||failed>completed||elapsedMs>86490000
            ||completed<(prev.completed??0)||warm<(prev.warm??0)||failed<(prev.failed??0)
            ||completed-failed<(prev.completed??0)-(prev.failed??0)||elapsedMs<(prev.elapsedMs??0)
            ||completed+warm<=(prev.completed??0)+(prev.warm??0))return
          const valid=n=>Number.isFinite(n)&&n>=0&&n<=1e10
          run.suiteLive={completed,failed,warm,elapsedMs,updatedAt:iso(),
            ...(valid(rate)&&valid(ttft)&&completed>failed&&{rate,ttft})}
          return
        }
        if(phase!==run.phase&&['evaluating','collecting'].includes(phase)){
          run.phase=phase
          run.logs.push(label+(phase==='collecting'?' · 核验结果':' · 执行请求'))
          run.logs=run.logs.slice(-60)
        }
        if(phase==='evaluating'&&progress){
          run.commandInputs??={}
          run.commandInputs[point.index]=commandInputs(progress,!!load.suite.serviceUrl)
        }
      },signal,sessionId,run.target,opts.sshTargets??[],{attach})
      attach=false
      if(result?.failure){
        const message={
          'performance-config':'请核对 EvalScope 1.16.0、模型和工作目录配置。',
          'direct-environment':'评测环境尚未就绪，请让助手检查并准备评测环境。',
          'direct-model':'请核对服务地址和模型 ID。',
          'direct-corpus':load.suite.serviceUrl&&load.suite.lengths.length&&load.suite.source==='gsm8k'?'随包 GSM8K 题面解压或校验失败，请检查测试插件安装包。':'评测机缺少有效语料，请检查所选题集。',
          'suite-transformers':'评测解释器无法导入 transformers.AutoTokenizer，请核对虚拟环境及依赖版本。',
          'suite-context':'服务上下文上限不足以容纳输入和输出。',
          'suite-quantity':'自然长度题面数不足以覆盖预热和正式请求。',
          'suite-fds':'评测进程可用文件描述符不足，请核对评测机的 ulimit -n。',
          'direct-tokenizer':'定长测试需要匹配的分词器和聊天模板，请让助手检查评测机上的文件。',
          'suite-data':'批次参数或题集读取失败，请核对计划和评测机文件。',
          'suite-pool':'可用语料不足 32 token，请补充有效题面。',
          'suite-prefix':'共享前缀无法对齐，请核对共享比例和聊天模板。',
          'suite-input':'定长输入无法对齐，请检查聊天模板开销和独立后缀空间。',
          'suite-template':'本地聊天模板渲染或分词失败，请核对模板与 transformers 的兼容性。',
          'suite-encoding':'本地分词器序列化或语料编解码失败，请核对快速分词器文件。',
          'suite-lines':'分词器解码后产生多行输入，无法按单行写入题集。',
          'suite-duplicates':'本批生成了重复输入，已停止以免影响缓存测量。',
          'suite-identity':'语料、服务、上下文上限或分词器配置与首批不一致，已停止。',
          'suite-write':'无法写入评测机的 input.txt，请检查产物目录权限和可用空间。',
          'suite-length':'实测 token 长度与计划不符，请检查聊天模板和输出策略。',
          'suite-request':'请求未全部成功，已停止升压。',
          'performance-result':'未取得完整的 EvalScope 请求和指标证据。'
        }
        const {failure,sample,target,actual}=result
        const reason=typeof failure==='string'&&Object.hasOwn(message,failure)?message[failure]:'EvalScope 未完成，请核对评测机目录及环境。'
        let detail=['suite-prefix','suite-input'].includes(failure)&&[sample,target,actual].every(Number.isSafeInteger)
          &&sample>0&&sample<=point.count&&target>0&&target<=131072&&actual>=0&&actual<=10000000
          ?`第 ${sample} 条目标 ${target}，最接近 ${actual}，偏差 ${actual-target} token。`:''
        const limit=failure==='suite-context'?135168:failure==='suite-quantity'?suiteLimits.maxRequests:failure==='suite-fds'?suiteLimits.maxConcurrency:0
        if([target,actual].every(Number.isSafeInteger)&&actual>=0&&actual<target&&target<=limit){
          detail=`需要 ${target}，实际 ${actual} ${failure==='suite-context'?'token':failure==='suite-fds'?'个':'条'}。`
        }
        throw new SuiteFailure(`并发 ${point.c} · 第 ${point.round} 轮${point.warm?'预热':'正式'}。${reason}${detail}`)
      }
      const row=verifyPoint(load.suite,point,result?.point)
      if(rows.length&&rows[0].identity!==row.identity)throw new SuiteFailure('评测配置或语料发生变化，无法合并。')
      rows.push(row)
      next=iter.next(row)
      if(run.stopRequestedAt)break
    }
    delete run.suiteProgress
    delete run.suiteLive
    if(run.stopRequestedAt){
      run.status='cancelled';run.error='已停止后续阶段，保留已完成的实测记录。';return
    }
    const {highest,firstFail}=next.value
    const summary=suiteSummary(load,rows,next.value)
    Object.assign(run.suiteResult,{highest,firstFail,summary})
    run.status='completed';run.exitCode=0
  }
  async function launch(sessionId,run,opts={},release,attach=false) {
    try {
    const executeController=new AbortController();controllers.set(run.runId,executeController)
      const signal=AbortSignal.any([lifecycle.signal,executeController.signal])
    if(run.performance?.mode==='suite'){
      try{
        await runSuite(sessionId,run,opts,signal,attach)
      }catch(error){
        run.status='incomplete'
        run.error=error instanceof SuiteFailure?error.message:'EvalScope 阶段中断或证据不完整，已停止后续负载。请核对评测机产物。'
      }
      if(run.batchId&&lifecycle.signal.aborted){
        active.delete(run.runId);activeSessions.delete(sessionId);controllers.delete(run.runId)
        return
      }
      run.finishedAt=iso()
      run.logs.push(run.error||run.suiteResult.summary)
      try{await store(sessionId,run)}finally{active.delete(run.runId);activeSessions.delete(sessionId);controllers.delete(run.runId);release?.()}
      return
    }
    const result = await executeRun(clone(run), (phase,progress) => {
        if(run.engine==='evalscope'&&phase==='evaluating'&&progress)run.commandInputs={0:commandInputs(progress)}
        if(run.stability&&phase==='evaluating'&&progress){
          const next=stabilityProgress(run.stability,progress,run.progress)
          if(next)run.progress=next
        }
        if (!Object.hasOwn(phases, phase) || run.logs.length >= 4 || run.phase === phase) return
        run.phase = phase
        const text=run.stability?{preflight:'核对长稳配置。',evaluating:'按已确认间隔发起长稳请求。',collecting:'核验时间窗口与错误统计。'}[phase]:run.performance?.mode==='fixed_prefix'?{preflight:'正在检查受信模型配置与本地 tokenizer。',evaluating:'正在执行已确认的定长前缀对照。',collecting:'正在核对组级实测证据。'}[phase]:phases[phase]
        run.logs.push(`${iso()} ${run.engine==='evalscope'?text.replace('AISBench','EvalScope'):text}`)
      }, signal, sessionId, run.target, opts?.sshTargets ?? [], run.stability ? {stopMarker:run.stopMarker,isStopRequested:()=>active.get(run.runId)?.stopRequestedAt!=null} : {attach})
      const configIssue=run.performance && modelConfigIssue(result?.failure,run.modelConfig)
      if(configIssue){
        run.status='failed'
        run.error=configIssue
      } else if(run.stability){
        const checked=stabilityResult(run,result)
        if(!checked){
          run.status=result?.failure==='stability-config'?'failed':'incomplete'
          run.error=run.status==='failed'?'请检查受信评测目录和长稳服务映射。':'长稳样本或停止条件无法核验，不能据此判定稳定性。'
        }else{
          run.stabilityResult=checked
          const {completed,failed,elapsedMs}=checked
          run.progress={completed,failed,elapsedMs}
          run.status=checked.stopReason==='duration'?'completed':checked.stopReason==='manual'?'cancelled':'incomplete'
          run.stopReason=checked.stopReason
          if(run.status==='incomplete')run.error='达到连续错误上限，提前停止；仅保留已测窗口。'
          if(run.status==='cancelled')run.error='已停止继续发起新请求；停止信号到达前可能已有一个请求在途，报告仅含已完成样本，不代表服务端中止该请求。'
        }
      } else if (run.performance?.ramp) {
        const checked=rampResult(run,result)
        if(checked) run.rampResult=checked
        if(checked && checked.stopReason!=='incomplete_evidence') {run.status='completed';run.exitCode=0}
        else {
          run.status=result?.failure==='fixed-prefix-config'?'failed':'incomplete'
          run.error='未取得完整定长摸高证据；请核对本次产物，不自动重试，不推断容量上界。'
        }
      } else if (run.performance?.mode === 'fixed_prefix') {
        const checked=fixedPrefixResult(run,result)
        if(checked) run.fixedPrefixResult=checked
        const complete=!result?.failure && checked?.groups.length===3 && checked.groups.every(g=>!g.failed && g.inputLengthMatches===g.numPrompts && g.outputLengthMatches===g.numPrompts)
        run.status=complete?'completed':checked?.groups.length?'incomplete':'failed'
        if(complete) run.exitCode=0
        else run.error=result?.failure==='fixed-prefix-config'?'定长执行器预检失败，请核对受信模型配置、评测端 Python 与本地 tokenizer。':result?.failure==='fixed-prefix-warmup'?'定长场景预热失败，已停止后续负载。':'缺少完整定长证据，或有请求失败、实际 token 长度不符；不自动重跑。'
      } else if (result && Object.hasOwn(failure, result.failure)) {
        run.status = 'failed'; run.error = failure[result.failure]
        if(run.engine==='evalscope') run.error=result.failure==='performance-config'?'请核对 EvalScope 版本、解释器和评测机模型配置。'+(run.dataset===engines.evalscope.realDataset?'请同时核对工作目录下的 aime2024.jsonl 和锁定摘要。':''):run.error.replace('AISBench','EvalScope')
        if (Number.isInteger(result.code)) run.exitCode = result.code
      } else if (run.performance) {
        const checked = performanceResult(run, result)
        if (!checked) { run.status = 'incomplete'; run.error = failure['performance-result'] }
        else {
          Object.assign(run, checked, {exitCode:0})
          run.status = checked.performanceEvidence.failed ? 'incomplete' : 'completed'
          if (run.status === 'incomplete') run.error = '部分正式请求失败，不作为完整性能结果。'
        }
      } else if (Array.isArray(result?.metrics)) {
        run.metrics = result.metrics.filter(m => m && typeof m.dataset === 'string' && (['accuracy','score','exact_match','f1'].includes(m.metric) || (run.dataset === 'livecodebench' && m.metric === 'pass@1' && m.value >= 0 && m.value <= 100)) && Number.isFinite(m.value) && typeof m.source === 'string' && m.source.startsWith('outputs/') && !m.source.split('/').includes('..')).slice(0,512)
        run.exitCode = 0; run.status = 'incomplete'
        run.error = run.metrics.length ? '读取到本次结果；尚未逐题核对目标 split 的样本完整性，不判定是否达标。' : 'AISBench 已退出，但未读取到可识别的本次结果指标。'
        const ev = result.evidence
        if (verifiedScore(run.dataset, run.metrics, ev) !== null) {
          run.status = 'completed'; run.evidence = ev; delete run.error
        }
      } else throw new Error('invalid worker result')
    } catch {
      run.status = 'failed'; run.error = '无法确认评测执行结果。请核对评测机 Python 3、连接及本次产物；跟踪中断不代表远端任务已停止。'
    }
    if(run.batchId&&lifecycle.signal.aborted){
      active.delete(run.runId);activeSessions.delete(sessionId);controllers.delete(run.runId)
      return
    }
    release?.()
    Object.assign(run, finishCases(run))
    const summary = run.error || (run.stabilityResult?`长稳${run.stabilityResult.stopReason==='manual'?'人工停止':run.stabilityResult.stopReason==='duration'?'到时结束':'连续错误停止'}：已核验 ${run.stabilityResult.completed} 次请求，失败 ${run.stabilityResult.failed} 次。仅为测量，不判定验收。`:run.rampResult ? `摸高已停止（${run.rampResult.stopReason}）；共同最高已测达标档：${run.rampResult.highestPassingConcurrency??'无'}，不推断容量上界。` : run.fixedPrefixResult ? '三组正式请求及实际输入、输出长度已核对。' : run.performance ? `已核对并发上限 ${run.performance.concurrency} 下的 ${run.performanceEvidence.successful} 个请求及性能指标。` : `已核对 ${verifiedSplitLabel(run.dataset)} 全部 ${run.evidence.valid} 个样本及准确率。`)
    if(run.stabilityResult){delete run.stopRequestedAt}
    run.finishedAt = iso(); run.logs.push(`${run.finishedAt} ${summary}${run.caseCoverage ? ` 已覆盖 ${run.caseCoverage.covered}/${run.caseCoverage.planned} 条计划用例。` : ''}`)
    try { await store(sessionId, run) } finally { active.delete(run.runId); activeSessions.delete(sessionId); controllers.delete(run.runId) }
  }
  // One short-lived preview per session; bind every execution-relevant value,
  // including the current SSH port and project/catalog. Restart invalidates grants.
  const previews = new Map()
  function validatedRequest(sessionId, input, {allowedTargets = [], sshTargets = [], catalog, projectKey} = {}) {
    lifecycle.signal.throwIfAborted()
    folder(sessionId)
    const engine=engineFor(input)
    const stability=engine==='stability'?stabilityLoad(input):undefined
    const performance = stability?null:engine==='evalscope'?promptLoad(input):evaluationLoad(input)
    if (!stability&&Object.keys(input).some(k => !['engine','location','target','modelConfig','dataset','confirmed','catalogVersion','caseId','caseThreshold','testType','concurrency','numPrompts',...(performance?.mode==='suite'?['suite']:[]),...Object.keys(fixedPrefixSchema)].includes(k))) throw new Error('不接受自定义命令、路径或未声明的参数。')
    if (Object.hasOwn(input,'catalogVersion') && (!catalog || input.catalogVersion !== catalog.version)) throw new Error('用例清单版本已变更，请刷新核对后再提交。')
    const {location, target, modelConfig, dataset} = input
    if (!['local','ssh'].includes(location)) throw new Error('评测位置无效。')
    if (location === 'local' && (platform !== 'linux' || target)) throw new Error('本地评测需要 Linux Host，且不接受 SSH 目标。')
    const authorizedTargets=allowedTargets.length?allowedTargets:sshTargets.map(machine=>machine.target)
    if (location === 'ssh' && (!Array.isArray(authorizedTargets) || !authorizedTargets.includes(validateTarget(target)))) throw new Error('目标不在本会话已登记评测机中。')
    // Performance-only datasets never reach the accuracy branch, and accuracy
    // datasets never borrow the perf table: each mode validates its own map.
    if(stability){
      if(!projectKey||!catalog?.version||input.catalogVersion!==catalog.version)throw Error('长稳测试需要当前项目及已核对的清单版本。')
      if(!process.env.DSH_EVALSCOPE_CWD?.startsWith('/'))throw Error('请配置评测端服务映射目录 DSH_EVALSCOPE_CWD。')
    }else if (performance) {
      if (engine==='aisbench' && (typeof dataset !== 'string' || !Object.hasOwn(performanceDatasetConfigs, dataset))) throw new Error('性能模式暂不支持该数据集。')
    } else {
      if (typeof dataset !== 'string' || !Object.hasOwn(datasetConfigs, dataset)) throw new Error('不支持的精度数据集。')
      if (!availableDatasets().includes(dataset)) throw new Error('LiveCodeBench 尚未配置受信离线评分镜像。')
    }
    if(performance?.suite?.serviceUrl){
      if(location!=='ssh'||!validServiceModel(modelConfig))
        throw Error('请选择评测机并填写服务实际模型 ID，例如 /models。')
    }else if (!listEvaluationModelConfigs(rootDir).includes(modelConfig)) throw new Error('模型配置未获管理员授权（DSH_AISBENCH_MODEL_CONFIGS 或允许清单文件）。')
    const port = location === 'ssh' ? sshTargets.find(machine => machine.target === target)?.port : undefined
    if(stability){
      const machine=sshTargets.find(row=>row.target===target)
      const binding=createHash('sha256').update(JSON.stringify([process.env.DSH_EVALSCOPE_CWD,describeModel(modelConfig),machine?.hostname,machine?.username])).digest('hex')
      return {engine,stability,binding,location,target,port,modelConfig,projectKey,catalogVersion:catalog.version}
    }
    return {engine,performance,location,target,port,modelConfig,dataset, projectKey,catalogVersion:catalog?.version}
  }
  function grantPreview(sessionId,request,frozen) {
    const now=Date.now(), planId=randomUUID()
    for(const [key,p] of previews) if(p.until<=now) previews.delete(key)
    if(previews.size>=2048 && !previews.has(sessionId)) throw new Error('待确认计划过多，请稍后再试。')
    previews.set(sessionId,{planId,key:JSON.stringify(request),frozen,until:now+15*60000})
    return planId
  }
  function planStability(sessionId,input,opts){
    const request=validatedRequest(sessionId,input,opts)
    if(!request.stability||'confirmed' in input||'planId' in input)throw Error('请先预览长稳负载。')
    const {location,target,port,modelConfig,catalogVersion,stability}=request
    return {location,target,port,modelConfig,catalogVersion,stability,testType:'stability',executes:false,planId:grantPreview(sessionId,request),maxRequests:maxRequests(stability),note:'单并发非流式、最多输出 32 token。到时停止新请求，连续失败提前结束，不计用例覆盖。'}
  }
  function planPrompt(sessionId,input,opts) {
    const request=validatedRequest(sessionId,input,opts)
    if(request.engine!=='evalscope'||'planId' in input||'confirmed' in input) throw Error('请重新预览 EvalScope 负载。')
    if(request.performance.mode==='suite')return {...request,executes:false,testType:'performance',planId:grantPreview(sessionId,request),cases:[],note:suiteNote(request.performance)}
    const source=request.dataset===engines.evalscope.realDataset?`发送锁定版 AIME 2024 前 ${request.performance.numPrompts} 道题面，正式测试每题一次，预热复用开头题面，不发送答案`:'重复同一提示词，可能命中缓存'
    return {...request,executes:false,testType:'performance',planId:grantPreview(sessionId,request),cases:[],note:`EvalScope ${source}，另预热 ${request.performance.concurrency} 次，每次最多输出 ${engines.evalscope.maxTokens} token。仅测性能，不计用例覆盖。`}
  }
  function planFixed(sessionId,input,opts) {
    const request=validatedRequest(sessionId,input,opts)
    if (request.performance?.mode!=='fixed_prefix' || 'planId' in input || 'confirmed' in input) throw new Error('请预览独立的定长负载。')
    const performancePlan=planPerformanceCases(opts?.catalog,input)
    const frozen=bindPerformanceCases(opts?.catalog,input)
    const planId=grantPreview(sessionId,request,frozen)
    const {engine,performance:p,location,target,port,modelConfig,catalogVersion}=request
    return {executes:false,planId,testType:'performance',performanceMode:p.mode,engine,performance:p,location,modelConfig,
      ...(location==='ssh'&&{target}),...(port!==undefined&&{port}),...(catalogVersion!==undefined&&{catalogVersion}),
      prefixTokens:Math.floor(p.inputTokens*9/10),...fixedBudget(p),
      scenarios:['none','single','multi'],performancePlan,cases:performancePlan.matched,
      note:(p.ramp?'预算按全部潜在档含预热计算；每档依次测三场景，平均 TTFT 和 TPOT 任一超过阈值则不启动下一档。缺证据中止，不推断容量上界。':'三组依次测试，不自动提高并发。共享前缀组每个前缀预热一次（输出 1 token），预热不计正式指标。')+(frozen?`拟验证 ${frozen.planned} 条用例，以分组实测证据为准。`:'独立测量，不计清单覆盖。')}
  }
  const lease=createEvaluationLeases()
  const describeModel=name=>evaluationCatalog(rootDir).find(m=>m.name===name)
  const reserve=(scope,opts)=>lease(scope,opts.sshTargets?.find(m=>m.target===scope.target),describeModel(scope.modelConfig))
  const queues=createAccuracyBatches({folder,signal:lifecycle.signal,validatedRequest,describeModel,reserve,getRun:get,
    busy:id=>soakBusy(id)||activeSessions.has(id)||active.size>=8,submit,grantPreview,previews})
  // The public start never forwards a caller-supplied queue ticket or callback.
  async function start(sessionId,input,opts={}) {
    if(queues.has(sessionId)) throw Error('本会话已有测试队列，不能同时提交单项任务。')
    return submit(sessionId,input,opts)
  }
  async function stop(sessionId,runId,{confirmed=false,sshTargets=[]}={}){
    if(confirmed!==true)throw Error('停止长稳测试需要明确确认。')
    if(typeof runId!=='string'||!uuid.test(runId))throw Error('运行 ID 无效。')
    const stored=await get(sessionId,runId)
    if(stored?.performance?.mode==='suite'){
      const current=active.get(runId)
      if(!current||current.status!=='running')throw Error('当前任务已结束或正在停止。')
      current.stopRequestedAt=iso();current.status='stopping'
      if(current.batchId)await store(sessionId,current)
      return {accepted:true,run:clone(current),note:'当前预热或正式批次结束后停止，不再提交下一批。'}
    }
    if(!stored||stored.testType!=='stability')throw Error('当前会话未找到长稳运行。')
    const run=active.get(runId)
    const controller=controllers.get(runId)
    if(!controller||!run)throw Error('Host 已失去跟踪；不会重放或向评测机发送停止信号。请核对原评测机状态。')
    if(run.status==='stopping'||run.stopRequestedAt)throw Error('停止信号已发送，请查询状态。')
    if(run.stopReason==='manual')throw Error('人工停止请求已提交，请查询状态。')
    if(run.status!=='running')throw Error('该长稳任务已结束，无需再次停止。')
    if(run.location==='ssh'){
      if(!Array.isArray(sshTargets)||!sshTargets.some(t=>t.target===run.target&&(t.port??22)===(run.port??22)))throw Error('原评测机授权已变更；无法安全发送停止信号。')
      if(typeof sshStopStability!=='function')throw Error('当前 SSH 后端不支持长稳停止信号。')
    }
    if(run.stopRequestedAt)throw Error('停止信号已发送，请查询状态。')
    const requestedAt=iso();run.stopRequestedAt=requestedAt;run.stopReason='manual';run.status='stopping'
    try{await store(sessionId,run)}catch(error){run.status='running';delete run.stopRequestedAt;delete run.stopReason;throw error}
    try{
      if(run.location==='local'){
        if(platform!=='linux')throw Error('当前 Host 不能安全写入 Linux 长稳停止标记。')
        if(typeof writeStopMarker==='function')await writeStopMarker(run.stopMarker,runId,sessionId)
        else writeFileSync(run.stopMarker,'stop',{flag:'wx',mode:0o600})
      }else await sshStopStability(run.target,{runId,sessionId,port:run.port??sshTargets.find(t=>t.target===run.target)?.port??22})
      return {accepted:true,run:clone(run),note:'停止标记已写入；Worker 将在检查标记后不再发起新请求。当前在途请求仍可能完成。'}
    }catch(error){
      run.status='running';delete run.stopRequestedAt;delete run.stopReason
      await store(sessionId,run)
      throw Error(`停止信号未确认送达；任务可能仍在运行。请查询状态后再决定（${error instanceof Error?error.message:'IO error'}）。`)
    }
  }
  async function submit(sessionId,input,opts,queue) {
    if (input?.confirmed !== true) throw new Error('开始真实推理前需要明确确认。')
    if(soakBusy(sessionId))throw Error('当前会话正在执行高并发长稳，请先停止打流。')
    const request=validatedRequest(sessionId,input,opts)
    const {performance,location,target,port,modelConfig,dataset,projectKey}=request, {catalog}=opts
    if (activeSessions.has(sessionId) || active.size >= 8) throw new Error('本会话已有任务，或 Host 已达并发上限。')
    const fixed=performance?.mode==='fixed_prefix'
    const {engine}=request
    const caseCoverage = request.stability||engine==='evalscope'?undefined:catalog && (performance ? bindPerformanceCases(catalog,input) : bindCases(catalog,dataset,modelConfig,input))
    // A private batch ticket is issued only after revalidating the entire frozen matrix.
    if(request.stability||((fixed||engine==='evalscope')&&!queue)){
      const grant=previews.get(sessionId)
      if(!grant || grant.until<=Date.now() || grant.planId!==input.planId || grant.key!==JSON.stringify(request) || JSON.stringify(grant.frozen)!==JSON.stringify(caseCoverage)) throw new Error(request.stability?'请重新预览并确认相同长稳计划。':engine==='evalscope'?'请重新预览并确认相同 EvalScope 负载。':'请重新预览并明确确认相同目标、模型和定长负载。')
      previews.delete(sessionId)
    }
    if(queue?.resumeId){
      const saved=await readRun(sessionId,queue.resumeId,true)
      if(!saved||saved.runId!==queue.resumeId||saved.sessionId!==sessionId||saved.batchId!==queue.batchId||
        ['projectKey','location','target','port','engine','modelConfig','dataset'].some(k=>saved[k]!==request[k])||
        JSON.stringify(saved.performance)!==JSON.stringify(performance?.mode==='suite'&&!saved.performance?.nativeWarmup?suiteLoad(input.suite,false):performance??undefined))throw Error('原运行与计划不匹配。')
      if(!['running','stopping'].includes(saved.status))return saved
      if(activeSessions.has(sessionId)||active.size>=8)throw Error('当前无法恢复跟踪。')
      active.set(saved.runId,saved);activeSessions.add(sessionId)
      try{await launch(sessionId,saved,opts,undefined,true);return clone(saved)}
      finally{active.delete(saved.runId);activeSessions.delete(sessionId);controllers.delete(saved.runId)}
    }
    const runId = randomUUID(), createdAt = iso()
    const identity = {}
    if (!request.stability && !performance) {
      const model = describeModel(modelConfig)
      for (const key of ['modelId','modelVersion','quantization']) if (model?.[key]) identity[key] = model[key]
    }
    const run = {runId, sessionId, ...identity, testType:request.stability?'stability':performance?'performance':'accuracy', ...(request.stability&&{stability:request.stability,catalogVersion:catalog.version}), ...(performance && {performance,catalogVersion:catalog?.version}), status:'running', location, ...(location === 'ssh' && {target}), ...(port !== undefined && {port}),
      ...(typeof projectKey === 'string' && projectKey && {projectKey}), ...(caseCoverage && {caseCoverage}), modelConfig, ...(!fixed&&!request.stability && {dataset}), ...(fixed && {performanceMode:'fixed_prefix'}), engine, createdAt, phase:'submitted', logs:[`${createdAt} 已提交 ${engines[engine].label} 后台执行；原始产物仅留评测机。`], metrics:[], artifactDir:`/tmp/dsh-${request.stability?'stability':engine==='evalscope'?'evalscope':'aisbench'}-${runId}`,...(request.stability&&{stopMarker:`/tmp/dsh-stability-${runId}.stop`})}
    const release=queue?undefined:reserve(request,opts)
    active.set(runId, run); activeSessions.add(sessionId)
    try {
      if(queue){
        run.batchId=queue.batchId
        await queue.submitted(runId)
        lifecycle.signal.throwIfAborted()
      }
      await store(sessionId, run)
    } catch (e) { active.delete(runId); activeSessions.delete(sessionId); release?.(); throw e }
    const initial = clone(run)
    const completion=launch(sessionId,run,opts,release).catch(async()=>{run.status='failed';run.error='后台执行失败，结果无法核验。';active.delete(run.runId);activeSessions.delete(sessionId);controllers.delete(run.runId);try{await store(sessionId,run)}catch{}})
    if(queue){await completion;return clone(run)}
    void completion.finally(release)
    return initial
  }
  const verifying = new Set()
  async function verifyExisting(sessionId,runId,{catalog,projectKey,allowedTargets=[],sshTargets=[]}={}) {
    lifecycle.signal.throwIfAborted()
    const run = await get(sessionId, runId)
    const old = run?.caseCoverage
    if (!run || run.testType !== 'accuracy' || run.dataset !== 'aime2024' || catalog?.source !== 'builtin'
      || !projectKey || run.projectKey !== projectKey || old?.source !== 'builtin' || old.catalogVersion !== catalog.version
      || old.modelConfig !== run.modelConfig) throw new Error('该运行不属于当前项目和版本的内置 AIME 2024 用例。')
    if (run.status === 'completed' && run.caseCoverage.covered > 0) return run
    if (run.status !== 'incomplete' || run.exitCode !== 0 || !run.finishedAt || run.phase !== 'collecting') throw new Error('仅支持复核已正常退出但未核验的 AIME 2024 运行。')
    const binding = bindCases(catalog, run.dataset, run.modelConfig, {caseId:'ACC-AIME2024'})
    if (run.location === 'ssh' && (!allowedTargets.includes(run.target) || (sshTargets.find(m=>m.target===run.target)?.port ?? 22) !== (run.port ?? 22))) throw new Error('请重新登记原评测机及 SSH 端口。')
    if (run.location !== 'ssh' && (run.location !== 'local' || platform !== 'linux')) throw new Error('原评测环境不可用。')
    if (verifying.has(runId) || verifying.size >= 8) throw new Error('已有复核正在处理，请稍后刷新。')
    verifying.add(runId)
    try {
      let result
      try { result = await executeRun({...clone(run), verifyExisting:true}, () => {}, lifecycle.signal, sessionId, run.target, sshTargets) }
      catch { throw new Error('无法读取原评测产物，请检查原评测机连接及临时目录是否仍保留。') }
      const ev = result?.evidence
      const score = verifiedScore(run.dataset, run.metrics, ev)
      if (!Array.isArray(result?.metrics) || score === null || score !== verifiedScore(run.dataset, result.metrics, ev)) throw new Error('原评测产物不足或与已记录的分数不一致，未计入覆盖。')
      const verifiedAt = iso()
      const reviewed = finishCases({...run, status:'completed', evidence:ev, caseCoverage:binding, verifiedAt,
        logs:[...run.logs, `${verifiedAt} 已从原评测产物复核 AIME 2024 全量 ${ev.valid} 题并关联 ACC-AIME2024；未重新推理。`]})
      delete reviewed.error
      await store(sessionId, reviewed)
      return reviewed
    } finally { verifying.delete(runId) }
  }
  return {start, stop, busy:id=>activeSessions.has(id)||queues.has(id), batch:queues.batch, recover:queues.recover, planFixed, planPrompt, planStability, get, list, verifyExisting, localAvailable: platform === 'linux', configDetails: () => evaluationCatalog(rootDir), configs: () => listEvaluationModelConfigs(rootDir), datasets: availableDatasets, dispose: () => { lifecycle.abort(); for(const controller of controllers.values())controller.abort();return queues.drain() }}
}
