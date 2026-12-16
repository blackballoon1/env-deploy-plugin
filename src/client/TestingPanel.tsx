import {PerformanceMapping,readPerformancePlan,type PerformancePlan} from './PerformanceMapping'
import {FixedPrefixForm, PrefixReport, type PrefixEvidence, type RampResult} from './FixedPrefixPerformance'
import {PerformanceModePicker} from './PerformanceModePicker'
import type { DraftContext, PrefixDraft } from './dialogue-templates'
import { CaseCatalogPanel, CaseResults, evaluationAnchor, shortVersion, type Catalog, type Coverage, type CaseRow, type RunCases } from './CaseCatalogPanel'
import type { TargetMachine } from './SessionOperations'
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { ClipboardCheck, Target } from 'lucide-react'

const accuracyDatasets = { gsm8k: 'GSM8K', aime2024: 'AIME 2024', aime2026: 'AIME 2026', livecodebench: 'LiveCodeBench (2024-08 – 2025-05)', ceval: 'C-Eval', mmlu: 'MMLU', gpqa: 'GPQA', math500: 'MATH-500' }
// TextVQA 是图文数据集，只出现在性能测试里：精度模式沿用 accuracyDatasets，
// 既不展示也不允许提交，避免把图片用例当成纯文本精度来跑。
const performanceDatasets = { gsm8k: 'GSM8K', aime2024: 'AIME 2024', textvqa: 'TextVQA（图文）' }
const datasets = { ...accuracyDatasets, ...performanceDatasets }
const statuses = { running: '执行中', completed: '已完成', incomplete: '结果不完整', failed: '执行失败' }
const phases = { submitted: '已提交', preflight: '检查评测环境', evaluating: '正在执行评测', collecting: '提取指标与核对样本' }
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
interface Run { caseCoverage?:RunCases
  runId: string; testType: TestType; status: keyof typeof statuses; location: 'local' | 'ssh'; target?: string; port?: number
  modelConfig: string; dataset: string; createdAt: string; finishedAt?: string; logs: string[]; phase?: keyof typeof phases
  evidence?: { expected?: number; valid?: number; correct?: number }
  fixedPrefixResult?: PrefixEvidence; rampResult?: RampResult; performance?: { mode?:string; ramp?:true; slaTtftMs?:number; slaTpotMs?:number; cardCount?:number; cardCountSource?:string; inputTokens?:number;outputTokens?:number;multiPrefixes?:number; concurrency: number; numPrompts: number }; performanceEvidence?: { successful?: number; failed?: number }
  metrics: {dataset: string; metric: string; value: number; unit?: string; source: string}[]; artifactDir?: string; error?: string
}

// 性能指标按“吞吐在前、延迟在后”的固定顺序展示，未知指标保留原名追加，
// 这样即便评测端新增指标也不会被静默丢弃。
const performanceMetrics = [
  {metric:'request_throughput', label:'请求吞吐', unit:'req/s'},
  {metric:'output_throughput', label:'输出吞吐', unit:'token/s'},
  {metric:'ttft_p50', label:'首 token 延迟 P50', unit:'ms'},
  {metric:'ttft_p95', label:'首 token 延迟 P95', unit:'ms'},
  {metric:'e2e_p50', label:'端到端延迟 P50', unit:'ms'},
  {metric:'e2e_p95', label:'端到端延迟 P95', unit:'ms'},
] as const
const performanceLabels = new Map<string,string>(performanceMetrics.map(row=>[row.metric,row.label]))
function metricText(value:number) {
  const rounded = Math.round(value*100)/100
  return Number.isFinite(rounded) ? String(rounded) : String(value)
}
// 性能测试的实测指标单独成块：中文名称 + 原始键名 + 单位，读不到时说明原因，
// 不把“还没跑完”“没有产物”“指标缺失”混成同一句话。
function PerformanceMetrics({metrics,status,evidence}:{metrics:Run['metrics'];status:Run['status'];evidence?:{successful?:number;failed?:number}}) {
  if (!metrics.length) return <p>{status === 'running' ? '评测进行中，完成后在此显示吞吐与延迟指标。' : status === 'failed' ? '本次执行失败，没有可用的性能指标。' : `尚无实测指标${evidence?.successful ? `（已成功 ${evidence.successful} 个请求，但未读到吞吐/延迟产物）` : ''}。`}</p>
  const ordered = performanceMetrics.flatMap(row => metrics.filter(m => m.metric === row.metric))
  const rest = metrics.filter(m => !performanceLabels.has(m.metric))
  return <dl className="test-metrics perf-metrics" aria-label="性能实测指标">{[...ordered,...rest].map((m,i) => <div key={`${m.metric}-${i}`}><dt>{performanceLabels.get(m.metric) ?? m.metric}<small>{m.metric}</small></dt><dd><strong>{metricText(m.value)}</strong> {m.unit}</dd></div>)}</dl>
}

async function request(url: string, init: RequestInit) {
  const response = await fetch(url, {cache: 'no-store', ...init})
  const body = await response.json().catch(() => null)
  if (!response.ok) throw new Error(typeof body?.error === 'string' ? body.error : `服务返回 HTTP ${response.status}`)
  if (!body) throw new Error('评测服务未返回 JSON。请检查插件后端版本。')
  return body
}

function Report({run,onVerify,verifying,model,machine}:{model:string;machine:string;run:Run;onVerify?:()=>void;verifying:boolean}) {
  const fixed = run.performance?.mode==='fixed_prefix' ? run.performance : undefined
  return <article className="eval-report" id={evaluationAnchor(run.runId)}>
    <header><strong>{run.testType === 'accuracy' ? (datasets[run.dataset as keyof typeof datasets] ?? run.dataset) : run.testType==='performance' ? fixed ? '定长前缀对照' : '真实数据集性能' : types[run.testType]} · {model}</strong><span>{statuses[run.status] ?? run.status}</span></header>
    {run.status === 'running' && run.phase && <p role="status">{phases[run.phase]}</p>}
    <dl className="detail-grid">
      {run.testType === 'accuracy' && run.metrics?.filter(m => (m.metric === 'accuracy' || m.metric === 'pass@1') && Number.isFinite(m.value) && (!m.unit || m.unit === '%')).map((m, i, items) => <div key={`accuracy-${i}`}><dt>{items.length > 1 ? `${m.dataset} · ` : ''}{m.metric === 'pass@1' ? 'pass@1' : '准确率'}</dt><dd><strong>{m.value.toFixed(2)}%</strong></dd></div>)}
      {run.testType === 'performance' && !fixed && <>
        <div><dt>数据集</dt><dd>{datasets[run.dataset as keyof typeof datasets] ?? run.dataset}</dd></div>
        {run.performance && <><div><dt>并发数</dt><dd>{run.performance.concurrency}</dd></div><div><dt>计划样本数</dt><dd>{run.performance.numPrompts}</dd></div></>}
        <div><dt>成功请求数</dt><dd>{run.performanceEvidence?.successful ?? '尚无实测数据'}</dd></div>
        {Number.isSafeInteger(run.performanceEvidence?.failed) && <div><dt>失败请求数</dt><dd>{run.performanceEvidence?.failed}</dd></div>}
      </>}
      <div><dt>运行 ID</dt><dd>{run.runId}</dd></div>
      <div><dt>评测端</dt><dd>{run.location === 'local' ? 'DSH Host 本地' : machine}</dd></div>
      <div><dt>创建时间</dt><dd>{run.createdAt}</dd></div>
      {run.testType !== 'performance' && Number.isSafeInteger(run.evidence?.valid) && <div><dt>有效样本数</dt><dd>{run.evidence?.valid}</dd></div>}
      {run.testType !== 'performance' && Number.isSafeInteger(run.evidence?.expected) && <div><dt>预期样本数</dt><dd>{run.evidence?.expected}</dd></div>}
      {run.testType !== 'performance' && Number.isSafeInteger(run.evidence?.correct) && <div><dt>答对样本数</dt><dd>{run.evidence?.correct}</dd></div>}
      {run.finishedAt && <div><dt>结束时间</dt><dd>{run.finishedAt}</dd></div>}
    </dl>
    {run.testType !== 'stability' && <CaseResults value={run.caseCoverage}/>}
    {onVerify && <button type="button" className="secondary-button" disabled={verifying} onClick={onVerify}>{verifying?"正在复核…":"复核原产物并关联 ACC-AIME2024（不重跑）"}</button>}
    {run.error && <p className="eval-error">{run.error}</p>}
    {fixed && fixed.inputTokens && fixed.outputTokens && fixed.multiPrefixes ? <PrefixReport load={{...fixed,inputTokens:fixed.inputTokens,outputTokens:fixed.outputTokens,multiPrefixes:fixed.multiPrefixes}} result={run.fixedPrefixResult} rampResult={run.rampResult}/> : run.testType === 'performance'
      ? <PerformanceMetrics metrics={run.metrics ?? []} status={run.status} evidence={run.performanceEvidence}/>
      : run.metrics?.length > 0 ? <dl className="test-metrics">{run.metrics.map((m,i) => <div key={i}><dt>{m.dataset ? `${m.dataset} · ` : ''}{m.metric}<small>{m.source}</small></dt><dd>{m.value} {m.unit}</dd></div>)}</dl> : <p>尚无实测指标。</p>}
    {run.artifactDir && <p>评测端产物目录：<code>{run.artifactDir}</code></p>}
    {run.logs?.length > 0 && <details><summary>执行日志（{run.logs.length} 条）</summary><pre>{run.logs.join('\n')}</pre></details>}
  </article>
}

export function TestingPanel({ sessionId, machines = [], onContext }: {sessionId?: string; machines?: TargetMachine[]; onContext?:(session:string|undefined,c:DraftContext)=>void}) {
  const [kind, setKind] = useState<TestType|'overview'>('overview')
  const [runs, setRuns] = useState<Run[]>()
  const [configs, setConfigs] = useState<string[]>([])
  const [config, setConfig] = useState('')
  const [accuracyDataset, setAccuracyDataset] = useState('gsm8k')
  const [selectedCase,setSelectedCase]=useState<{id:string;version:string;kind:string;threshold?:number;cards?:number;prefix?:PrefixDraft}>()
  const [prefixMode,setPrefixMode]=useState(false)
  const [performanceDataset, setPerformanceDataset] = useState('gsm8k')
  const [performance, setPerformance] = useState<{datasets:string[];maxConcurrency:number;maxSamples:Record<string,number>;fixedPrefix?:boolean;fixedPrefixRamp?:boolean}>()
  const [parallelism, setParallelism] = useState('1'), [samples, setSamples] = useState('1')
  const isPerformance = kind === 'performance'
  const fixedMode = isPerformance && prefixMode && !!performance?.fixedPrefix
  const dataset = isPerformance ? performanceDataset : accuracyDataset
  const setDataset = isPerformance ? setPerformanceDataset : setAccuracyDataset
  const concurrency = Number(parallelism), numPrompts = Number(samples)
  const maxSamples = performance?.maxSamples[dataset] ?? 0
  const validPerformance = !!performance && performance.datasets.includes(dataset) && Number.isSafeInteger(concurrency) && concurrency >= 1 && concurrency <= performance.maxConcurrency && Number.isSafeInteger(numPrompts) && numPrompts >= concurrency && numPrompts <= maxSamples
  const [enabledDatasets, setEnabledDatasets] = useState<string[]>([])
  const [location, setLocation] = useState<'local' | 'ssh'>('local')
  const [target, setTarget] = useState('')
  const [targets, setTargets] = useState<string[]>([])
  const [localAvailable, setLocalAvailable] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [submitError, setSubmitError] = useState<{kind:TestType|'overview';message:string}>()
  const [saving, setSaving] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const pending = useRef(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const running = runs?.some(run => run.status === 'running')
  const visible = runs?.filter(r => (r.testType ?? 'accuracy') === kind)
  const [services, setServices] = useState<{name:string; modelId?:string; endpoint?:string}[]>([])
  const [sshRows, setSshRows] = useState<{target:string; port?:number}[]>([])
  function modelLabel(key:string) {
    const aliases:Record<string,string> = {winch_glm53_chat:'glm5.3',winch_glm54_chat:'glm5.3',winch_qwen38_chat:'qwen38'}
    return aliases[key] ?? services.find(row=>row.name===key)?.modelId ?? key.replace(/^winch_(.+)_chat$/, '$1')
  }
  function machineLabel(key:string, savedPort?:number) {
    const m = machines.find(row => row.target === key || row.id === key || `${row.username}@${row.target}` === key)
    const host = [m?.address,key.split('@').pop(),m?.publicIp,m?.privateIp,m?.hostname].filter((v):v is string=>!!v).map(v=>v.replace(/^\[|\]$/g,'')).find(v=>/^(?:\d{1,3}\.){3}\d{1,3}$/.test(v) || /^[a-f\d:]+$/i.test(v) && v.includes(':'))
    const port = savedPort ?? sshRows.find(row=>row.target===key)?.port ?? m?.port ?? 22
    return host ? `${host.includes(':')?'['+host+']':host}:${port}` : 'IP 未登记'
  }
  const [scope,setScope]=useState('')
  const statsModel=configs.includes(scope)?scope:''
  const requestModel=kind==='overview'?statsModel||'__project__':config
  const draftModel=requestModel && requestModel!=='__project__' ? modelLabel(requestModel) : undefined
  const draftMachine=location==='local' && localAvailable ? 'DSH Host 本地' : target ? machineLabel(target) : undefined
  const [pendingCatalog,setPendingCatalog]=useState<Catalog>(), [catalog,setCatalog]=useState<Catalog>(), [coverage,setCoverage]=useState<Coverage>(), [plan,setPlan]=useState<CaseRow[]>([])
  const prefixKey=JSON.stringify([sessionId,config,!!performance?.fixedPrefixRamp,location,location==='ssh'?target:''])
  const [prefixSelection,setPrefixSelection]=useState<{key:string;load:PrefixDraft}>()
  const fixedPrefix=prefixSelection?.key===prefixKey ? prefixSelection.load : selectedCase?.version===catalog?.version ? selectedCase?.prefix : undefined
  const capturePrefix=useCallback((load:PrefixDraft)=>setPrefixSelection({key:prefixKey,load}),[prefixKey])
  const draftContext=useMemo<DraftContext>(()=>({model:draftModel,machine:draftMachine,accuracyDataset,performanceDataset,concurrency,numPrompts,fixedPrefix}),[draftModel,draftMachine,accuracyDataset,performanceDataset,concurrency,numPrompts,fixedPrefix])
  useEffect(()=>{onContext?.(sessionId,draftContext)},[onContext,sessionId,draftContext])
  const [performancePlan,setPerformancePlan]=useState<PerformancePlan>()
  const [planFor,setPlanFor]=useState(''), [reviewed,setReviewed]=useState('')
  const [openRun,setOpenRun]=useState(""), [verifying,setVerifying]=useState(""), [verifyMessage,setVerifyMessage]=useState("")
  useEffect(()=>{if((kind==="accuracy" || kind==="performance") && openRun){document.getElementById(evaluationAnchor(openRun))?.scrollIntoView({block:"nearest"});setOpenRun("")}},[kind,openRun])
  async function verify(run:Run) {
    if(verifying || !catalog)return
    setVerifying(run.runId);setVerifyMessage("")
    try {
      const data=await request("./evaluations",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({sessionId,action:"verify_existing",runId:run.runId,catalogVersion:catalog.version,confirmed:true})})
      setRuns(previous=>previous?.map(row=>row.runId===run.runId?data.run:row))
      setVerifyMessage("原产物已核验并计入覆盖，未重新推理。")
    }catch(e){setVerifyMessage(e instanceof Error?e.message:"无法复核原评测产物。")}
    finally{setVerifying("");setRefresh(i=>i+1)}
  }
  const explicit=selectedCase?.threshold!=null && selectedCase.kind===kind && accuracyDataset==='gsm8k' && selectedCase.version===catalog?.version ? {caseId:selectedCase.id,caseThreshold:selectedCase.threshold} : undefined
  const planKey = JSON.stringify([explicit,isPerformance ? 'performance' : 'accuracy',dataset,requestModel,sessionId,...(isPerformance ? [parallelism,samples] : [])])
  const reviewKey = JSON.stringify([planKey,location,location === 'ssh' ? machineLabel(target) : '',target,modelLabel(config),catalog?.version,isPerformance ? performancePlan : null])
  const planText=isPerformance ? `性能负载：${datasets[dataset as keyof typeof datasets] ?? dataset} · 并发 ${parallelism || '—'} · 样本 ${samples || '—'}${dataset === 'textvqa' ? ` · 每次请求携带 1 张图片（图文输入），样本上限 ${maxSamples || '—'}` : ''}。` : plan.length ? `本次计划验证 ${plan.length} 条：${plan.map(c=>c.id + (c.dataset==='aime2024' && c.threshold===null ? '（全量 30 题，仅记录准确率）' : c.threshold!=null?`（准确率 ≥ ${c.threshold}%）`:'')).join('、')}` : '独立评测：未匹配用例，不计入覆盖。'
  const canStart = (!selectedCase||selectedCase.version===catalog?.version) && (!explicit || plan.some(c=>c.id===explicit.caseId&&c.threshold===explicit.caseThreshold)) && !!catalog && planFor===planKey && (isPerformance ? validPerformance : kind === 'accuracy' && enabledDatasets.includes(dataset)) && !running && !!sessionId && configs.includes(config) && (location === 'local' ? localAvailable : targets.includes(target)) && !saving && !loadError

  useEffect(() => {
    if (!sessionId) return
    const controller = new AbortController()
    let timer: number
    async function load() {
      try {
        const data = await request(`./evaluations?${new URLSearchParams({sessionId: sessionId!,dataset,modelConfig:requestModel,...(explicit?{caseId:explicit.caseId,caseThreshold:String(explicit.caseThreshold)}:{}),...(isPerformance ? {testType:'performance',...(validPerformance && config ? {concurrency:String(concurrency),numPrompts:String(numPrompts)} : {})} : {})})}`, {signal: controller.signal})
        if (!Array.isArray(data.runs) || !Array.isArray(data.modelConfigs) || !data.modelConfigs.every((c: unknown) => typeof c === 'string')) throw new Error('评测服务返回了不兼容的数据。')
        if (!controller.signal.aborted) {
          setPerformancePlan(isPerformance ? readPerformancePlan(data.performancePlan) : undefined)
          setCatalog(data.catalog);setPendingCatalog(data.pendingCatalog);setCoverage(data.coverage);setPlan(isPerformance ? [] : data.plan??[]);setPlanFor(!isPerformance || (validPerformance && config) ? planKey : '');
          setRuns(data.runs); setConfigs(data.modelConfigs); setLoadError('')
          const enabled = Array.isArray(data.datasets) ? data.datasets.filter((id: unknown) => typeof id === 'string' && Object.hasOwn(accuracyDatasets, id)) : Object.keys(accuracyDatasets).filter(id => id !== 'aime2026' && id !== 'livecodebench')
          setEnabledDatasets(enabled)
          setAccuracyDataset(previous => enabled.includes(previous) ? previous : enabled[0] ?? 'gsm8k')
          const perf = data.performance
          if (Array.isArray(perf?.datasets) && Number.isSafeInteger(perf.maxConcurrency) && perf.maxConcurrency > 0 && perf.maxSamples) {
            const ids = perf.datasets.filter((id:unknown) => typeof id === 'string' && Object.hasOwn(performanceDatasets,id) && Number.isSafeInteger(perf.maxSamples[id]) && perf.maxSamples[id] > 0)
            setPerformance({...perf,datasets:ids,maxConcurrency:Math.min(64,perf.maxConcurrency)})
            setPerformanceDataset(previous => ids.includes(previous) ? previous : ids[0] ?? 'gsm8k')
          } else setPerformance(undefined)
          const allowed: string[] = Array.isArray(data.allowedTargets) ? data.allowedTargets.filter((t: unknown) => typeof t === 'string') : []
          setSshRows(Array.isArray(data.sshTargets) ? data.sshTargets : [])
          setServices(Array.isArray(data.modelServices) ? data.modelServices : [])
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
  }, [sessionId, refresh, dataset, config, isPerformance, planKey, validPerformance])

  const caseMemory=useRef<import('./CaseList').CaseMemory>(new Map())
  const [returnTo,setReturnTo]=useState<{id:string;version:string}>()
  function prefill(row:CaseRow,threshold?:number){
    if(!catalog)return
    const rule=row.performanceRule
    let prefix:PrefixDraft|undefined
    const message=(message:string)=>setSubmitError({kind:'overview',message})
    if(row.kind==='accuracy'){
      const ds=threshold!=null?'gsm8k':row.dataset
      if(!ds||!enabledDatasets.includes(ds))return message('此精度数据集当前不可用。')
      setAccuracyDataset(ds);changeKind('accuracy')
    }else if(rule){
      const selected=rule.modelConfig??config
      if(selected&&!configs.includes(selected))return message('规则限定的模型配置当前不可用。')
      if(rule.performanceMode==='fixed_prefix'){
        if(!performance?.fixedPrefix||rule.ramp&&!performance?.fixedPrefixRamp)return message('当前评测端未接入所需定长模式。')
        const {inputTokens,outputTokens,multiPrefixes,numPrompts,concurrency,ramp,slaTtftMs,slaTpotMs}=rule
        prefix={inputTokens,outputTokens,multiPrefixes,numPrompts,concurrency,ramp,slaTtftMs,slaTpotMs}
        setPrefixSelection({key:JSON.stringify([sessionId,selected,!!performance.fixedPrefixRamp,location,location==='ssh'?target:'']),load:prefix})
        setPrefixMode(true)
      }else{
        if(!performance?.datasets.includes(rule.dataset))return message('当前评测端未接入该性能数据集。')
        setPrefixMode(false);setPerformanceDataset(rule.dataset);setParallelism(String(rule.concurrency));setSamples(String(rule.numPrompts))
      }
      setConfig(selected);changeKind('performance')
    }else return message('请先关联执行规则。')
    setReturnTo({id:row.id,version:catalog.version})
    setSelectedCase({id:row.id,kind:rule?'performance':'accuracy',version:catalog.version,threshold,prefix,cards:rule?.performanceMode?rule.cardCount:undefined})
  }
  function changeKind(next: typeof kind) {
    if (kind !== next) { if(next!=='overview')setReturnTo(undefined);setSelectedCase(undefined); dialog.current?.close(); setReviewed(''); setSubmitError(undefined); setKind(next) }
  }

  function review(event: FormEvent) {
    event.preventDefault()
    if (canStart && catalog) {setReviewed(reviewKey);dialog.current?.showModal()}
  }
  async function start() {
    if (!canStart || pending.current || reviewed !== reviewKey || !catalog) return
    pending.current = true; setSaving(true); setSubmitError(undefined); dialog.current?.close()
    try {
      const data = await request('./evaluations', {method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify({sessionId, location, ...(location === 'ssh' ? {target} : {}), modelConfig:config, dataset, ...explicit, ...(isPerformance ? {testType:'performance',concurrency,numPrompts} : {}), catalogVersion:catalog.version, confirmed:true})})
      if (typeof data.run?.runId !== 'string') throw new Error('未收到有效运行 ID；请先刷新记录再决定是否重试。')
      setRuns(previous => [data.run, ...(previous ?? []).filter(run => run.runId !== data.run.runId)])
    } catch (error) { setSubmitError({kind,message:error instanceof Error ? error.message : '未能确认是否创建任务，请检查运行记录。'}) }
    finally { pending.current = false; setSaving(false); setRefresh(i => i + 1) }
  }
  return <main className="deployment-panel" aria-labelledby="testing-workbench-link"><div className="panel-scroll"><div className="panel-container eval-panel">
    <nav className="log-mode-switch" aria-label="测试工作台视图"><button type="button" aria-pressed={kind==='overview'} className={kind==='overview'?'primary-button':'secondary-button'} onClick={()=>changeKind('overview')}>用例管理</button>{(Object.keys(types) as TestType[]).map(k => <button type="button" key={k} aria-pressed={kind === k} className={kind === k ? 'primary-button' : 'secondary-button'} onClick={() => changeKind(k)}>{types[k]}</button>)}</nav>
    {kind==='overview' ? <>{sessionId ? <>{submitError?.kind==='overview'&&<p role="alert" className="eval-error">{submitError.message}</p>}<CaseCatalogPanel memory={caseMemory.current} returnId={returnTo?.version===catalog?.version?returnTo?.id:undefined} onPrefill={prefill} draftContext={draftContext} sessionId={sessionId} catalog={catalog} pendingCatalog={pendingCatalog} coverage={coverage} modelLabel={modelLabel} config={statsModel} configs={configs} setConfig={setScope} onChange={()=>setRefresh(i=>i+1)} onOpenRun={id=>{const run=runs?.find(run=>run.runId===id);if(!run)return false;setOpenRun(id);setKind(run.testType??"accuracy");return true}}/></> : <p className="slot-empty">请在 DSH 会话内打开用例管理。查看清单无需 SSH 机器。</p>}{loadError && <p className="eval-error" role="alert">无法刷新用例：{loadError} <button onClick={()=>setRefresh(i=>i+1)}>重试</button></p>}</> : <>    <section className="surface"><header className="card-header"><div className="card-title"><Target size={18}/><h2>{types[kind]}</h2></div></header>
    {selectedCase&&selectedCase.kind===kind&&<div className="case-focus">来自用例 {selectedCase.id} · {selectedCase.version===catalog?.version?'已预填。修改负载后以最新预览的关联编号为准。':'基线已改变，请返回用例管理重新选择。'}{selectedCase.cards&&`要求 ${selectedCase.cards} 张物理卡，请核实后勾选。`}<button onClick={()=>changeKind('overview')}>返回原用例</button></div>}
    {kind === 'stability' ? <StabilityOverview/> : !sessionId ? <p className="slot-empty">请在 DSH 会话内打开测试工作台。独立预览不会执行评测。</p> : <>{isPerformance && performance?.fixedPrefix && <PerformanceModePicker fixed={fixedMode} onChange={setPrefixMode}/>}<form className="eval-form" onSubmit={fixedMode ? e=>e.preventDefault() : review}>
      <p>{fixedMode ? '先选择生成合成请求的评测机和目标模型，再配置三组对照负载。' : isPerformance ? '选择真实数据集、并发上限和样本数。题目保留自然长度，不指定共享前缀。' : '使用评测端已配置的模型服务和数据集发起真实请求，不部署或重启服务。'}</p>
      <div className="preparation-fields">
        <label>评测端<select value={location} onChange={e => setLocation(e.target.value as typeof location)}><option value="local" disabled={!localAvailable}>DSH Host 本地</option><option value="ssh">已登记 SSH 机器</option></select></label>
        {location === 'ssh' && <label>评测机<select required value={target} onChange={e => setTarget(e.target.value)}><option value="">请选择</option>{targets.map(t => <option key={t} value={t}>{machineLabel(t)}</option>)}</select></label>}
        <label>待测模型服务{configs.length === 1 ? <output>{modelLabel(config)}</output> : <select required value={config} onChange={e => setConfig(e.target.value)}>{!configs.length && <option value="">无可用配置</option>}{configs.map(c => <option key={c} value={c}>{modelLabel(c)}</option>)}</select>}</label>
        {!fixedMode && <label>数据集<select value={dataset} onChange={e => setDataset(e.target.value)}>{isPerformance && !performance?.datasets.length && <option value="">暂无性能数据集</option>}{Object.entries(isPerformance ? performanceDatasets : accuracyDatasets).filter(([id])=>!isPerformance || performance?.datasets.includes(id)).map(([id,name]) => <option key={id} value={id} disabled={!isPerformance && !enabledDatasets.includes(id)}>{name}{id === 'livecodebench' && !enabledDatasets.includes(id) ? '（未配置离线评分）' : ''}</option>)}</select></label>}
        {isPerformance && !fixedMode && <>
          <label>并发数<input type="number" required min={1} max={performance?.maxConcurrency} step={1} value={parallelism} onChange={e=>setParallelism(e.target.value)}/></label>
          <label>请求样本数<input type="number" required min={Math.max(1,concurrency)} max={maxSamples} step={1} value={samples} onChange={e=>setSamples(e.target.value)}/></label>
        </>}
      </div>
      {isPerformance && !fixedMode && !validPerformance && <p role="status">{performance?.datasets.length ? `并发数须为 1–${performance.maxConcurrency} 的整数；样本数须为 1–${maxSamples} 的整数且不少于并发数。` : '暂无可用性能配置；不能发起性能评测。'}</p>}
      {isPerformance && !fixedMode && dataset === 'textvqa' && <p>TextVQA 走图文请求，需要评测机已准备好 <code>ais_bench/datasets/textvqa/textvqa_json/textvqa_val.jsonl</code> 与同数据根下的 <code>train_images/</code> 原始 JPEG；缺数据时提交会在预检阶段失败，不会向模型发请求。</p>}
      {location === 'ssh' && <p>{!targets.length ? '后端没有可选评测机。请在当前对话重新登记 SSH 目标机器，然后刷新。' : '评测将使用当前会话登记的 SSH 连接和端口。'}</p>}
      {runs && !loadError && !configs.length && <p>请管理员在 DSH Host 设置 DSH_AISBENCH_MODEL_CONFIGS 并确保配置在评测端可用。</p>}
      {!fixedMode && <><p>{planFor===planKey?planText:isPerformance?'正在读取性能计划…':'正在匹配用例…'}（仅预览，不消耗推理资源）</p>
      {isPerformance && validPerformance && !loadError && planFor===planKey && <PerformanceMapping plan={performancePlan}/>}
      <button type="submit" className="primary-button" disabled={!canStart}>{saving ? '正在提交…' : running ? '本会话已有任务在执行' : '核对评测任务'}</button>
      {submitError?.kind === kind && <p role="alert" className="eval-error">提交未确认：{submitError.message}</p>}
      </>}
    </form>{fixedMode && <FixedPrefixForm allowRamp={performance?.fixedPrefixRamp===true} key={prefixKey} catalogVersion={catalog?.version} requestedCards={selectedCase?.cards} initialLoad={fixedPrefix} onLoadChange={capturePrefix} sessionId={sessionId} config={config} location={location} target={target} ready={(!selectedCase||selectedCase.version===catalog?.version) && !!runs && !loadError && !running && configs.includes(config) && (location==='local'?localAvailable:targets.includes(target))} refresh={()=>setRefresh(i=>i+1)}/>}</>}</section>
    {sessionId && <section className="surface"><header className="card-header"><div className="card-title"><ClipboardCheck size={18}/><h2>{types[kind]} · 本会话记录</h2></div><button className="secondary-button" onClick={() => setRefresh(i => i+1)}>刷新</button></header>
      {loadError && <p role="status" className="slot-empty eval-error">无法刷新：{loadError}{runs && '（保留上次读取的记录）'}</p>}
      {!visible?.length && !loadError && <p className="slot-empty">{runs ? '本会话尚无评测记录。' : '正在读取评测记录…'}</p>}
      {kind==="accuracy" && verifyMessage && <p role="status">{verifyMessage}</p>}
      {visible?.map(run => <Report key={run.runId} run={run} model={modelLabel(run.modelConfig)} machine={machineLabel(run.target??'',run.port)} verifying={!!verifying} onVerify={kind==='accuracy' && run.dataset==="aime2024" && run.status==="incomplete" && run.finishedAt && run.phase==="collecting" && catalog?.source==="builtin" && run.caseCoverage?.catalogVersion===catalog.version ? ()=>void verify(run) : undefined}/>)}
    </section>}
    <dialog ref={dialog} onClose={()=>{if(!dialog.current?.open)setReviewed('')}} className="surface approval-dialog" aria-labelledby="eval-confirm"><h2 id="eval-confirm">确认发起真实评测？</h2><p>将在 {location === 'local' ? 'DSH Host 本地' : machineLabel(target)} 使用 {modelLabel(config)} 运行 {datasets[dataset as keyof typeof datasets]} {isPerformance ? '性能评测' : '精度评测'}，消耗推理服务资源。</p><p>{catalog && shortVersion(catalog.version)} · {planText}</p>{isPerformance && planFor===planKey && !loadError && <PerformanceMapping plan={performancePlan}/>} {reviewed && reviewKey!==reviewed && <p role="alert">计划已更新，请取消并重新核对。</p>}<footer><button className="secondary-button" autoFocus onClick={() => dialog.current?.close()}>取消</button><button className="primary-button" disabled={!canStart || reviewed!==reviewKey} onClick={start}>确认并运行</button></footer></dialog>
    </>}
  </div></div></main>
}
