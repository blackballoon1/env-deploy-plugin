import {ExecutionDetails} from './ExecutionDetails'
import {StabilityForm,StabilityReport,type StabilityResult} from './Stability'
import {taskCode} from './task-label'
import {Soak,SoakDialog} from './Soak'
import {useSoakRecords} from './soak-records'
import {LoadMatrix} from './LoadMatrix'
import {batchProgress,reusableLoads,type MixedLoad,type ReuseMode} from './accuracy-queue'
import {ProjectTasks} from './ProjectTasks'
import {StabilityProgress,TaskCenter} from './TaskCenter'
import {Rates} from './CaseOverview'
import './workbench.css'
import {PerformanceMapping,readPerformancePlan,type PerformancePlan} from './PerformanceMapping'
import {FixedPrefixForm, PrefixReport, type PrefixEvidence, type RampResult} from './FixedPrefixPerformance'
import {PerformanceModePicker,selectPrefixMode} from './PerformanceModePicker'
import {EvalScopeForm} from './EvalScopeForm'
import {ExecutionCommand} from './ExecutionCommand'
import {SuiteReport,type Stage,type SuiteRow} from './SuiteReport'
import {PromptPerformance} from './PromptPerformance'
import {AccuracyBatch,BatchCenter,isBatchActive,type BatchRecord} from './AccuracyBatch'
import {EnvironmentCheck,inspectionWarnings,type EnvironmentSnapshot} from './EnvironmentCheck'
import {BatchReport} from './BatchReport'
import {ReportCenter} from './ReportCenter'
import {appendDraft} from './draft-bridge'
import type { DraftContext, PrefixDraft } from './dialogue-templates'
import { CaseCatalogPanel, CaseResults, evaluationAnchor, shortVersion, type Catalog, type Coverage, type CaseRow, type RunCases } from './CaseCatalogPanel'
import type { TargetMachine } from './evaluator-machine'
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import {workbenchFetch} from './workbench-fetch'
import { ClipboardCheck, Target, LayoutDashboard, ListChecks, Play, ListTodo, FileChartColumnIncreasing } from 'lucide-react'

const accuracyDatasets = { gsm8k: 'GSM8K', aime2024: 'AIME 2024', aime2026: 'AIME 2026', livecodebench: 'LiveCodeBench (2024-08 – 2025-05)', ceval: 'C-Eval', mmlu: 'MMLU', gpqa: 'GPQA', math500: 'MATH-500' }
// TextVQA 是图文数据集，只出现在性能测试里：精度模式沿用 accuracyDatasets，
// 既不展示也不允许提交，避免把图片用例当成纯文本精度来跑。
const performanceDatasets = { gsm8k: 'GSM8K', aime2024: 'AIME 2024', textvqa: 'TextVQA（图文）' }
const datasets = { ...accuracyDatasets, ...performanceDatasets,evalscope_aime2024:'AIME 2024 真实题面',evalscope_prompt:'重复提示词（最多输出 128 token）' }
const statuses = { running: '执行中',stopping:'停止中',completed: '已完成', incomplete: '结果不完整', failed: '执行失败',cancelled:'人工停止' }
const phases = { submitted: '已提交', preflight: '检查评测环境', evaluating: '正在执行评测', collecting: '提取指标与核对样本' }
const types = {accuracy: '精度测试', performance: '性能测试', stability: '长稳测试'} as const
type TestType = keyof typeof types
export interface Run {
  commandInputs?:Record<number,{model?:string;url?:string;warmupNum?:number;maxPromptLength?:number;thinkingKey?:string}>
  sessionId?:string;batchId?:string;catalogVersion?:string;performanceMode?:string
  suiteLive?:{updatedAt:string;completed?:number;failed?:number;warm?:number;elapsedMs?:number;rate?:number;ttft?:number}
  suiteResult?:{rows:SuiteRow[];summary?:string};suiteProgress?:Stage; caseCoverage?:RunCases;engine?:string
  runId: string; testType: TestType; status: keyof typeof statuses|'stopping'; location: 'local' | 'ssh'; target?: string; port?: number
  modelConfig: string; dataset: string; createdAt: string; finishedAt?: string; logs: string[]; phase?: keyof typeof phases
  evidence?: { expected?: number; valid?: number; correct?: number }
  stopReason?:string;stopRequestedAt?:string
  stability?:{durationSeconds:number};stabilityResult?:StabilityResult;progress?:{completed:number;failed:number;elapsedMs:number}
  fixedPrefixResult?: PrefixEvidence; rampResult?: RampResult; performance?: { total?:number; suite?:Record<string,unknown>;mode?:string; ramp?:true; slaTtftMs?:number; slaTpotMs?:number; cardCount?:number; cardCountSource?:string; inputTokens?:number;outputTokens?:number;multiPrefixes?:number; concurrency: number; numPrompts: number }; performanceEvidence?: { successful?: number; failed?: number }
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
  const output=metrics.find(m=>m.metric==='output_throughput')
  return <>{output&&<p>输出吞吐 {metricText(output.value)} {output.unit}</p>}<details><summary>详细指标</summary><dl className="test-metrics perf-metrics" aria-label="性能实测指标">{[...ordered,...rest].map((m,i) => <div key={`${m.metric}-${i}`}><dt>{performanceLabels.get(m.metric) ?? m.metric}<small>{m.metric}</small></dt><dd><strong>{metricText(m.value)}</strong> {m.unit}</dd></div>)}</dl></details></>
}

async function request(url: string, init: RequestInit) {
  const response = await workbenchFetch(url, init)
  const body = await response.json().catch(() => null)
  if (!response.ok) throw new Error(typeof body?.error === 'string' ? body.error : `服务返回 HTTP ${response.status}`)
  if (!body) throw new Error('评测服务未返回 JSON。请检查插件后端版本。')
  return body
}

function Report({run,onVerify,verifying,model,machine}:{model:string;machine:string;run:Run;onVerify?:()=>void;verifying:boolean}) {
  const fixed = run.performance?.mode==='fixed_prefix' ? run.performance : undefined
  return <article className="eval-report" id={evaluationAnchor(run.runId)}>
    <header><strong>{run.testType === 'accuracy' ? `AISBench · ${datasets[run.dataset as keyof typeof datasets] ?? run.dataset}` : run.testType==='performance' ? fixed ? fixed.ramp?'并发摸高':'定长前缀对照' : run.engine==='evalscope'?run.dataset==='evalscope_suite'?'EvalScope · 性能测试':run.dataset==='evalscope_aime2024'?'EvalScope · AIME 2024 性能':'EvalScope · 重复提示词':'AISBench · 真实数据集性能' : types[run.testType]} · {model}</strong><span>{statuses[run.status] ?? run.status}</span></header>
    {run.status === 'running' && run.phase && <p role="status">{phases[run.phase]}</p>}
    {run.status==='stopping'&&<p role="status">{run.dataset==='evalscope_suite'?'当前批次结束后停止。':'已发送停止标记；不会继续安排新请求。当前在途请求仍可能完成。'}</p>}
    <dl className="detail-grid">
      {run.testType === 'accuracy' && run.metrics?.filter(m => (m.metric === 'accuracy' || m.metric === 'pass@1') && Number.isFinite(m.value) && (!m.unit || m.unit === '%')).map((m, i, items) => <div key={`accuracy-${i}`}><dt>{items.length > 1 ? `${m.dataset} · ` : ''}{m.metric === 'pass@1' ? 'pass@1' : '准确率'}</dt><dd><strong>{m.value.toFixed(2)}%</strong></dd></div>)}
      {run.testType === 'performance' && !fixed && run.dataset!=='evalscope_suite' && <>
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
    {run.testType !== 'stability' && run.dataset !== 'evalscope_suite' && <CaseResults value={run.caseCoverage}/>}
    {onVerify && <button type="button" className="secondary-button" disabled={verifying} onClick={onVerify}>{verifying?"正在复核…":"复核原产物并关联 ACC-AIME2024（不重跑）"}</button>}
    {run.error && <p className="eval-error">{run.error}</p>}
    {run.dataset!=='evalscope_suite'&&<ExecutionCommand key={run.runId} run={run}/>}
    {run.dataset==='evalscope_suite'?<SuiteReport run={run}/>:run.testType==='stability'?run.stabilityResult?<StabilityReport result={run.stabilityResult}/>:run.status==='running'||run.status==='stopping'?<StabilityProgress run={run}/>:<p>尚无已核验的时间窗口。</p>:fixed && fixed.inputTokens && fixed.outputTokens && fixed.multiPrefixes ? <PrefixReport load={{...fixed,inputTokens:fixed.inputTokens,outputTokens:fixed.outputTokens,multiPrefixes:fixed.multiPrefixes}} result={run.fixedPrefixResult} rampResult={run.rampResult}/> : run.testType === 'performance'
      ? <PerformanceMetrics metrics={run.metrics ?? []} status={run.status} evidence={run.performanceEvidence}/>
      : run.metrics?.length > 0 ? <dl className="test-metrics">{run.metrics.map((m,i) => <div key={i}><dt>{m.dataset ? `${m.dataset} · ` : ''}{m.metric}<small>{m.source}</small></dt><dd>{m.value} {m.unit}</dd></div>)}</dl> : <p>尚无实测指标。</p>}
    {run.artifactDir && <p>评测端产物目录：<code>{run.artifactDir}</code></p>}
    {run.logs?.length > 0 && <details><summary>执行日志（{run.logs.length} 条）</summary><pre>{run.logs.join('\n')}</pre></details>}
  </article>
}

export function TestingPanel({ sessionId, machines = [], machineSettings, onContext, refreshKey=0 }: {sessionId?: string; machines?: TargetMachine[]; machineSettings?:React.ReactNode; onContext?:(session:string|undefined,c:DraftContext)=>void; refreshKey?:string|number}) {
  const [kind, setKind] = useState<TestType|'home'|'overview'|'reports'|'tasks'>('home')
  const [chosenTest,setLastTest]=useState<TestType>()
  const [highLoad,setHighLoad]=useState(true)
  const executing=kind==='accuracy'||kind==='performance'||kind==='stability'
  const [batches,setBatches]=useState<BatchRecord[]>([])
  const [matrix,setMatrix]=useState(false)
  const [matrixSeed,setMatrixSeed]=useState<{version:string;model:string;loads:MixedLoad[]}>()
  const [reuseError,setReuseError]=useState('')
  const [initialBatch,setInitialBatch]=useState<{datasets:string[];version:string;model:string}>()
  const [runs, setRuns] = useState<Run[]>()
  const [configs, setConfigs] = useState<string[]>([])
  const [selectedModel,setConfig]=useState('')
  const unavailable=!!selectedModel&&!configs.includes(selectedModel)
  const config=unavailable?'':selectedModel||(configs.length===1?configs[0]:'')
  const [accuracyDataset, setAccuracyDataset] = useState('gsm8k')
  const [batchMode,setBatchMode]=useState(false), [batchBusy,setBatchBusy]=useState(false)
  const batch=kind==='accuracy'&&batchMode
  const [selectedCase,setSelectedCase]=useState<{id:string;version:string;kind:string;threshold?:number;cards?:number;prefix?:PrefixDraft}>()
  const [prefixMode,setPrefixMode]=useState(false)
  const [suiteAvailable,enableSuite]=useState(false)
  const [promptMode,setPromptMode]=useState<boolean>(),[promptConfigured,setPromptConfigured]=useState<boolean>()
  const [performanceDataset, setPerformanceDataset] = useState('gsm8k')
  const [performance, setPerformance] = useState<{datasets:string[];maxConcurrency:number;maxSamples:Record<string,number>;fixedPrefix?:boolean;fixedPrefixRamp?:boolean}>()
  const [parallelism, setParallelism] = useState('1'), [samples, setSamples] = useState('1')
  const isPerformance = kind === 'performance'
  const prompt=isPerformance&&(promptMode??suiteAvailable)
  const [useSavedService,setUseSavedService]=useState(false)
  const directSuite=prompt&&suiteAvailable&&!matrix&&!(useSavedService&&promptConfigured&&configs.length)
  const PromptForm=suiteAvailable?EvalScopeForm:PromptPerformance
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
  const [submitError, setSubmitError] = useState<{kind:typeof kind;message:string}>()
  const [saving, setSaving] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const pending = useRef(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const activeRun=runs?.find(run=>run.status==='running'||run.status==='stopping')
  const running = !!activeRun||batches.some(isBatchActive)
  const visible = runs?.filter(r => (r.testType ?? 'accuracy') === kind)
  const [services, setServices] = useState<{name:string; modelId?:string; modelVersion?:string; quantization?:string; endpoint?:string}[]>([])
  const [sshRows, setSshRows] = useState<{target:string; hostname?:string; username?:string; port?:number;bindingId?:string;maintenance?:boolean}[]>([])
  function modelLabel(key:string) {
    const id=services.find(row=>row.name===key)?.modelId
    return id&&id!==key?`${id}（${key}）`:key
  }
  function selectedModelLabel(key:string) {
    const service=services.find(row=>row.name===key)
    return [modelLabel(key),service?.modelVersion,service?.quantization].filter(Boolean).join(' · ')
  }
  function machineLabel(key:string, savedPort?:number) {
    const row = sshRows.find(m=>m.target===key) ?? machines.find(m=>m.target===key)
    return row?.hostname ? row.hostname + ':' + (savedPort ?? row.port ?? 22) : key
  }
  useEffect(()=>{
    if(executing && !selectedModel && configs.length===1)setConfig(configs[0])
  },[executing,selectedModel,configs])
  const statsModel=unavailable?'':selectedModel
  const requestModel=kind==='overview'||kind==='home'?statsModel||'__project__':config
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
  const [submission,setSubmission]=useState<{id:string;batch:boolean}>()
  const [reportBatch,setReportBatch]=useState('')
  const [batchData,setBatchData]=useState<{id:string;runs:Run[]}>()
  const parent=batches.find(b=>b.batchId===reportBatch&&(!b.sessionId||b.sessionId===sessionId))
  const progress=parent&&batchProgress(parent)
  const currentChildId=progress?.current?.runId
  const members=batchData?.id===reportBatch?batchData.runs:undefined
  const [openRun,setOpenRun]=useState(""), [verifying,setVerifying]=useState(""), [verifyMessage,setVerifyMessage]=useState("")
  const [soakId,setSoakId]=useState('')
  const listing=kind==='tasks'||kind==='reports'&&!openRun&&!reportBatch
  const soakIndex=useSoakRecords(listing?sessionId:undefined,refresh)
  const soakProps={soaks:soakIndex?.records??[],onOpenSoak:setSoakId}
  const [stopRun,setStopRun]=useState<Run>()
  const [stopBusy,setStopBusy]=useState(false),[stopNotice,setStopNotice]=useState('')
  const detail=(reportBatch?members:runs)?.find(row=>row.runId===openRun)
  useEffect(()=>{
    if(kind==='reports'&&openRun)document.getElementById('report-detail')?.scrollIntoView({block:'start'})
  },[kind,openRun])
  async function stopStability(){
    if(!stopRun||stopBusy||(stopRun.testType!=='stability'&&stopRun.dataset!=='evalscope_suite')||stopRun.status!=='running')return
    setStopBusy(true);setStopNotice('')
    try{
      const result=await request('./evaluations',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({sessionId,action:'stop',runId:stopRun.runId,confirmed:true})})
      if(result?.accepted!==true||result?.run?.runId!==stopRun.runId||result?.run?.status!=='stopping')throw Error('未收到匹配的停止确认。')
      setRuns(previous=>previous?.map(row=>row.runId===stopRun.runId?{...row,...result.run}:row))
      setStopNotice(result.note||'停止信号已送达。');setStopRun(undefined)
    }catch(e){setStopNotice(e instanceof Error?e.message:'无法确认停止状态，请刷新运行记录。')}
    finally{setStopBusy(false);setRefresh(i=>i+1)}
  }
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
  const reviewKey = JSON.stringify([planKey,refreshKey,services.find(row=>row.name===config),location,location === 'ssh' ? machineLabel(target) : '',target,selectedModelLabel(config),catalog?.version,isPerformance ? performancePlan : null])
  const planText=isPerformance ? `性能负载：${datasets[dataset as keyof typeof datasets] ?? dataset} · 并发 ${parallelism || '—'} · 样本 ${samples || '—'}${dataset === 'textvqa' ? ` · 每次请求携带 1 张图片（图文输入），样本上限 ${maxSamples || '—'}` : ''}。` : plan.length ? `本次计划验证 ${plan.length} 条：${plan.map(c=>c.id + (c.dataset==='aime2024' && c.threshold===null ? '（全量 30 题，仅记录准确率）' : c.threshold!=null?`（准确率 ≥ ${c.threshold}%）`:'')).join('、')}` : '独立评测：未匹配用例，不计入覆盖。'
  const canStart = (!selectedCase||selectedCase.version===catalog?.version) && (!explicit || plan.some(c=>c.id===explicit.caseId&&c.threshold===explicit.caseThreshold)) && !!catalog && planFor===planKey && (isPerformance ? validPerformance : kind === 'accuracy' && enabledDatasets.includes(dataset)) && !running && !!sessionId && configs.includes(config) && (location === 'local' ? localAvailable : targets.includes(target)) && !saving && !loadError

  useEffect(() => {
    if (!sessionId) return
    const controller = new AbortController()
    let timer: number,delay=4000
    async function load() {
      try {
        const data = await request(`./evaluations?${new URLSearchParams({sessionId: sessionId!,...(reportBatch&&{reportBatch}),dataset,modelConfig:requestModel,...(explicit?{caseId:explicit.caseId,caseThreshold:String(explicit.caseThreshold)}:{}),...(isPerformance ? {testType:'performance',...(validPerformance && config ? {concurrency:String(concurrency),numPrompts:String(numPrompts)} : {})} : {})})}`, {signal: controller.signal})
        if (!Array.isArray(data.runs) || !Array.isArray(data.modelConfigs) || !data.modelConfigs.every((c: unknown) => typeof c === 'string')) throw new Error('评测服务返回了不兼容的数据。')
        if (!controller.signal.aborted) {
          setPerformancePlan(isPerformance ? readPerformancePlan(data.performancePlan) : undefined)
          setPromptConfigured(data.engines?.evalscope?.configured)
          enableSuite(data.engines?.evalscope?.suiteDataset==='evalscope_suite')
          setCatalog(data.catalog);setPendingCatalog(data.pendingCatalog);setCoverage(data.coverage);setPlan(isPerformance ? [] : data.plan??[]);setPlanFor(!isPerformance || (validPerformance && config) ? planKey : '');
          delay=Array.isArray(data.batches)&&data.batches.some(isBatchActive)?1500:4000
          setBatchData(reportBatch&&Array.isArray(data.batchRuns)?{id:reportBatch,runs:data.batchRuns}:undefined)
          setRuns(data.runs);setBatches(Array.isArray(data.batches)?data.batches:[]);setConfigs(data.modelConfigs); setLoadError('')
          const enabled = Array.isArray(data.datasets) ? data.datasets.filter((id: unknown) => typeof id === 'string' && Object.hasOwn(accuracyDatasets, id)) : Object.keys(accuracyDatasets).filter(id => id !== 'aime2026' && id !== 'livecodebench')
          setEnabledDatasets(enabled)
          setAccuracyDataset(previous => enabled.includes(previous) ? previous : enabled[0] ?? 'gsm8k')
          const perf = data.performance
          if (Array.isArray(perf?.datasets) && Number.isSafeInteger(perf.maxConcurrency) && perf.maxConcurrency > 0 && perf.maxSamples) {
            const ids = perf.datasets.filter((id:unknown) => typeof id === 'string' && Object.hasOwn(performanceDatasets,id) && Number.isSafeInteger(perf.maxSamples[id]) && perf.maxSamples[id] > 0)
            setPerformance({...perf,datasets:ids,maxConcurrency:Math.min(64,perf.maxConcurrency)})
            setPerformanceDataset(previous => ids.includes(previous) ? previous : ids[0] ?? 'gsm8k')
          } else setPerformance(undefined)
          const rows = Array.isArray(data.sshTargets) ? data.sshTargets.filter((x:unknown)=>!!x&&typeof (x as any).target==='string') : []
          const allowed: string[] = rows.map((x:any)=>x.target)
          setSshRows(rows)
          setServices(Array.isArray(data.modelServices) ? data.modelServices : [])
          setTargets(allowed)
          setTarget(previous => allowed.includes(previous) ? previous : allowed.length === 1 ? allowed[0] : '')
          setLocalAvailable(data.localAvailable !== false)
          if (data.localAvailable === false) setLocation('ssh')

        }
      } catch (error) {
        if (!controller.signal.aborted) setLoadError(error instanceof Error ? error.message : '无法读取评测记录')
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(load, delay)
      }
    }
    void load()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [sessionId, reportBatch, refresh, refreshKey, dataset, config, isPerformance, planKey, validPerformance])

  const caseMemory=useRef<import('./CaseList').CaseMemory>(new Map())
  const [returnTo,setReturnTo]=useState<{id:string;version:string}>()
  function prefill(row:CaseRow,threshold?:number){
    setPromptMode(false)
    if(!catalog)return

    const rule=row.performanceRule
    let prefix:PrefixDraft|undefined
    const message=(message:string)=>setSubmitError({kind:'overview',message})
    if(row.kind==='accuracy'){
      const ds=threshold!=null?'gsm8k':row.dataset
      if(!ds||!enabledDatasets.includes(ds))return message('此精度数据集当前不可用。')
      setAccuracyDataset(ds);changeKind('accuracy')
    }else if(rule){
      const selected=rule.modelConfig??(statsModel||config)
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
      changeKind('performance');setConfig(selected)
    }else return message('请先关联执行规则。')
    setReturnTo({id:row.id,version:catalog.version})
    setSelectedCase({id:row.id,kind:rule?'performance':'accuracy',version:catalog.version,threshold,prefix,cards:rule?.performanceMode?rule.cardCount:undefined})
  }
  function changeKind(next: typeof kind) {
    setVerifyMessage('')
    setOpenRun('')
    setReportBatch('')
    setBatchData(undefined)
    setSubmission(undefined)
    if(next==='accuracy'||next==='performance'||next==='stability')setLastTest(next)

    if (kind !== next) { setMatrix(false);setMatrixSeed(undefined);setReuseError('');setBatchMode(false);setInitialBatch(undefined);if(next!=='overview')setReturnTo(undefined);setSelectedCase(undefined); dialog.current?.close(); setReviewed(''); setSubmitError(undefined); setKind(next) }
  }

  function openBatch(id:string){
    changeKind('reports')
    setReportBatch(id)
  }
  function openReport(id:string){
    const batch=batches.find(b=>b.items.some(item=>item.runId===id))
    if(batch){
      openBatch(batch.batchId);setOpenRun(id);return true
    }
    const run=runs?.find(run=>run.runId===id)
    if(!run)return false
    changeKind('reports');setOpenRun(id);return true
  }
  function submitted(id:string,batch=false){
    changeKind('tasks')
    setSubmission({id,batch})
    setRefresh(i=>i+1)
  }
  function prefillBatch(datasets:string[]){
    if(!catalog||!statsModel||!datasets.length)return
    changeKind('accuracy');setConfig(statsModel);setAccuracyDataset(datasets[0]);setBatchMode(true)
    setInitialBatch({datasets,version:catalog.version,model:statsModel})
  }
  function prefillMatrix(loads:MixedLoad[],model=statsModel){
    if(!catalog||!configs.includes(model)||!loads.length)return
    changeKind('performance');setConfig(model);setMatrixSeed({version:catalog.version,model,loads});setMatrix(true)
  }
  function reuseMixed(record:BatchRecord,mode:ReuseMode){
    const loads=reusableLoads(record,mode)
    const validTarget=record.location==='local'?localAvailable:sshRows.some(r=>r.target===record.target&&r.port===record.port)
    if(!validTarget||!loads.length||!configs.includes(record.modelConfig)||record.catalogVersion!==catalog?.version){
      setReuseError('原评测机、模型、负载或清单已变更，请重新配置。');return
    }
    setLocation(record.location);setTarget(record.target??'');prefillMatrix(loads,record.modelConfig)
  }
  function review(event: FormEvent) {
    event.preventDefault()
    if (!batch && canStart && catalog) {setReviewed(reviewKey);dialog.current?.showModal()}
  }
  async function start() {
    if (batch || !canStart || pending.current || reviewed !== reviewKey || !catalog) return
    pending.current = true; setSaving(true); setSubmitError(undefined); dialog.current?.close()
    try {
      const data = await request('./evaluations', {method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify({sessionId, location, ...(location === 'ssh' ? {target} : {}), modelConfig:config, dataset, ...explicit, ...(isPerformance ? {testType:'performance',concurrency,numPrompts} : {}), catalogVersion:catalog.version, confirmed:true})})
      if (typeof data.run?.runId !== 'string'||!data.run.runId) throw new Error('未收到有效运行 ID；请先刷新记录再决定是否重试。')
      submitted(data.run.runId)
      setRuns(previous => [data.run, ...(previous ?? []).filter(run => run.runId !== data.run.runId)])
    } catch (error) { setSubmitError({kind,message:error instanceof Error ? error.message : '未能确认是否创建任务，请检查运行记录。'}) }
    finally { pending.current = false; setSaving(false); setRefresh(i => i + 1) }
  }
  const probeKey=JSON.stringify([prefixKey,refreshKey,location==='ssh'?sshRows.find(row=>row.target===target):null,services.find(row=>row.name===config)])
  const [probe,setProbe]=useState<{key:string;result?:EnvironmentSnapshot}>()
  const snapshot=probe?.key===probeKey?probe.result:undefined
  useEffect(()=>{setProbe(undefined);setFolded('')},[probeKey])
  const issue=unavailable?'原模型配置已失效，请重新选择。':!config?(configs.length?'请选择待测模型服务。':'此模式需要已配置的模型。测试服务性能可直接填写地址。'):!draftMachine?'请在页首登记评测机并选择目标。':''
  const warnings=snapshot?inspectionWarnings(snapshot):0
  const [folded,setFolded]=useState('')
  const expanded=!!issue||!!loadError||folded!==probeKey
  const environment=sessionId&&<section className="test-environment">
      <button className="environment-summary" type="button" aria-expanded={expanded} aria-controls="environment-fields" disabled={!!issue||!!loadError} onClick={()=>setFolded(expanded?probeKey:'')}>
        <strong>{selectedModelLabel(config)||'待选模型'} · {draftMachine||'待选评测机'}</strong>
        <span>{!snapshot?'环境未检查':warnings?warnings+' 个工具待核对':'已检查 '+new Date(snapshot.checkedAt).toLocaleTimeString()}</span>
        {!issue&&!loadError&&<b>{expanded?'收起':'修改 / 重新检查'}</b>}
      </button>
      {issue&&<p className="execution-hint" role="status">{issue}</p>}
      <div id="environment-fields" hidden={!expanded}>
      <div className="eval-form execution-target">
        <h3>评测环境</h3>
        <div className="preparation-fields">
          <label>评测端<select disabled={batchBusy} value={location} onChange={e => setLocation(e.target.value as typeof location)}><option value="local" disabled={!localAvailable}>DSH Host 本地</option><option value="ssh">远程评测机（SSH）</option></select></label>
          {location === 'ssh' && <label>评测机<select disabled={batchBusy} required value={target} onChange={e => setTarget(e.target.value)}><option value="">{targets.length?'请选择':'请在页首「评测机」登记'}</option>{targets.map(t => <option key={t} value={t}>{machineLabel(t)}</option>)}</select></label>}
          <label>待测模型服务{configs.length === 1 && config ? <output>{selectedModelLabel(config)}</output> : <select disabled={batchBusy} required value={config} onChange={e => setConfig(e.target.value)}>{!config&&<option value="">{configs.length?'请选择模型':'无可用配置'}</option>}{configs.map(c => <option key={c} value={c}>{modelLabel(c)}</option>)}</select>}</label>
        </div>
      </div>
      <EnvironmentCheck key={probeKey} result={snapshot} onResult={result=>{
        setProbe({key:probeKey,result})
        setFolded(result?.engines.length&&!inspectionWarnings(result)?probeKey:'')
      }} sessionId={sessionId} location={location} target={location==='ssh'?target:undefined} modelConfig={config||undefined} disabled={!!loadError||batchBusy||(location==='ssh'?!targets.includes(target):!localAvailable)}/>
      </div>
    </section>
  const current=coverage?.modelConfig===requestModel&&(!coverage.catalogVersion||coverage.catalogVersion===catalog?.version)?coverage:undefined
  const lastTest=chosenTest??(suiteAvailable&&!configs.length?'performance':'accuracy')
  const sections=[['home','测试总览',LayoutDashboard],['overview','用例管理',ListChecks],[lastTest,'测试执行',Play],['tasks','任务中心',ListTodo],['reports','测试报告',FileChartColumnIncreasing]] as const
  const batchProps={onOpenBatch:openBatch,onReuseMixed:reuseMixed,sessionId,onOpenRun:openReport,batches,request,labels:accuracyDatasets,catalogVersion:catalog?.version,
    refresh:()=>setRefresh(i=>i+1),machineLabel,modelLabel,blocked:!!loadError||!!activeRun}
  function renderRun(run:Run){return <Report key={run.runId} run={run} model={modelLabel(run.modelConfig)} machine={machineLabel(run.target??'',run.port)} verifying={!!verifying} onVerify={(run.testType??'accuracy')==='accuracy' && run.dataset==="aime2024" && run.status==="incomplete" && run.finishedAt && run.phase==="collecting" && catalog?.source==="builtin" && run.caseCoverage?.catalogVersion===catalog.version ? ()=>void verify(run) : undefined}/>}
  function runList(items:Run[]){
    return <div className="poc-run-list">{items.map(row=><button type="button" key={row.runId} disabled={batchBusy} onClick={()=>openReport(row.runId)}>
      <strong>{types[row.testType??'accuracy']} · {datasets[row.dataset as keyof typeof datasets]??row.dataset}</strong>
      <span>{modelLabel(row.modelConfig)} · {new Date(row.createdAt).toLocaleString()}</span>
      <span>{row.status==='running'&&row.phase?phases[row.phase]:statuses[row.status]}</span>
    </button>)}</div>
  }
  return <main className="deployment-panel" aria-label="POC 测试"><div className="panel-scroll"><div className="panel-container eval-panel" data-view={executing?'execution':kind}>
    <header className="testing-heading"><h1>POC 测试</h1>{machineSettings}</header>
    {unavailable&&!executing&&<p role="alert" className="eval-error">原模型配置已失效，请在测试总览重新选择模型。</p>}
    {stopNotice&&<p role="status">{stopNotice}</p>}
    <nav className="poc-sections" aria-label="测试工作台视图">{sections.map(([key,label,Icon])=><button type="button" key={label} disabled={batchBusy} aria-pressed={kind===key} onClick={()=>changeKind(key)}><Icon size={16} aria-hidden="true"/><span>{label}</span></button>)}</nav>
    {executing&&<nav className="log-mode-switch" aria-label="测试类型">{(Object.keys(types) as TestType[]).map(k=><button type="button" disabled={batchBusy} key={k} aria-pressed={kind===k} className={kind===k?'primary-button':'secondary-button'} onClick={()=>changeKind(k)}>{types[k]}</button>)}</nav>}
    {(kind==='home'||kind==='tasks')&&(!sessionId?<p className="slot-empty">请在 DSH 会话内打开测试工作台。</p>:loadError?<p role="alert" className="eval-error">无法刷新，以下可能为上次记录：{loadError}</p>:!runs?<p role="status">正在读取评测记录…</p>:null)}
    {reuseError&&<p role="alert" className="eval-error">{reuseError}</p>}
    {kind==='stability'&&<nav className="log-mode-switch" aria-label="长稳模式">
      <button className={highLoad?'primary-button':'secondary-button'} onClick={()=>setHighLoad(true)}>高并发打流</button>
      <button className={!highLoad?'primary-button':'secondary-button'} onClick={()=>setHighLoad(false)}>低频巡检</button>
    </nav>}
    {listing&&sessionId&&soakIndex?.error&&<p role="alert" className="eval-error">高并发打流记录刷新失败，列表可能不完整。{soakIndex.error} <button type="button" className="text-button" onClick={()=>setRefresh(i=>i+1)}>重试</button></p>}
    {listing&&sessionId&&soakId&&<SoakDialog key={sessionId+soakId} sessionId={sessionId} recordId={soakId} machines={sshRows} runs={[]} mode={kind} close={()=>{setSoakId("");setRefresh(i=>i+1)}}/>}
    {sessionId&&kind==="stability"&&highLoad&&<Soak key={sessionId+kind} sessionId={sessionId} machines={sshRows} runs={runs??[]} mode={kind}/>}
    {executing&&!(kind==='stability'&&highLoad)&&<BatchCenter {...batchProps} history={false}/>}
    {kind==='stability'&&highLoad?(!sessionId&&<p>请在 DSH 会话内打开长稳测试。</p>):kind==='home'?sessionId&&<>
      <section className="surface overview-hero"><header className="overview-title"><div><span className="overview-kicker">POC · QUALITY OVERVIEW</span><h2>测试总览</h2><p>查看测试覆盖、验收结果与当前待办</p></div><select aria-label="统计范围" value={statsModel} onChange={e=>setConfig(e.target.value)}><option value="">项目范围（不汇总模型）</option>{configs.map(c=><option key={c} value={c}>{modelLabel(c)}</option>)}</select></header>
        <div className="overview-catalog"><span className="overview-catalog-mark"><ClipboardCheck size={17}/></span><span><strong>{catalog?.name??'正在读取测试清单'}</strong><small>{catalog?`当前基线 · ${shortVersion(catalog.version)}`:'测试覆盖与结果统计'}</small></span><button className="secondary-button" onClick={()=>changeKind('overview')}>查看用例 <span aria-hidden="true">→</span></button></div>
        {current&&<><Rates data={current}/><p className="overview-footnote">尚未覆盖 {(current.applicable??current.total)-current.covered} 项 <i/> 未通过 {current.failed??'—'} 项 <i/> 仅测量 {current.measured??'—'} 项</p></>}
      </section>
      <section className="surface overview-card"><header className="card-header"><div className="card-title"><Play size={16}/><h2>本会话任务</h2></div><button className="text-button" onClick={()=>changeKind('tasks')}>查看任务中心 →</button></header>
        {activeRun?runList([activeRun]):running?'批次进行中':runs?'当前没有运行中的任务。':null}
      </section>
      {(()=>{const failed=runs?.filter(r=>r.status==='failed'||r.status==='incomplete').length??0;const items=[pendingCatalog&&'有待确认的清单版本，请在用例管理中核对。',runs&&!localAvailable&&!targets.length&&'本地评测不可用，请先登记远程评测机。',failed>0&&`最近记录中有 ${failed} 次运行失败或证据不完整。`].filter(Boolean) as string[];return items.length>0&&<section className="surface overview-card overview-pending"><header className="card-header"><div className="card-title"><span className="overview-alert-dot"/><h2>待处理事项</h2><small>{items.length}</small></div></header><ul>{items.map(item=><li key={item}>{item}</li>)}</ul></section>})()}
    </>:kind==='tasks'?sessionId&&<TaskCenter {...soakProps} openBatch={openBatch} submission={submission} key={sessionId} runs={runs} batches={batches.filter(b=>!b.sessionId||b.sessionId===sessionId)}
      modelLabel={modelLabel} machineLabel={machineLabel} refresh={batchProps.refresh} create={()=>changeKind(lastTest)} open={openReport}
      stop={loadError||batchBusy||stopBusy?undefined:setStopRun} batchView={id=><BatchCenter key={id} {...batchProps} history embedded={id}/>}
      projectView={<ProjectTasks sessionId={sessionId} configs={configs} request={request} open={openReport}/>}/>:kind==='reports'?<>
      {!sessionId?<p className='slot-empty'>请在 DSH 会话内打开测试报告。</p>:loadError?<p role='alert' className='eval-error'>{runs?'刷新失败，以下为上次记录：':'读取报告失败：'}{loadError} <button type='button' className='text-button' onClick={()=>setRefresh(i=>i+1)}>重试</button></p>:!runs?<p role='status'>正在读取测试报告…</p>:null}
      {openRun&&<section id="report-detail" className="surface">
        <header className="card-header"><h2>运行详情 · {taskCode(openRun)}</h2><button className="secondary-button" onClick={()=>changeKind('tasks')}>返回任务中心</button><button className="text-button" onClick={()=>setOpenRun('')}>{reportBatch?'返回汇总报告':'全部报告'}</button></header>
        {verifyMessage&&<p role="status">{verifyMessage}</p>}
        {parent&&progress?.position&&<p role="status" className="prefix-insight">
          批次已完成 {progress.done}/{parent.items.length} · {progress.position}
          {currentChildId&&currentChildId!==openRun&&<button type="button" className="text-button" onClick={()=>setOpenRun(currentChildId)}>查看当前运行</button>}
        </p>}
        {detail?renderRun(detail):<p role="status">{reportBatch&&!members?'正在读取子任务…':'未找到该任务，请刷新或按运行 ID 查询。'}</p>}
      </section>}
      {!openRun&&reportBatch&&sessionId&&<>
        <div className="rc-bar"><button className="secondary-button" onClick={()=>changeKind('tasks')}>返回任务中心</button><button className="text-button" onClick={()=>changeKind('reports')}>全部报告</button></div>
        {parent&&members?<BatchReport key={parent.batchId} batch={parent} runs={members} sessionId={sessionId} onOpenRun={setOpenRun}/>:<p role="status">正在读取主任务和子任务记录…</p>}
      </>}
      {!reportBatch&&!openRun&&sessionId&&(runs||soakProps.soaks.length>0)&&<ReportCenter {...soakProps} key={sessionId} runs={runs??[]} batches={batches} onOpenBatch={openBatch} sessionId={sessionId} appendDraft={appendDraft} onOpenRun={openReport}/>}
    </>:kind==='overview' ? <>{sessionId ? <>{submitError?.kind==='overview'&&<p role="alert" className="eval-error">{submitError.message}</p>}<CaseCatalogPanel inspection={statsModel===config&&draftMachine&&!loadError&&snapshot?{snapshot,machine:draftMachine}:undefined} memory={caseMemory.current} returnId={returnTo?.version===catalog?.version?returnTo?.id:undefined} onPrefill={prefill} draftContext={draftContext} sessionId={sessionId} catalog={catalog} pendingCatalog={pendingCatalog} coverage={coverage} modelLabel={modelLabel} config={statsModel} configs={configs} setConfig={setConfig} onChange={()=>setRefresh(i=>i+1)} onOpenRun={openReport} onBatch={prefillBatch} onMatrix={prefillMatrix}/></> : <p className="slot-empty">请在 DSH 会话内打开用例管理。查看清单无需 SSH 机器。</p>}{loadError && <p className="eval-error" role="alert">无法刷新用例：{loadError} <button onClick={()=>setRefresh(i=>i+1)}>重试</button></p>}</> : <>    <section className="surface"><header className="card-header"><div className="card-title"><Target size={18}/><h2>{types[kind]}</h2></div></header>
    {selectedCase&&selectedCase.kind===kind&&<div className="case-focus">来自用例 {selectedCase.id} · {selectedCase.version===catalog?.version?'已预填。修改负载后以最新预览的关联编号为准。':'基线已改变，请返回用例管理重新选择。'}{selectedCase.cards&&`要求 ${selectedCase.cards} 张物理卡，请核实后勾选。`}<button onClick={()=>changeKind('overview')}>返回原用例</button></div>}
    {!sessionId ? <p className="slot-empty">请在 DSH 会话内打开测试工作台。独立预览不会执行评测。</p> : <>
      {prompt&&suiteAvailable&&!matrix&&promptConfigured&&configs.length>0&&<label>服务来源
        <select value={directSuite?'direct':'saved'} onChange={e=>setUseSavedService(e.target.value==='saved')}>
          <option value="direct">填写服务地址</option><option value="saved">使用已配置的服务</option>
        </select>
      </label>}
      {directSuite?<div className="eval-form execution-target">
        <label>评测机<select disabled={batchBusy} value={target} onChange={e=>setTarget(e.target.value)}>
          <option value="">{targets.length?'请选择评测机':'请在页首「评测机」登记'}</option>
          {targets.map(t=><option key={t} value={t}>{machineLabel(t)}</option>)}
        </select></label>
      </div>:environment}
      {running&&<p role="status" className="prefix-insight">本会话正在执行{activeRun?types[activeRun.testType??'accuracy']:'测试批次'}，完成后可提交下一项。<button type="button" className="text-button" onClick={()=>changeKind('tasks')}>查看任务进度</button></p>}

        {activeRun?.dataset==='evalscope_suite'&&activeRun.status==='running'&&<button type="button" className="secondary-button" onClick={()=>setStopRun(activeRun)}>当前批次后停止</button>}
      <h3 className="execution-load">测试参数</h3>
      <p className="execution-hint">预览不发推理请求，确认后才执行。</p>
    {kind==='stability'?catalog&&<>
        <StabilityForm onSubmitted={id=>submitted(id,false)} key={probeKey} scope={{sessionId,modelConfig:config,location,...(location==='ssh'?{target}:{}),catalogVersion:catalog.version}}
          request={request} summary={`${selectedModelLabel(config)} · ${draftMachine??'请选择评测机'}`} lock={setBatchBusy} refresh={()=>setRefresh(i=>i+1)}
          ready={!!runs&&!running&&!loadError&&configs.includes(config)&&(location==='local'?localAvailable:targets.includes(target))}/>
        {activeRun?.testType==='stability'&&activeRun.status==='stopping'&&<p role="status">停止信号已送达；Worker 将在当前请求结束后核验并停止。</p>}
        {activeRun?.testType==='stability'&&activeRun.status==='running'&&<button type="button" className="secondary-button" disabled={batchBusy||!!loadError||!activeRun.runId} onClick={()=>setStopRun(activeRun)}>停止长稳（不终止在途请求）</button>}
      </>:<>
      {isPerformance&&!selectedCase&&catalog&&<button className="secondary-button" type="button" disabled={batchBusy||saving} aria-pressed={matrix} onClick={()=>{setMatrix(!matrix);setMatrixSeed(undefined)}}>{matrix?'返回单项性能测试':'批量性能与混合队列'}</button>}
      {matrix&&matrixSeed&&(matrixSeed.version!==catalog?.version||matrixSeed.model!==config)?<p role="alert" className="eval-error">清单或模型已改变，不能使用原队列。请返回任务中心或用例管理重新选择。</p>:matrix&&catalog?<LoadMatrix onSubmitted={id=>submitted(id,true)} key={JSON.stringify([probeKey,catalog.version])}
        scope={{sessionId,modelConfig:config,location,...(location==='ssh'?{target}:{}),catalogVersion:catalog.version}}
        enabled={enabledDatasets} request={request} summary={`${selectedModelLabel(config)} · ${draftMachine??'请选择评测机'}`}
        initialLoads={matrixSeed?.version===catalog.version&&matrixSeed.model===config?matrixSeed.loads:undefined}
        ready={!!runs&&!running&&!loadError&&configs.includes(config)&&(location==='local'?localAvailable:targets.includes(target))}
        refresh={()=>setRefresh(i=>i+1)} lock={setBatchBusy}/>:<>
      {isPerformance && (performance?.fixedPrefix||promptConfigured!==undefined) && <PerformanceModePicker suite={suiteAvailable} fixed={fixedMode} allowFixed={!!performance?.fixedPrefix} ramp={!!fixedPrefix?.ramp} allowRamp={performance?.fixedPrefixRamp===true}
        prompt={prompt} onPrompt={promptConfigured===undefined?undefined:()=>{setPrefixMode(false);setPromptMode(true);setSelectedCase(undefined)}}
        onChange={(fixed,ramp)=>{setPromptMode(false);if(fixed)capturePrefix(selectPrefixMode(fixedPrefix,ramp));setPrefixMode(fixed)}}/>}
      <form className="eval-form" onSubmit={fixedMode||prompt||batch ? e=>e.preventDefault() : review}>
      {!prompt&&!fixedMode&&<ExecutionDetails title="AISBench 执行说明"><p>{isPerformance ? 'AISBench · 题目保留自然长度，不指定共享前缀。' : 'AISBench · 使用已配置的模型服务和数据集发起真实请求，不部署或重启服务。'}</p></ExecutionDetails>}
      <div className="preparation-fields">
        {!prompt&&<>{kind==='accuracy'&&!selectedCase&&<button type="button" disabled={batchBusy||saving} className="secondary-button" aria-pressed={batch} onClick={()=>setBatchMode(!batch)}>{batch?'切回单项测试':'批量测试 · 多选数据集'}</button>}
        {!fixedMode && !batch && <label>数据集<select value={dataset} onChange={e => setDataset(e.target.value)}>{isPerformance && !performance?.datasets.length && <option value="">暂无性能数据集</option>}{Object.entries(isPerformance ? performanceDatasets : accuracyDatasets).filter(([id])=>!isPerformance || performance?.datasets.includes(id)).map(([id,name]) => <option key={id} value={id} disabled={!isPerformance && !enabledDatasets.includes(id)}>{name}{id === 'livecodebench' && !enabledDatasets.includes(id) ? '（未配置离线评分）' : ''}</option>)}</select></label>}
        {isPerformance && !fixedMode && <>
          <label>并发数<input type="number" required min={1} max={performance?.maxConcurrency} step={1} value={parallelism} onChange={e=>setParallelism(e.target.value)}/></label>
          <label>请求样本数<input type="number" required min={Math.max(1,concurrency)} max={maxSamples} step={1} value={samples} onChange={e=>setSamples(e.target.value)}/></label>
        </>}</>}
      </div>
      {!prompt&&<>{isPerformance && !fixedMode && !validPerformance && <p role="status">{performance?.datasets.length ? `并发数须为 1–${performance.maxConcurrency} 的整数；样本数须为 1–${maxSamples} 的整数且不少于并发数。` : '暂无可用性能配置；不能发起性能评测。'}</p>}
      {isPerformance && !fixedMode && dataset === 'textvqa' && <ExecutionDetails title="TextVQA 图文数据准备"><p>TextVQA 走图文请求，需要评测机已准备好 <code>ais_bench/datasets/textvqa/textvqa_json/textvqa_val.jsonl</code> 与同数据根下的 <code>train_images/</code> 原始 JPEG；缺数据时提交会在预检阶段失败，不会向模型发请求。</p></ExecutionDetails>}

      {batch&&catalog&&<AccuracyBatch onSubmitted={id=>submitted(id,true)} key={probeKey}
        environment={snapshot} catalog={catalog} coverage={current} runs={runs??[]} port={sshRows.find(row=>row.target===target)?.port}
        scope={{sessionId,modelConfig:config,location,...(location==='ssh'?{target}:{}),catalogVersion:catalog.version}}
        summary={`${selectedModelLabel(config)} · ${draftMachine}`} labels={accuracyDatasets} enabled={enabledDatasets} initial={accuracyDataset} initialDatasets={initialBatch?.version===catalog.version&&initialBatch.model===config?initialBatch.datasets:undefined}
        ready={canStart} request={request} lock={setBatchBusy} refresh={()=>setRefresh(i=>i+1)}/>}
      {!batch && !fixedMode && <>{planFor!==planKey?<p role="status">{isPerformance?"正在读取性能计划…":"正在匹配用例…"}</p>:!isPerformance&&(plan.length?<ExecutionDetails title={"计划验证 "+plan.length+" 条用例"}><p>{planText}</p></ExecutionDetails>:<p>{planText}</p>)}
      {isPerformance && validPerformance && !loadError && planFor===planKey && <ExecutionDetails title={performancePlan?"性能用例匹配 · "+performancePlan.matched.length+" 条":"性能用例匹配"}><PerformanceMapping plan={performancePlan}/></ExecutionDetails>}
      <button type="submit" className="primary-button" disabled={!canStart}>{saving ? '正在提交…' : running ? '本会话已有任务在执行' : '预览测试计划'}</button>
      {submitError?.kind === kind && <p role="alert" className="eval-error">提交未确认：{submitError.message}</p>}
      </>}
      </>}
    </form>
    {prompt&&<PromptForm evaluator={sshRows.find(row=>row.target===target)} direct={directSuite} onSubmitted={id=>submitted(id,false)} key={directSuite?JSON.stringify([sessionId,target,sshRows.find(row=>row.target===target)?.bindingId]):probeKey} sessionId={sessionId} config={config} location={directSuite?'ssh':location} target={target} machine={directSuite&&target?machineLabel(target):draftMachine??'请选择评测机'} catalogVersion={catalog?.version} configured={!!promptConfigured} ready={!!runs&&!loadError&&!running&&(directSuite?targets.includes(target):configs.includes(config)&&(location==='local'?localAvailable:targets.includes(target)))} refresh={()=>setRefresh(i=>i+1)}/>}
    {fixedMode && <FixedPrefixForm onSubmitted={id=>submitted(id,false)} allowRamp={performance?.fixedPrefixRamp===true} key={probeKey+String(!!fixedPrefix?.ramp)} catalogVersion={catalog?.version} requestedCards={selectedCase?.cards} initialLoad={fixedPrefix} onLoadChange={capturePrefix} sessionId={sessionId} config={config} location={location} target={target} ready={(!selectedCase||selectedCase.version===catalog?.version) && !!runs && !loadError && !running && configs.includes(config) && (location==='local'?localAvailable:targets.includes(target))} refresh={()=>setRefresh(i=>i+1)}/>}</>}</>}</>}</section>
    {sessionId && <section className="surface">
      {loadError && <p role="status" className="slot-empty eval-error">无法刷新：{loadError}{runs && '（保留上次读取的记录）'}</p>}
      {kind==="accuracy" && verifyMessage && <p role="status">{verifyMessage}</p>}
      <ExecutionDetails key={kind} title={types[kind]+" · 本会话记录（"+(visible?.length??0)+"）"} reveal={!!loadError}>
      <button className="secondary-button" onClick={() => setRefresh(i => i+1)}>刷新</button>
      {!visible?.length&&!loadError&&<p>{runs?"本会话尚无评测记录。":"正在读取评测记录…"}</p>}
      {visible&&runList(visible.slice(0,3))}
      <button className="text-button" onClick={()=>changeKind('tasks')}>查看全部任务</button>
      </ExecutionDetails>
    </section>}
    <dialog ref={dialog} onClose={()=>{if(!dialog.current?.open)setReviewed('')}} className="surface approval-dialog" aria-labelledby="eval-confirm"><h2 id="eval-confirm">测试计划 · 确认发起真实评测？</h2><p>将在 {location === 'local' ? 'DSH Host 本地' : machineLabel(target)} 使用 {selectedModelLabel(config)} 运行 {datasets[dataset as keyof typeof datasets]} {isPerformance ? '性能评测' : '精度评测'}，消耗推理服务资源。</p><p>{catalog && shortVersion(catalog.version)} · {planText}</p>{isPerformance && planFor===planKey && !loadError && <PerformanceMapping plan={performancePlan}/>} {reviewed && reviewKey!==reviewed && <p role="alert">计划已更新，请取消并重新核对。</p>}<footer><button className="secondary-button" autoFocus onClick={() => dialog.current?.close()}>取消</button><button className="primary-button" disabled={!canStart || reviewed!==reviewKey} onClick={start}>确认执行</button></footer></dialog>
    </>}
    {stopRun&&<dialog ref={node=>{if(node&&!node.open)node.showModal()}} onCancel={event=>{if(stopBusy)event.preventDefault();else setStopRun(undefined)}} className="surface approval-dialog" aria-label="确认停止测试">
      {stopRun.dataset==='evalscope_suite'?<><h2>停止后续批次？</h2><p>运行 {stopRun.runId} 的当前预热或正式批次仍会执行完毕，之后不再升压或复测。</p></>:<>
      <h2>停止继续发起长稳请求？</h2>
      <p>运行 {stopRun.runId} · {modelLabel(stopRun.modelConfig)} · 仅设置当前运行的停止标记。</p>
      <p>停止标记不会取消服务端已收到的请求；Worker 会等待在途请求返回后核验已经完成的样本。SSH 通道无法确认时不会报告已停止，请查询运行状态。</p></>}
      <footer><button type="button" className="secondary-button" disabled={stopBusy} onClick={()=>setStopRun(undefined)}>继续运行</button>
        <button type="button" className="primary-button" disabled={stopBusy||!!loadError||!runs?.some(r=>r.runId===stopRun.runId&&r.status==='running')} onClick={()=>void stopStability()}>{stopBusy?'发送停止信号…':stopRun.dataset==='evalscope_suite'?'确认停止':'确认停止长稳'}</button></footer>
    </dialog>}
  </div></div></main>
}
