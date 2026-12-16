import {analysisDraft} from './log-analysis'
import {appendDraft} from './draft-bridge'
import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ChevronRight, Clipboard, FlaskConical, Sparkles, Workflow } from 'lucide-react'
import { DeploymentPanel } from './DeploymentPanel'
import { contextDraft, type DraftKind, type DraftContext } from './dialogue-templates'
import { TestingPanel } from './TestingPanel'
import { OfficialPlan } from './OfficialPlan'
import { officialVersions } from '../../dsh/shared/ascend-versions.js'
import { version as pluginVersion } from '../../package.json'
import type { AgentRequest, Destination, Script, Snapshot } from './model'
import { formatLogEvidence, pendingModelSnapshot } from './model'
import { copyText } from './ui'
import type { SessionOperationsData } from './SessionOperations'
import { ascendFramework } from '../../dsh/shared/official-summary.js'
import { realDeploymentElapsed, realDeploymentPlan, realDeploymentStatus, realTerminalStatus, type DeploymentPlanPreview, type OfficialSelection, type RealDeploymentTask } from './real-deployment-summary'
import { loadWorkbench, saveWorkbench, type Workbench } from './workbench-preference'
import './styles.css'

const locationParams = new URLSearchParams(window.location.search)
const initialSection = locationParams.get('official')
const initialOfficialModel = locationParams.get('model')
const initialVersion = locationParams.get('version') ?? officialVersions[0]

interface WorkbenchSnapshot extends SessionOperationsData {
  type: 'model-deployment:session'
  schemaVersion?: 1
  sessionId?: string
  revision?: number
  sessionConnected: boolean
  realTask?: RealDeploymentTask
  planPreview?: { seq: number; plan: DeploymentPlanPreview }
  official?: OfficialSelection
  model?: string
}

function App({ embedded }: { embedded: boolean }) {
  const [operations, setOperations] = useState<WorkbenchSnapshot>()
  const [formPreview, setFormPreview] = useState<{ key: string; sessionSeq?: number; plan: DeploymentPlanPreview; scripts: Script[] }>()
  const [now, setNow] = useState(Date.now)
  const preferenceSession = operations?.sessionConnected ? operations.sessionId : undefined
  const restoredWorkbench = useMemo(() => loadWorkbench(window, preferenceSession), [preferenceSession])
  const [selection, setSelection] = useState<{ sessionId?: string; view: Workbench }>()
  const workbench = selection && selection.sessionId === preferenceSession ? selection.view : restoredWorkbench
  function selectWorkbench(next: Workbench) {
    saveWorkbench(window, preferenceSession, next)
    setSelection({ sessionId: preferenceSession, view: next })
  }
  const [testSelection,setTestSelection]=useState<{session?:string;context:DraftContext}>()
  const captureTest=useCallback((session:string|undefined,context:DraftContext)=>setTestSelection({session,context}),[])
  const [navigation, setNavigation] = useState<{ destination: Destination; id: number }>({ destination: { tab: 'overview' }, id: 0 })
  const [monitoringMachineId, setMonitoringMachineId] = useState<string>()
  const [analysis, setAnalysis] = useState<{session?:string;text:string;clipped:boolean}>()
  const [inserting,setInserting]=useState(false)
  const [insertStatus,setInsertStatus]=useState('')
  const [copyStatus, setCopyStatus] = useState('')
  const analysisDialog = useRef<HTMLDialogElement>(null)

  const { sessionConnected, realTask, planPreview: sessionPreview, model: registeredModel } = operations ?? {}
  const official: OfficialSelection | undefined = !operations && embedded && initialSection && initialOfficialModel
    ? { model: initialOfficialModel, version: initialVersion, section: initialSection } : operations?.official
  const pendingModel = registeredModel ?? realTask?.model ?? official?.model
  const [resolvedOfficial, setResolvedOfficial] = useState<{ key: string; mode: string; source: string }>()
  const officialKey = official ? JSON.stringify([operations?.sessionId, official.model, official.version, official.section]) : ''
  const resolveMode = useCallback((mode: string, source: string) => setResolvedOfficial({ key: officialKey, mode, source }), [officialKey])
  const matchingOfficial = resolvedOfficial?.key === officialKey ? resolvedOfficial : undefined
  const officialSource = official?.source ?? matchingOfficial?.source
  const pending = pendingModel ? pendingModelSnapshot(pendingModel) : undefined
  const currentSessionId = operations?.sessionId
  const [projected, setProjected] = useState<{ sessionId: string; task: RealDeploymentTask }>()
  const onRedeployment = useCallback((task: RealDeploymentTask) => {
    if (currentSessionId) setProjected({ sessionId: currentSessionId, task })
  }, [currentSessionId])
  const local = projected?.sessionId === currentSessionId ? projected?.task : undefined
  const selectedTask = local && (!realTask || (local.id === realTask.id ? (local.revision ?? 0) > (realTask.revision ?? 0)
    : (local.createdAt ?? '') >= (realTask.createdAt ?? ''))) ? local : realTask
  const currentReal = selectedTask?.model === pendingModel ? selectedTask : undefined
  const single = operations?.singleDeployment
  const documentPreview = formPreview?.key === officialKey ? formPreview : undefined
  const previewPlan = !currentReal?.plan && !single?.run
    ? single?.topology ?? (documentPreview && documentPreview.sessionSeq === sessionPreview?.seq ? documentPreview.plan : sessionPreview?.plan)
    : undefined
  const taskPlan = useMemo(() => realDeploymentPlan(currentReal, single?.topology ?? previewPlan, single?.run?.id), [currentReal, previewPlan, single])
  const [realStatus, realLabel] = currentReal?.status === 'awaiting-approval'
    ? ['pending', '方案已保存 · 待执行'] as const
    : previewPlan && (!currentReal || currentReal.status === 'planning') ? ['pending', '方案预览已同步'] as const
      : currentReal ? realDeploymentStatus[currentReal.status] : ['pending', official ? '已选官方方案' : '待制定方案'] as const
  const displaySnapshot: Snapshot | undefined = pending && {
    ...pending,
    plan: { ...pending.plan, ...taskPlan,
      scripts: documentPreview?.scripts ?? pending.plan.scripts,
      sources: official && officialSource ? [{ name: `vLLM Ascend ${official.version}`, section: official.section, url: officialSource }] : [],
      parameters: { ...(official && { '官方文档版本': official.version }), ...taskPlan.parameters },
      framework: currentReal?.framework ?? (official ? official.framework ?? ascendFramework : ''),
      mode: taskPlan.mode || currentReal?.deploymentMode || official?.deploymentMode || matchingOfficial?.mode || '' },
    runtime: { ...pending.runtime, status: realStatus, statusLabel: realLabel,
      elapsed: currentReal ? realDeploymentElapsed(currentReal, now) : '' },
  }

  useEffect(() => {
    if (!embedded) return
    const origin = window.location.origin
    const receive = (event: MessageEvent<WorkbenchSnapshot>) => {
      if (event.origin !== origin || event.source !== window.parent) return
      if (event.data?.type !== 'model-deployment:session') return
      setOperations({ ...event.data, sessionConnected: event.data.sessionConnected !== false })
      setNow(Date.now())
    }
    window.addEventListener('message', receive)
    window.parent.postMessage({ type: 'model-deployment:ready' }, origin)
    return () => window.removeEventListener('message', receive)
  }, [embedded])

  useEffect(() => {
    if (!currentReal || realTerminalStatus.has(currentReal.status)) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [currentReal])

  function navigate(destination: Destination) {
    selectWorkbench('deployment')
    if (destination.tab === 'monitoring' && destination.machineId !== undefined) setMonitoringMachineId(destination.machineId)
    setNavigation((current) => ({ destination, id: current.id + 1 }))
  }

  function askAgent(request: AgentRequest) {
    setAnalysis({...analysisDraft(request,formatLogEvidence),session:currentSessionId})
    setInsertStatus('')
    setCopyStatus('')
    analysisDialog.current?.showModal()
  }

  useEffect(()=>{
    if(analysis && analysis.session!==currentSessionId){analysisDialog.current?.close();setAnalysis(undefined)}
  },[currentSessionId,analysis])
  async function insertAnalysis(){
    if(!analysis?.session||analysis.session!==currentSessionId||!sessionConnected||inserting)return
    setInserting(true)
    try{await appendDraft(analysis.session,analysis.text);setInsertStatus('已填入当前对话，请核对后发送。')}
    catch(error){setInsertStatus(error instanceof Error?error.message:'请检查输入框或复制请求。')}
    finally{setInserting(false)}
  }
  const selected=testSelection?.session===operations?.sessionId ? testSelection?.context : undefined
  const machines=operations?.machines??[]
  const deployMachine=machines.find(m=>monitoringMachineId && m.id===monitoringMachineId)??(machines.length===1?machines[0]:undefined)
  const ip=deployMachine?.address??deployMachine?.publicIp??deployMachine?.privateIp
  const deployment:DraftContext={model:pendingModel,machine:ip?`${ip.includes(':')?'['+ip+']':ip}:${deployMachine?.port??22}`:undefined}
  const testing:DraftContext={...deployment,...selected}
  // Deployment stays first in both workbenches: it is the usual starting point.
  const templateOrder:DraftKind[]=['deploy','performance','fixedPrefix','accuracy','image','cases']
  const templateChoices = templateOrder.map(kind => ({ kind, text: contextDraft(kind, kind === 'deploy' ? { model: deployment.model ?? selected?.model, machine: deployment.machine ?? selected?.machine } : testing) }))
  const serializedChoices = JSON.stringify(Object.fromEntries(templateChoices.map(({ kind, text }) => [kind, text])))
  useEffect(() => {
    if (!embedded || !sessionConnected || !currentSessionId) return
    window.parent.postMessage({ type: 'model-deployment:composer-templates', sessionId: currentSessionId, choices: JSON.parse(serializedChoices) }, window.location.origin)
  }, [embedded, sessionConnected, currentSessionId, serializedChoices])
  const version = <span className="workbench-version" title={`模型部署插件 v${pluginVersion}`}>v{pluginVersion}</span>
  const scriptPreparation = official
    ? <OfficialPlan key={officialKey} {...official} onMode={resolveMode}
        onPreview={(plan, scripts) => setFormPreview({ key: officialKey, sessionSeq: sessionPreview?.seq, plan, scripts })} />
    : undefined

  return <div className={`app${embedded ? ' app-embedded' : ''}`}>
    {!embedded && <header className="app-bar">
      <div className="brand">
        <span className="brand-icon"><Workflow size={19} strokeWidth={2.25} /></span>
        <strong>DSH</strong><ChevronRight className="breadcrumb" size={15} /><span>POC测试</span>
      </div>
      {version}
    </header>}
    <div className="app-body">
      <div className="workbench-shell">
        <div className="workbench-header">
          <div className="workbench-heading">
            <nav className="workbench-nav" aria-label="工作台">
              <button type="button" id="deployment-workbench-link" aria-controls="deployment-workbench-view" aria-pressed={workbench === 'deployment'}
                onClick={() => selectWorkbench('deployment')}><Workflow size={15} aria-hidden="true" />部署工作台</button>
              <button type="button" id="testing-workbench-link" aria-controls="testing-workbench-view" aria-pressed={workbench === 'testing'}
                onClick={() => selectWorkbench('testing')}><FlaskConical size={15} aria-hidden="true" />测试工作台</button>
            </nav>
            {embedded && version}
          </div>
        </div>
        <div className="workbench-view" id="deployment-workbench-view" hidden={workbench !== 'deployment'}>
          {!displaySnapshot && !operations?.machines?.length && !operations?.probe?.length && !operations?.probeActivity && !operations?.scripts?.length && !operations?.delivery && !operations?.batchDelivery && !operations?.runView && !operations?.logView &&
            <p className="session-data-notice" role="status">{!embedded || sessionConnected === false ? '请在 DSH 部署会话中打开此工作台。'
              : sessionConnected === undefined ? '正在同步 DSH 会话数据…'
                : '当前会话暂无部署记录。'}</p>}
          <DeploymentPanel snapshot={displaySnapshot} scriptPreparation={scriptPreparation} destination={navigation.destination} navigationId={navigation.id} navigate={navigate}
            monitoringMachineId={monitoringMachineId} onMonitoringMachineChange={setMonitoringMachineId}
            askAgent={askAgent} operations={operations} realTask={currentReal} onRedeployment={onRedeployment} sessionId={embedded && sessionConnected ? operations?.sessionId : undefined} previewPlan={previewPlan} loadSavedConnections={embedded && sessionConnected === true} />
        </div>
        <div className="workbench-view" id="testing-workbench-view" hidden={workbench !== 'testing'}>
          {workbench === 'testing' && <TestingPanel onContext={captureTest} key={operations?.sessionId} sessionId={operations?.sessionId} machines={operations?.machines} />}
        </div>
      </div>
    </div>
    <dialog className="surface approval-dialog analysis-dialog" ref={analysisDialog} onClose={()=>setAnalysis(undefined)} aria-labelledby="analysis-title">
      <form method="dialog">
        <span className="summary-icon"><Sparkles size={21} /></span>
        <h2 id="analysis-title">Agent 日志分析</h2>
        <p>仅填入当前对话，不自动发送。已隐藏常见凭据，请检查是否仍有敏感信息。</p>
        {analysis?.clipped&&<p role="alert">日志过长，仅保留首尾片段。可缩小选择范围后重试。</p>}
        <pre>{analysis?.text}</pre>
        {insertStatus&&<p role="status">{insertStatus}</p>}
        <footer>
          {analysis&&<button type="button" className="secondary-button" onClick={async()=>{
            try {
              await copyText(analysis.text)
              setCopyStatus('已复制')
            } catch {
              setCopyStatus('复制失败')
            }
          }}><Clipboard size={14} /><span aria-live="polite">{copyStatus || '复制请求'}</span></button>}
          {embedded&&sessionConnected&&analysis?.session===currentSessionId&&currentSessionId&&<button type="button" className="primary-button" disabled={inserting||!!insertStatus} onClick={()=>void insertAnalysis()}>{inserting?'填入中…':'填入当前对话'}</button>}
          <button className="secondary-button" disabled={inserting} autoFocus>关闭</button>
        </footer>
      </form>
    </dialog>
  </div>
}

const embedded = locationParams.get('embedded') === '1'
createRoot(document.getElementById('root')!).render(<StrictMode><App embedded={embedded} /></StrictMode>)
