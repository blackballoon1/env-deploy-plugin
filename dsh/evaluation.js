import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { sshCliBackend, validateTarget } from './remote.js'

const datasetConfigs = Object.freeze({
  gsm8k: 'gsm8k_gen_0_shot_cot_chat_prompt', aime2024: 'aime2024_gen_0_shot_chat_prompt',
  ceval: 'ceval_gen_0_shot_cot_chat_prompt', mmlu: 'mmlu_gen_0_shot_cot_chat_prompt',
  gpqa: 'gpqa_gen_0_shot_str', math500: 'math500_gen_0_shot_cot_chat_prompt',
})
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
  timeout: 'AISBench 超过 24 小时上限。',
  'cli-exit': 'AISBench 非零退出，请在评测机检查本次私有日志。',
}
const iso = () => new Date().toISOString()
const clone = structuredClone

function localWorker(argv) {
  return new Promise((resolve, reject) => {
    let output = '', size = 0
    const child = spawn('python3', argv, { stdio: ['ignore', 'pipe', 'ignore'], shell: false })
    child.stdout.on('data', chunk => {
      size += chunk.length
      if (size <= 512 * 1024) output += chunk
      else child.kill()
    })
    child.once('error', reject)
    child.once('close', code => code === 0 && size <= 512 * 1024 ? resolve(output) : reject(new Error('worker failed')))
  })
}
const quote = value => `'${value.replaceAll("'", "'\\''")}'`
async function execute(run) {
  const script = await readFile(new URL('./evaluation-worker.py', import.meta.url), 'utf8')
  const data = Buffer.from(JSON.stringify({runId: run.runId, modelConfig: run.modelConfig,
    datasetConfig: datasetConfigs[run.dataset], gsm8kTest: process.env.DSH_AISBENCH_GSM8K_TEST || '', cwd: process.env.DSH_AISBENCH_CWD || ''})).toString('base64')
  const argv = ['-I', '-c', script, data]
  // OpenSSH resolves the registered Host alias, uses its identity and verifies known_hosts.
  // Both backend variants join remote argv as shell words, so quote every word once.
  const output = run.location === 'ssh'
    ? await sshCliBackend().run(run.target, [['python3', ...argv].map(quote).join(' ')], {timeout: 24 * 3600000 + 90000})
    : await localWorker(argv)
  return JSON.parse(output)
}

export function createEvaluationService({rootDir, onUpdate, executeRun = execute, platform = process.platform} = {}) {
  if (!rootDir) throw new Error('需要私有评测记录目录。')
  const active = new Set(), activeSessions = new Set()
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
      if (run.status === 'running' && !active.has(runId)) return {...run, status:'incomplete', error:'Host 已失去本次执行跟踪；请核对评测机产物，不自动重跑。'}
      return run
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
      const result = await executeRun(clone(run))
      if (result && Object.hasOwn(failure, result.failure)) {
        run.status = 'failed'; run.error = failure[result.failure]
        if (Number.isInteger(result.code)) run.exitCode = result.code
      } else if (Array.isArray(result?.metrics)) {
        run.metrics = result.metrics.filter(m => m && typeof m.dataset === 'string' && ['accuracy','score','exact_match','f1'].includes(m.metric) && Number.isFinite(m.value) && typeof m.source === 'string' && m.source.startsWith('outputs/') && !m.source.split('/').includes('..')).slice(0,512)
        run.exitCode = 0; run.status = 'incomplete'
        run.error = run.metrics.length ? '读取到本次结果；尚未逐题核对目标 split 的样本完整性，不判定是否达标。' : 'AISBench 已退出，但未读取到可识别的本次结果指标。'
        const ev = result.evidence
        if (run.dataset === 'gsm8k' && ev?.expected === 1319 && ev.valid === 1319 && Number.isInteger(ev.correct) && ev.correct >= 0 && ev.correct <= 1319 && ev.splitBlob === 'e4c2ff4942b9a78bd74f04141224c11e28d12dc9' && run.metrics.some(m => m.source === ev.source && m.metric === 'accuracy' && Math.abs(m.value - 100 * ev.correct / 1319) <= 1e-6)) {
          run.status = 'completed'; run.evidence = ev; delete run.error
        }
      } else throw new Error('invalid worker result')
    } catch {
      run.status = 'failed'; run.error = '无法确认评测执行结果。请核对评测机 Python 3、连接、运行环境与本次产物。'
    }
    run.finishedAt = iso(); run.logs.push(`${run.finishedAt} ${run.error || '已核对标准 GSM8K test split 的全部 1319 个样本及 accuracy；未设阈值。'}`)
    try { await store(sessionId, run) } finally { active.delete(run.runId); activeSessions.delete(sessionId) }
  }
  async function start(sessionId, input, {allowedTargets = []} = {}) {
    folder(sessionId)
    if (!input || input.confirmed !== true) throw new Error('开始真实推理前需要明确确认。')
    if (Object.keys(input).some(k => !['location','target','modelConfig','dataset','confirmed'].includes(k))) throw new Error('不接受自定义命令、路径或未声明的参数。')
    const {location, target, modelConfig, dataset} = input
    if (!['local','ssh'].includes(location)) throw new Error('评测位置无效。')
    if (location === 'local' && (platform !== 'linux' || target)) throw new Error('本地评测需要 Linux Host，且不接受 SSH 目标。')
    if (location === 'ssh' && (!Array.isArray(allowedTargets) || !allowedTargets.includes(validateTarget(target)))) throw new Error('目标不在本会话已登记机器中。')
    if (typeof dataset !== 'string' || !Object.hasOwn(datasetConfigs, dataset)) throw new Error('不支持的精度数据集。')
    if (!listEvaluationModelConfigs(rootDir).includes(modelConfig)) throw new Error('模型配置未获管理员授权（DSH_AISBENCH_MODEL_CONFIGS 或允许清单文件）。')
    if (activeSessions.has(sessionId) || active.size >= 8) throw new Error('本会话已有任务，或 Host 已达并发上限。')
    const runId = randomUUID(), createdAt = iso()
    const run = {runId, testType:'accuracy', status:'running', location, ...(location === 'ssh' ? {target} : {}),
      modelConfig, dataset, createdAt, logs:[`${createdAt} 已提交 AISBench 后台执行；原始日志仅留评测机。`], metrics:[], artifactDir:`/tmp/dsh-aisbench-${runId}`}
    active.add(runId); activeSessions.add(sessionId)
    try { await store(sessionId, run) } catch (e) { active.delete(runId); activeSessions.delete(sessionId); throw e }
    const initial = clone(run)
    void launch(sessionId, run).catch(() => { /* Disk failure: stale running record is returned as incomplete. */ })
    return initial
  }
  return {start, get, list, configs: () => listEvaluationModelConfigs(rootDir)}
}
