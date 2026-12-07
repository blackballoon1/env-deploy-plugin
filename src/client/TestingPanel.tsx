import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ClipboardCheck, Target } from 'lucide-react'

const datasets = { gsm8k: 'GSM8K', aime2024: 'AIME 2024', aime2026: 'AIME 2026', livecodebench: 'LiveCodeBench (2024-08 – 2025-05)', ceval: 'C-Eval', mmlu: 'MMLU', gpqa: 'GPQA', math500: 'MATH-500' }
const statuses = { running: '执行中', completed: '已完成', incomplete: '结果不完整', failed: '执行失败' }
const phases = { submitted: '已提交', preflight: '检查评测环境', evaluating: 'AISBench 正在评测', collecting: '提取指标与核对样本' }
const types = {accuracy: '精度测试', performance: '性能测试', stability: '长稳测试'} as const
type TestType = keyof typeof types
function StabilityOverview() {
  return <div className="eval-form">
    <p>长稳执行器尚未接入，目前仅可查看本会话的长稳记录，不会向模型发送请求。</p>
    <dl className="detail-grid">
      <div><dt>持续负载</dt><dd>目标并发或请求速率、计划运行时长</dd></div>
      <div><dt>分时观测</dt><dd>按统计窗口查看请求数、错误率和延迟变化</dd></div>
      <div><dt>结束条件</dt><dd>区分按时结束、手动停止和因连续失败提前停止</dd></div>
    </dl>
  </div>
}
interface Run {
  runId: string; testType: TestType; status: keyof typeof statuses; location: 'local' | 'ssh'; target?: string
  modelConfig: string; dataset: string; createdAt: string; finishedAt?: string; logs: string[]; phase?: keyof typeof phases
  evidence?: { expected?: number; valid?: number; correct?: number }
  metrics: {dataset: string; metric: string; value: number; unit?: string; source: string}[]; artifactDir?: string; error?: string
}

async function request(url: string, init: RequestInit) {
  const response = await fetch(url, {cache: 'no-store', ...init})
  const body = await response.json().catch(() => null)
  if (!response.ok) throw new Error(typeof body?.error === 'string' ? body.error : `服务返回 HTTP ${response.status}`)
  if (!body) throw new Error('评测服务未返回 JSON。请检查插件后端版本。')
  return body
}

function Report({ run }: {run: Run}) {
  return <article className="eval-report">
    <header><strong>{run.testType === 'accuracy' ? (datasets[run.dataset as keyof typeof datasets] ?? run.dataset) : types[run.testType]} · {run.modelConfig}</strong><span>{statuses[run.status] ?? run.status}</span></header>
    {run.status === 'running' && run.phase && <p role="status">{phases[run.phase]}</p>}
    <dl className="detail-grid">
      {run.testType === 'accuracy' && run.metrics?.filter(m => (m.metric === 'accuracy' || m.metric === 'pass@1') && Number.isFinite(m.value) && (!m.unit || m.unit === '%')).map((m, i, items) => <div key={`accuracy-${i}`}><dt>{items.length > 1 ? `${m.dataset} · ` : ''}{m.metric === 'pass@1' ? 'pass@1' : '准确率'}</dt><dd><strong>{m.value.toFixed(2)}%</strong></dd></div>)}
      <div><dt>运行 ID</dt><dd>{run.runId}</dd></div>
      <div><dt>评测端</dt><dd>{run.location === 'local' ? 'DSH Host 本地' : run.target}</dd></div>
      <div><dt>创建时间</dt><dd>{run.createdAt}</dd></div>
      {Number.isSafeInteger(run.evidence?.valid) && <div><dt>有效样本数</dt><dd>{run.evidence?.valid}</dd></div>}
      {Number.isSafeInteger(run.evidence?.expected) && <div><dt>预期样本数</dt><dd>{run.evidence?.expected}</dd></div>}
      {Number.isSafeInteger(run.evidence?.correct) && <div><dt>答对样本数</dt><dd>{run.evidence?.correct}</dd></div>}
      {run.finishedAt && <div><dt>结束时间</dt><dd>{run.finishedAt}</dd></div>}
    </dl>
    {run.error && <p className="eval-error">{run.error}</p>}
    {run.metrics?.length > 0 ? <dl className="test-metrics">{run.metrics.map((m,i) => <div key={i}><dt>{m.dataset ? `${m.dataset} · ` : ''}{m.metric}<small>{m.source}</small></dt><dd>{m.value} {m.unit}</dd></div>)}</dl> : <p>尚无实测指标。</p>}
    {run.artifactDir && <p>评测端产物目录：<code>{run.artifactDir}</code></p>}
    {run.logs?.length > 0 && <details><summary>执行日志（{run.logs.length} 条）</summary><pre>{run.logs.join('\n')}</pre></details>}
  </article>
}

export function TestingPanel({ sessionId }: {sessionId?: string}) {
  const [kind, setKind] = useState<TestType>('accuracy')
  const [runs, setRuns] = useState<Run[]>()
  const [configs, setConfigs] = useState<string[]>([])
  const [config, setConfig] = useState('')
  const [dataset, setDataset] = useState('gsm8k')
  const [enabledDatasets, setEnabledDatasets] = useState<string[]>([])
  const [location, setLocation] = useState<'local' | 'ssh'>('local')
  const [target, setTarget] = useState('')
  const [targets, setTargets] = useState<string[]>([])
  const [localAvailable, setLocalAvailable] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [submitError, setSubmitError] = useState('')
  const [saving, setSaving] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const pending = useRef(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const running = runs?.some(run => run.status === 'running')
  const visible = runs?.filter(r => (r.testType ?? 'accuracy') === kind)
  const canStart = kind === 'accuracy' && !running && !!sessionId && configs.includes(config) && enabledDatasets.includes(dataset) && (location === 'local' ? localAvailable : targets.includes(target)) && !saving && !loadError

  useEffect(() => {
    if (!sessionId) return
    const controller = new AbortController()
    let timer: number
    async function load() {
      try {
        const data = await request(`./evaluations?${new URLSearchParams({sessionId: sessionId!})}`, {signal: controller.signal})
        if (!Array.isArray(data.runs) || !Array.isArray(data.modelConfigs) || !data.modelConfigs.every((c: unknown) => typeof c === 'string')) throw new Error('评测服务返回了不兼容的数据。')
        if (!controller.signal.aborted) {
          setRuns(data.runs); setConfigs(data.modelConfigs); setLoadError('')
          const enabled = Array.isArray(data.datasets) ? data.datasets.filter((id: unknown) => typeof id === 'string' && Object.hasOwn(datasets, id)) : Object.keys(datasets).filter(id => id !== 'aime2026' && id !== 'livecodebench')
          setEnabledDatasets(enabled)
          setDataset(previous => enabled.includes(previous) ? previous : enabled[0] ?? 'gsm8k')
          const allowed: string[] = Array.isArray(data.allowedTargets) ? data.allowedTargets.filter((t: unknown) => typeof t === 'string') : []
          setTargets(allowed)
          setTarget(previous => allowed.includes(previous) ? previous : allowed.length === 1 ? allowed[0] : '')
          setLocalAvailable(data.localAvailable !== false)
          if (data.localAvailable === false) setLocation('ssh')
          setConfig(previous => data.modelConfigs.includes(previous) ? previous : data.modelConfigs[0] ?? '')
        }
      } catch (error) {
        if (!controller.signal.aborted) setLoadError(error instanceof Error ? error.message : '无法读取评测记录')
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(load, 4000)
      }
    }
    void load()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [sessionId, refresh])

  function review(event: FormEvent) {
    event.preventDefault()
    if (canStart) dialog.current?.showModal()
  }
  async function start() {
    if (!canStart || pending.current) return
    pending.current = true; setSaving(true); setSubmitError(''); dialog.current?.close()
    try {
      const data = await request('./evaluations', {method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify({sessionId, location, ...(location === 'ssh' ? {target} : {}), modelConfig:config, dataset, confirmed:true})})
      if (typeof data.run?.runId !== 'string') throw new Error('未收到有效运行 ID；请先刷新记录再决定是否重试。')
      setRuns(previous => [data.run, ...(previous ?? []).filter(run => run.runId !== data.run.runId)])
    } catch (error) { setSubmitError(error instanceof Error ? error.message : '未能确认是否创建任务，请检查运行记录。') }
    finally { pending.current = false; setSaving(false); setRefresh(i => i + 1) }
  }
  return <main className="deployment-panel" aria-labelledby="testing-workbench-link"><div className="panel-scroll"><div className="panel-container eval-panel">
    <div role="group" aria-label="测试类型">{(Object.keys(types) as TestType[]).map(k => <button type="button" key={k} aria-pressed={kind === k} className={kind === k ? 'primary-button' : 'secondary-button'} onClick={() => setKind(k)}>{types[k]}</button>)}</div>
    <section className="surface"><header className="card-header"><div className="card-title"><Target size={18}/><h2>{types[kind]}</h2></div></header>
    {kind === 'stability' ? <StabilityOverview/> : kind === 'performance' ? <p className="slot-empty">执行能力尚未接入。此页用于展示吞吐量、首 token 延迟和请求延迟分位数；没有实测数据时不生成指标。</p> : !sessionId ? <p className="slot-empty">请在 DSH 会话内打开测试工作台。独立预览不会执行评测。</p> : <form className="eval-form" onSubmit={review}>
      <p>使用评测端已配置的模型服务和数据集发起真实请求，不部署或重启服务。</p>
      <div className="preparation-fields">
        <label>评测端<select value={location} onChange={e => setLocation(e.target.value as typeof location)}><option value="local" disabled={!localAvailable}>DSH Host 本地</option><option value="ssh">已登记 SSH 机器</option></select></label>
        {location === 'ssh' && <label>SSH 目标<select required value={target} onChange={e => setTarget(e.target.value)}><option value="">请选择</option>{targets.map(t => <option key={t}>{t}</option>)}</select></label>}
        <label>模型服务配置<select required value={config} onChange={e => setConfig(e.target.value)}>{!configs.length && <option value="">无可用配置</option>}{configs.map(c => <option key={c}>{c}</option>)}</select></label>
        <label>数据集<select value={dataset} onChange={e => setDataset(e.target.value)}>{Object.entries(datasets).map(([id,name]) => <option key={id} value={id} disabled={!enabledDatasets.includes(id)}>{name}{id === 'livecodebench' && !enabledDatasets.includes(id) ? '（未配置离线评分）' : ''}</option>)}</select></label>
      </div>
      {location === 'ssh' && <p>{!targets.length ? '后端没有可选评测机。请在当前对话重新登记 SSH 目标机器，然后刷新。' : '评测将使用当前会话登记的 SSH 连接和端口。'}</p>}
      {runs && !loadError && !configs.length && <p>请管理员在 DSH Host 设置 DSH_AISBENCH_MODEL_CONFIGS 并确保配置在评测端可用。</p>}
      <button type="submit" className="primary-button" disabled={!canStart}>{saving ? '正在提交…' : running ? '本会话已有任务在执行' : '核对评测任务'}</button>
      {submitError && <p role="alert" className="eval-error">提交未确认：{submitError}</p>}
    </form>}</section>
    {sessionId && <section className="surface"><header className="card-header"><div className="card-title"><ClipboardCheck size={18}/><h2>{types[kind]} · 本会话记录</h2></div><button className="secondary-button" onClick={() => setRefresh(i => i+1)}>刷新</button></header>
      {loadError && <p role="status" className="slot-empty eval-error">无法刷新：{loadError}{runs && '（保留上次读取的记录）'}</p>}
      {!visible?.length && !loadError && <p className="slot-empty">{runs ? '本会话尚无评测记录。' : '正在读取评测记录…'}</p>}
      {visible?.map(run => <Report key={run.runId} run={run}/>)}
    </section>}
    <dialog ref={dialog} className="surface approval-dialog" aria-labelledby="eval-confirm"><h2 id="eval-confirm">确认发起真实评测？</h2><p>将在 {location === 'local' ? 'DSH Host 本地' : target} 使用 {config} 运行 {datasets[dataset as keyof typeof datasets]} 精度评测，消耗推理服务资源。</p><footer><button className="secondary-button" autoFocus onClick={() => dialog.current?.close()}>取消</button><button className="primary-button" disabled={!canStart} onClick={start}>确认并运行</button></footer></dialog>
  </div></div></main>
}
