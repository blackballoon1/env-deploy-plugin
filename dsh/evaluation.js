import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { validateTarget } from './domain/ssh-target.js'

export const datasetConfigs = Object.freeze({
  gsm8k: 'gsm8k_gen_0_shot_cot_chat_prompt', aime2024: 'aime2024_gen_0_shot_chat_prompt',
  aime2026: 'aime2026_gen_0_shot_chat_prompt', livecodebench: 'livecodebench_0_shot_chat_v4_v5_v6',
  ceval: 'ceval_gen_0_shot_cot_chat_prompt', mmlu: 'mmlu_gen_0_shot_cot_chat_prompt',
  gpqa: 'gpqa_gen_0_shot_str', math500: 'math500_gen_0_shot_cot_chat_prompt',
})
const offlineImage = () => {
  const value = process.env.DSH_AISBENCH_LCB_SCORER_IMAGE || ''
  return /^[a-z0-9][a-z0-9./:_-]*@sha256:[a-f0-9]{64}$/u.test(value) ? value : ''
}
const availableDatasets = () => Object.keys(datasetConfigs).filter(id => id !== 'livecodebench' || offlineImage())
const shortName = /^[A-Za-z][A-Za-z0-9_]{0,119}$/u
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u
const allowedFile = rootDir => join(rootDir, 'allowed-model-configs.json')
export const listEvaluationModelConfigs = (rootDir) => {
  const names = (process.env.DSH_AISBENCH_MODEL_CONFIGS || '').split(',')
  if (rootDir) {
    // Host-side allowlist file: same trust plane as the environment variable, but editable without restarting DSH.
    try {
      const parsed = JSON.parse(readFileSync(allowedFile(rootDir), 'utf8'))
      if (Array.isArray(parsed)) names.push(...parsed.filter(v => typeof v === 'string'))
    } catch (error) { if (error.code !== 'ENOENT') throw new Error('模型配置允许清单不可读：' + allowedFile(rootDir), {cause: error}) }
  }
  return [...new Set(names.map(s => s.trim()).filter(s => shortName.test(s)))]
}
const failure = {
  'missing-cli': '评测机的 PATH 中没有 ais_bench，请先准备可信环境。',
  'missing-cwd': '评测机上没有已配置的工作目录。',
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
export function readEvaluationWorker(child, progress, signal) {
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
    const timer = setTimeout(abort, 24 * 3600000 + 90000)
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
  return async (run, progress, signal) => {
    const script = await readFile(new URL('./evaluation-worker.py', import.meta.url), 'utf8')
    const data = Buffer.from(JSON.stringify({runId: run.runId, modelConfig: run.modelConfig,
      datasetConfig: datasetConfigs[run.dataset], lcbImage: run.dataset === 'livecodebench' ? offlineImage() : '', gsm8kTest: process.env.DSH_AISBENCH_GSM8K_TEST || '', cwd: process.env.DSH_AISBENCH_CWD || ''})).toString('base64')
    const argv = ['-I', '-c', script, data]
    signal.throwIfAborted()
    const child = run.location === 'ssh'
      ? sshStream(run.target, ['python3', ...argv.map(quote)], {port: run.port})
      : spawn('python3', argv, { stdio: ['ignore', 'pipe', 'ignore'], shell: false })
    return readEvaluationWorker(child, progress, signal)
  }
}

export function createEvaluationService({rootDir, onUpdate, sshStream, executeRun = evaluationRunner(sshStream), platform = process.platform} = {}) {
  if (!rootDir) throw new Error('需要私有评测记录目录。')
  const active = new Map(), activeSessions = new Set()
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
      return current ? clone(current) : {...run, status:'incomplete', error:'Host 已失去本次执行跟踪；请核对评测机产物，不自动重跑。'}
    } catch (e) { if (e.code === 'ENOENT') return null; throw e }
  }
  async function list(sessionId) {
    let names
    try { names = await readdir(folder(sessionId)) } catch (e) { if (e.code === 'ENOENT') return []; throw e }
    const rows = await Promise.all(names.filter(s => s.endsWith('.json')).map(s => get(sessionId, s.slice(0, -5))))
    return rows.filter(Boolean).sort((a,b) => b.createdAt.localeCompare(a.createdAt))
  }
  async function launch(sessionId, run) {
    try {
      const result = await executeRun(clone(run), (phase) => {
        if (!Object.hasOwn(phases, phase) || run.logs.length >= 4 || run.phase === phase) return
        run.phase = phase
        run.logs.push(`${iso()} ${phases[phase]}`)
      }, lifecycle.signal)
      if (result && Object.hasOwn(failure, result.failure)) {
        run.status = 'failed'; run.error = failure[result.failure]
        if (Number.isInteger(result.code)) run.exitCode = result.code
      } else if (Array.isArray(result?.metrics)) {
        run.metrics = result.metrics.filter(m => m && typeof m.dataset === 'string' && (['accuracy','score','exact_match','f1'].includes(m.metric) || (run.dataset === 'livecodebench' && m.metric === 'pass@1' && m.value >= 0 && m.value <= 100)) && Number.isFinite(m.value) && typeof m.source === 'string' && m.source.startsWith('outputs/') && !m.source.split('/').includes('..')).slice(0,512)
        run.exitCode = 0; run.status = 'incomplete'
        run.error = run.metrics.length ? '读取到本次结果；尚未逐题核对目标 split 的样本完整性，不判定是否达标。' : 'AISBench 已退出，但未读取到可识别的本次结果指标。'
        const ev = result.evidence
        if (run.dataset === 'gsm8k' && ev?.expected === 1319 && ev.valid === 1319 && Number.isInteger(ev.correct) && ev.correct >= 0 && ev.correct <= 1319 && ev.splitBlob === 'e4c2ff4942b9a78bd74f04141224c11e28d12dc9' && run.metrics.some(m => m.source === ev.source && m.metric === 'accuracy' && Math.abs(m.value - 100 * ev.correct / 1319) <= 1e-6)) {
          run.status = 'completed'; run.evidence = ev; delete run.error
        }
      } else throw new Error('invalid worker result')
    } catch {
      run.status = 'failed'; run.error = '无法确认评测执行结果。请核对评测机 Python 3、连接及本次产物；跟踪中断不代表远端任务已停止。'
    }
    run.finishedAt = iso(); run.logs.push(`${run.finishedAt} ${run.error || '已核对标准 GSM8K test split 的全部 1319 个样本及 accuracy；未设阈值。'}`)
    try { await store(sessionId, run) } finally { active.delete(run.runId); activeSessions.delete(sessionId) }
  }
  async function start(sessionId, input, {allowedTargets = [], sshTargets = []} = {}) {
    lifecycle.signal.throwIfAborted()
    folder(sessionId)
    if (!input || input.confirmed !== true) throw new Error('开始真实推理前需要明确确认。')
    if (Object.keys(input).some(k => !['location','target','modelConfig','dataset','confirmed'].includes(k))) throw new Error('不接受自定义命令、路径或未声明的参数。')
    const {location, target, modelConfig, dataset} = input
    if (!['local','ssh'].includes(location)) throw new Error('评测位置无效。')
    if (location === 'local' && (platform !== 'linux' || target)) throw new Error('本地评测需要 Linux Host，且不接受 SSH 目标。')
    if (location === 'ssh' && (!Array.isArray(allowedTargets) || !allowedTargets.includes(validateTarget(target)))) throw new Error('目标不在本会话已登记机器中。')
    if (typeof dataset !== 'string' || !Object.hasOwn(datasetConfigs, dataset)) throw new Error('不支持的精度数据集。')
    if (!availableDatasets().includes(dataset)) throw new Error('LiveCodeBench 尚未配置受信离线评分镜像。')
    if (!listEvaluationModelConfigs(rootDir).includes(modelConfig)) throw new Error('模型配置未获管理员授权（DSH_AISBENCH_MODEL_CONFIGS 或允许清单文件）。')
    if (activeSessions.has(sessionId) || active.size >= 8) throw new Error('本会话已有任务，或 Host 已达并发上限。')
    const runId = randomUUID(), createdAt = iso()
    const port = location === 'ssh' ? sshTargets.find(machine => machine.target === target)?.port : undefined
    const run = {runId, testType:'accuracy', status:'running', location, ...(location === 'ssh' && {target}), ...(port !== undefined && {port}),
      modelConfig, dataset, createdAt, phase:'submitted', logs:[`${createdAt} 已提交 AISBench 后台执行；原始日志仅留评测机。`], metrics:[], artifactDir:`/tmp/dsh-aisbench-${runId}`}
    active.set(runId, run); activeSessions.add(sessionId)
    try { await store(sessionId, run) } catch (e) { active.delete(runId); activeSessions.delete(sessionId); throw e }
    const initial = clone(run)
    void launch(sessionId, run).catch(() => { /* Disk failure: stale running record is returned as incomplete. */ })
    return initial
  }
  return {start, get, list, localAvailable: platform === 'linux', configs: () => listEvaluationModelConfigs(rootDir), datasets: availableDatasets, dispose: () => lifecycle.abort()}
}
