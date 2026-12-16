import { bindCases, finishCases, verifiedScore, verifiedSplitLabel } from './case-coverage.js'
import { bindPerformanceCases, planPerformanceCases } from './domain/performance-cases.js'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { evaluationLoad, performanceResult } from './domain/performance-evaluation.js'
import { fixedPrefixSchema, fixedPrefixResult, fixedBudget, rampResult } from './domain/fixed-prefix.js'
import { validateTarget } from './domain/ssh-target.js'

export const datasetConfigs = Object.freeze({
  gsm8k: 'gsm8k_gen_0_shot_cot_chat_prompt', aime2024: 'aime2024_gen_0_shot_chat_prompt',
  aime2026: 'aime2026_gen_0_shot_chat_prompt', livecodebench: 'livecodebench_0_shot_chat_v4_v5_v6',
  ceval: 'ceval_gen_0_shot_cot_chat_prompt', mmlu: 'mmlu_gen_0_shot_cot_chat_prompt',
  gpqa: 'gpqa_gen_0_shot_str', math500: 'math500_gen_0_shot_cot_chat_prompt',
})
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
const shortName = /^[A-Za-z][A-Za-z0-9_]{0,119}$/u
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u
const allowedFile = rootDir => join(rootDir, 'allowed-model-configs.json')
// Optional display metadata in the admin allowlist: {name, modelId, endpoint}.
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
  'performance-config': '性能任务配置不兼容，无法按确认的流式模式、并发和请求数运行。请核对评测机的受信配置与 AISBench 版本。',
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
    let settled = false, pending = '', size = 0, result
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
      if (Object.hasOwn(phases, message?.phase)) progress(message.phase)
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
    child.on('error', (error) => finish(error, true))
    child.once('close', (code) => {
      if (settled) return
      try {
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
  return async (run, progress, signal, sessionId, target, sshTargets=[]) => {
    const fixed = run.performance?.mode === 'fixed_prefix'
    const script = await readFile(new URL(fixed ? './fixed-prefix-worker.py' : './evaluation-worker.py', import.meta.url), 'utf8')
    const payload = {runId:run.runId,modelConfig:run.modelConfig,cwd:process.env.DSH_AISBENCH_CWD || '',...(run.performance && {performance:run.performance})}
    if(!fixed) Object.assign(payload,{datasetConfig:(run.performance ? performanceDatasetConfigs : datasetConfigs)[run.dataset],verifyExisting:run.verifyExisting === true,lcbImage:run.dataset==='livecodebench'?offlineImage():'',gsm8kTest:process.env.DSH_AISBENCH_GSM8K_TEST || ''})
    const data = Buffer.from(JSON.stringify(payload)).toString('base64')
    const interpreter = fixed && process.env.DSH_AISBENCH_FIXED_PYTHON || 'python3'
    if(interpreter!=='python3' && (!interpreter.startsWith('/') || /[\x00-\x1f\x7f]/.test(interpreter))) throw new Error('需要受信 Python 的绝对路径。')
    const argv = ['-I', '-c', script, data]
    signal.throwIfAborted()
    const child = run.location === 'ssh'
      ? sshStream(run.target, script, payload, {port:run.port??sshTargets.find(t=>t.target===run.target)?.port,sessionId,kind:fixed?'fixed':'aisbench',interpreter,signal})
      : spawn(interpreter, argv, { stdio: ['ignore', 'pipe', 'ignore'], shell: false })
    const worker = await child
    if(!worker||typeof worker.on!=='function'||!worker.stdout)throw new Error('SSH worker adapter did not return a child-process stream.')
    return readEvaluationWorker(worker, progress, signal, run.verifyExisting ? 60000 : undefined)
  }
}

export function createEvaluationService({rootDir, onUpdate, sshStream, executeRun = evaluationRunner(sshStream), platform = process.platform} = {}) {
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
  async function get(sessionId, runId) {
    const dir = folder(sessionId)
    if (typeof runId !== 'string' || !uuid.test(runId)) return null
    try {
      const run = JSON.parse(await readFile(join(dir, `${runId}.json`), 'utf8'))
      if (run.status !== 'running') return run
      const current = active.get(runId)
      return current ? clone(current) : finishCases({...run, status:'incomplete', error:'Host 已失去本次执行跟踪；请核对评测机产物，不自动重跑。'})
    } catch (e) { if (e.code === 'ENOENT') return null; throw e }
  }
  async function list(sessionId) {
    let names
    try { names = await readdir(folder(sessionId)) } catch (e) { if (e.code === 'ENOENT') return []; throw e }
    const rows = await Promise.all(names.filter(s => s.endsWith('.json')).map(s => get(sessionId, s.slice(0, -5))))
    return rows.filter(Boolean).sort((a,b) => b.createdAt.localeCompare(a.createdAt))
  }
  async function launch(sessionId,run,opts={}) {
    try {
      const executeController=new AbortController();controllers.set(run.runId,executeController)
      const signal=AbortSignal.any([lifecycle.signal,executeController.signal])
      const result = await executeRun(clone(run), (phase) => {
        if (!Object.hasOwn(phases, phase) || run.logs.length >= 4 || run.phase === phase) return
        run.phase = phase
        const text=run.performance?.mode==='fixed_prefix'?{preflight:'正在检查受信模型配置与本地 tokenizer。',evaluating:'正在执行已确认的定长前缀对照。',collecting:'正在核对组级实测证据。'}[phase]:phases[phase]
        run.logs.push(`${iso()} ${text}`)
      }, signal, sessionId, run.target, opts?.sshTargets ?? [])
      if (run.performance?.ramp) {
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
    Object.assign(run, finishCases(run))
    const summary = run.error || (run.rampResult ? `摸高已停止（${run.rampResult.stopReason}）；共同最高已测达标档：${run.rampResult.highestPassingConcurrency??'无'}，不推断容量上界。` : run.fixedPrefixResult ? '三组正式请求及实际输入、输出长度已核对。' : run.performance ? `已核对并发上限 ${run.performance.concurrency} 下的 ${run.performanceEvidence.successful} 个请求及性能指标。` : `已核对 ${verifiedSplitLabel(run.dataset)} 全部 ${run.evidence.valid} 个样本及准确率。`)
    run.finishedAt = iso(); run.logs.push(`${run.finishedAt} ${summary}${run.caseCoverage ? ` 已覆盖 ${run.caseCoverage.covered}/${run.caseCoverage.planned} 条计划用例。` : ''}`)
    try { await store(sessionId, run) } finally { active.delete(run.runId); activeSessions.delete(sessionId); controllers.delete(run.runId) }
  }
  // One short-lived preview per session; bind every execution-relevant value,
  // including the current SSH port and project/catalog. Restart invalidates grants.
  const previews = new Map()
  function validatedRequest(sessionId, input, {allowedTargets = [], sshTargets = [], catalog, projectKey} = {}) {
    lifecycle.signal.throwIfAborted()
    folder(sessionId)
    const performance = evaluationLoad(input)
    if (Object.keys(input).some(k => !['location','target','modelConfig','dataset','confirmed','catalogVersion','caseId','caseThreshold','testType','concurrency','numPrompts',...Object.keys(fixedPrefixSchema)].includes(k))) throw new Error('不接受自定义命令、路径或未声明的参数。')
    if (Object.hasOwn(input,'catalogVersion') && (!catalog || input.catalogVersion !== catalog.version)) throw new Error('用例清单版本已变更，请刷新核对后再提交。')
    const {location, target, modelConfig, dataset} = input
    if (!['local','ssh'].includes(location)) throw new Error('评测位置无效。')
    if (location === 'local' && (platform !== 'linux' || target)) throw new Error('本地评测需要 Linux Host，且不接受 SSH 目标。')
    const authorizedTargets=allowedTargets.length?allowedTargets:sshTargets.map(machine=>machine.target)
    if (location === 'ssh' && (!Array.isArray(authorizedTargets) || !authorizedTargets.includes(validateTarget(target)))) throw new Error('目标不在本会话已登记评测机中。')
    // Performance-only datasets never reach the accuracy branch, and accuracy
    // datasets never borrow the perf table: each mode validates its own map.
    if (performance) {
      if (performance.mode!=='fixed_prefix' && (typeof dataset !== 'string' || !Object.hasOwn(performanceDatasetConfigs, dataset))) throw new Error('性能模式暂不支持该数据集。')
    } else {
      if (typeof dataset !== 'string' || !Object.hasOwn(datasetConfigs, dataset)) throw new Error('不支持的精度数据集。')
      if (!availableDatasets().includes(dataset)) throw new Error('LiveCodeBench 尚未配置受信离线评分镜像。')
    }
    if (!listEvaluationModelConfigs(rootDir).includes(modelConfig)) throw new Error('模型配置未获管理员授权（DSH_AISBENCH_MODEL_CONFIGS 或允许清单文件）。')
    const port = location === 'ssh' ? sshTargets.find(machine => machine.target === target)?.port : undefined
    return {performance,location,target,port,modelConfig,dataset, projectKey,catalogVersion:catalog?.version}
  }
  function planFixed(sessionId,input,opts) {
    const request=validatedRequest(sessionId,input,opts)
    if (request.performance?.mode!=='fixed_prefix' || 'planId' in input || 'confirmed' in input) throw new Error('请预览独立的定长负载。')
    const performancePlan=planPerformanceCases(opts?.catalog,input)
    const frozen=bindPerformanceCases(opts?.catalog,input)
    const now=Date.now(), planId=randomUUID()
    for(const [key,p] of previews) if(p.until<=now) previews.delete(key)
    if(previews.size>=2048 && !previews.has(sessionId)) throw new Error('待确认计划过多，请稍后再试。')
    previews.set(sessionId,{planId,key:JSON.stringify(request),frozen,until:now+15*60000})
    const {performance:p}=request
    return {executes:false,planId,testType:'performance',performanceMode:p.mode,...request,prefixTokens:Math.floor(p.inputTokens*9/10),...fixedBudget(p),
      scenarios:['none','single','multi'],performancePlan,cases:performancePlan.matched,
      note:(p.ramp?'预算按全部潜在档含预热计算；每档依次测三场景，平均 TTFT 和 TPOT 任一超过阈值则不启动下一档。缺证据中止，不推断容量上界。':'三组依次测试，不自动提高并发。共享前缀组每个前缀预热一次（输出 1 token），预热不计正式指标。')+(frozen?`拟验证 ${frozen.planned} 条用例，以分组实测证据为准。`:'独立测量，不计清单覆盖。')}
  }
  async function start(sessionId,input,opts={}) {
    if (input?.confirmed !== true) throw new Error('开始真实推理前需要明确确认。')
    const request=validatedRequest(sessionId,input,opts)
    const {performance,location,target,port,modelConfig,dataset,projectKey}=request, {catalog}=opts
    if (activeSessions.has(sessionId) || active.size >= 8) throw new Error('本会话已有任务，或 Host 已达并发上限。')
    const fixed=performance?.mode==='fixed_prefix'
    const caseCoverage = catalog && (performance ? bindPerformanceCases(catalog,input) : bindCases(catalog,dataset,modelConfig,input))
    if(fixed){
      const grant=previews.get(sessionId)
      if(!grant || grant.until<=Date.now() || grant.planId!==input.planId || grant.key!==JSON.stringify(request) || JSON.stringify(grant.frozen)!==JSON.stringify(caseCoverage)) throw new Error('请重新预览并明确确认相同目标、模型和定长负载。')
      previews.delete(sessionId)
    }
    const runId = randomUUID(), createdAt = iso()
    const run = {runId, sessionId, testType:performance?'performance':'accuracy', ...(performance && {performance,catalogVersion:catalog?.version}), status:'running', location, ...(location === 'ssh' && {target}), ...(port !== undefined && {port}),
      ...(typeof projectKey === 'string' && projectKey && {projectKey}), ...(caseCoverage && {caseCoverage}), modelConfig, ...(!fixed && {dataset}), ...(fixed && {performanceMode:'fixed_prefix'}), createdAt, phase:'submitted', logs:[`${createdAt} 已提交${fixed?'定长前缀对照':' AISBench '}后台执行；原始产物仅留评测机。`], metrics:[], artifactDir:`/tmp/dsh-aisbench-${runId}`}
    active.set(runId, run); activeSessions.add(sessionId)
    try { await store(sessionId, run) } catch (e) { active.delete(runId); activeSessions.delete(sessionId); throw e }
    const initial = clone(run)
    void launch(sessionId,run,opts).catch(async()=>{run.status='failed';run.error='后台执行失败，结果无法核验。';active.delete(run.runId);activeSessions.delete(sessionId);controllers.delete(run.runId);try{await store(sessionId,run)}catch{}})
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
  return {start, planFixed, get, list, verifyExisting, localAvailable: platform === 'linux', configDetails: () => evaluationCatalog(rootDir), configs: () => listEvaluationModelConfigs(rootDir), datasets: availableDatasets, dispose: () => { lifecycle.abort(); for(const controller of controllers.values())controller.abort() }}
}
