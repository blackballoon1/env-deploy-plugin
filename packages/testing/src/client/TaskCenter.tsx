import {Fragment,useEffect,useRef,useState,type ReactNode} from 'react'
import {Activity, CircleCheck, ListChecks, Plus, RefreshCw, Search, TriangleAlert, X} from 'lucide-react'
import type {Run} from './TestingPanel'
import {batchProgress,batchKind,isBatchActive,type BatchRecord} from './accuracy-queue'
import {groups} from './suite-tables'
import {reportRows,suiteItem} from './report-model'
import './task-center.css'
import type {SoakListProps,SoakRecord} from './soak-records'
import {batchDescription,taskCode} from './task-label'

const states:Record<string,string>={queued:'等待中',skipped:'已跳过',running:'执行中',stopping:'停止中',completed:'已完成',failed:'执行失败',incomplete:'结果不完整',cancelled:'已停止'}
const types:Record<string,string>={batch:'全部批次',accuracy:'精度测试',performance:'性能测试',stability:'长稳测试',soak:'高并发打流'}
const phases:Record<string,string>={submitted:'已提交',preflight:'环境预检',evaluating:'正在评测',collecting:'结果核验'}
const datasets:Record<string,string>={evalscope_suite:'EvalScope 性能',fixed_prefix:'定长对照',ramp:'SLA 摸高',evalscope_prompt:'重复提示词',evalscope_aime2024:'AIME 2024 真实题面',textvqa:'TextVQA',ceval:'C-Eval',math500:'MATH-500',livecodebench:'LiveCodeBench'}
const cards=[['','全部任务',ListChecks],['running','执行中',Activity],['completed','已完成',CircleCheck],['attention','需关注',TriangleAlert]] as const
interface Summary {
  soak?:SoakRecord
  runId:string; status:string; testType:string; modelConfig?:string; dataset?:string; engine?:string
  createdAt:string; finishedAt?:string; phase?:string; currentSession?:boolean; currentCatalog?:boolean
}
interface Props extends SoakListProps {
  openBatch?:(id:string)=>void
  submission?:{id:string;batch:boolean}
  runs?:Run[]; batches:BatchRecord[]; batchView:(id?:string)=>ReactNode; projectView:ReactNode
  modelLabel:(key:string)=>string; machineLabel:(key:string,port?:number)=>string
  refresh:()=>void; create:()=>void; open:(id:string)=>boolean; stop?:(run:Run)=>void
}
export function TaskCenter(props:Props){
  const [tab,setTab]=useState(props.submission?.batch?1:0)
  const children=new Set(props.batches.flatMap(b=>b.items.map(item=>item.runId)))
  const parents=props.batches.map(b=>({
    runId:b.batchId,testType:'batch',createdAt:b.createdAt,modelConfig:b.modelConfig,
    status:b.status==='stopped'?'cancelled':b.status==='interrupted'?'incomplete':b.status,
  }))
  const highLoad=props.soaks.map(soak=>({soak,runId:soak.id,modelConfig:soak.model,testType:"soak",status:soak.status,createdAt:new Date(soak.time).toISOString()}))
  const tasks=[...parents,...highLoad,...(props.runs??[]).filter(run=>!children.has(run.runId))]
  const active=props.batches.filter(isBatchActive).length
  return <section className="tc" aria-label="任务中心">
    <header className="tc-head"><h2>任务中心</h2>
      {tab===0&&<button className="secondary-button" onClick={props.refresh}><RefreshCw size={14}/>刷新</button>}
      <button className="primary-button" onClick={props.create}><Plus size={16}/>新建测试</button>
    </header>
    {props.submission&&<p role="status" className="tc-note">已提交{props.submission.batch?'批次':'任务'} · {props.submission.id}</p>}
    <div className="tc-tabs" role="group" aria-label="任务范围">
      {['本会话任务','批次任务','项目任务'].map((name,index)=><button key={name} aria-pressed={tab===index} onClick={()=>setTab(index)}>{name}
        {index===1&&active>0&&<small>{active} 进行中或排队</small>}</button>)}
    </div>
    {tab===0?<><p className="tc-note">本会话运行记录 · 按主任务、独立运行和高并发打流任务统计</p>
      {(props.runs||highLoad.length>0)&&<TaskList rows={tasks} open={props.open} session={props}/>}</>:
      tab===1?props.batches.length?props.batchView():<p className="tc-empty">本会话暂无批次任务</p>:props.projectView}
  </section>
}
function matches({status,soak}:Summary,filter:string){
  return !filter||(filter==='attention'?status==='failed'||status==='incomplete'||!!soak?.attention:status===filter)
}
function dataset(row:Summary,run?:Run){
  const key=run?.performance?.mode==='fixed_prefix'?(run.performance.ramp?'ramp':'fixed_prefix'):row.dataset
  return key?datasets[key]??key.toUpperCase():''
}
function Badge({status}:{status:string}){
  return <span className="tc-badge" data-state={status}>{states[status]??status}</span>
}
function shortDate(value:string){
  const date=new Date(value)
  if(!Number.isFinite(date.getTime()))return "未知时间"
  return date.toLocaleDateString('zh-CN',{month:'2-digit',day:'2-digit',...(date.getFullYear()!==new Date().getFullYear()?{year:'numeric'}:{})})+' '+date.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})
}
export function TaskList({rows,open,session,at}:{rows:Summary[];open:Props['open'];session?:Props;at?:string}){
  const [query,setQuery]=useState(''),[type,setType]=useState(''),[status,setStatus]=useState(''),[order,setOrder]=useState('new')
  const [modelFilter,filterModel]=useState('')
  const [selected,setSelected]=useState('')
  const [expanded,setExpanded]=useState('')
  const local=new Map(session?.runs?.map(run=>[run.runId,run]))
  const parents=new Map(session?.batches.map(b=>[b.batchId,b]))
  const model=(r:Summary)=>r.soak?.model??(r.modelConfig?(session?.modelLabel(r.modelConfig)??r.modelConfig):'未知模型')
  const scoped=rows.filter(r=>{
    const batch=parents.get(r.runId),kind=batch&&batchKind(batch)
    if(modelFilter&&model(r)!==modelFilter)return false
    const inGroup=type==='stability'?!!r.soak:(type==='performance'||type==='accuracy')&&kind?.[type]
    if(type&&r.testType!==type&&!inGroup)return false
    if(!query.trim())return true
    const run=local.get(r.runId)
    return [r.soak?.load,r.soak?.dataset,r.soak?.detail,r.soak&&'长稳测试',model(r),r.modelConfig,r.runId,taskCode(r.runId),dataset(r,run),r.dataset,r.engine,kind?.label,
      types[r.testType],run?.performance?.concurrency,run?.stability&&'低频巡检',batch&&batchDescription(batch),
      batch?.items.map(item=>[item.dataset,item.runId,suiteItem(item)?.label].join(' ')).join(' ')].join(' ').toLowerCase().includes(query.trim().toLowerCase())
  })
  const visible=scoped.filter(r=>matches(r,status))
    .sort((a,b)=>((Date.parse(b.createdAt)||0)-(Date.parse(a.createdAt)||0))*(order==='new'?1:-1))
  const current=rows.find(r=>r.runId===selected)
  return <>
    <div className="tc-counts">{cards.map(([key,label,Icon])=><button key={key} aria-pressed={key===status} data-state={key} onClick={()=>setStatus(status===key?'':key)}>
      <Icon size={17}/><span>{label}</span><strong>{scoped.filter(r=>matches(r,key)).length}</strong>
    </button>)}</div>
    <div className="tc-list">
      <div className="tc-tools">
        <label><Search size={16}/><input type="search" aria-label="搜索任务" placeholder="模型、数据集、并发或编号" value={query} onChange={e=>setQuery(e.target.value)}/></label>
        <select aria-label="测试类型" value={type} onChange={e=>setType(e.target.value)}><option value="">全部类型</option>{Object.entries(types).filter(([key])=>session||key!=='batch'&&key!=='soak').map(([key,label])=><option key={key} value={key}>{label}</option>)}</select>
        {session&&<select aria-label="任务模型" value={modelFilter} onChange={e=>filterModel(e.target.value)}><option value="">全部模型</option>{Array.from(new Set(rows.map(model))).map(name=><option key={name}>{name}</option>)}</select>}
        <select aria-label="任务状态" value={status} onChange={e=>setStatus(e.target.value)}><option value="">全部状态</option>{Object.entries({...states,attention:'需关注'}).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select>
        <select aria-label="时间排序" value={order} onChange={e=>setOrder(e.target.value)}><option value="new">最新优先</option><option value="old">最早优先</option></select>
      </div>
      <div className="tc-grid tc-labels"><span>模型 / 任务</span><span>测试类型</span><span>状态</span><span>创建时间</span><span>操作</span></div>
      {visible.map(r=>{
        const batch=parents.get(r.runId)
        if(batch){
          const {done,current,position}=batchProgress(batch)
          const cases=new Set(batch.items.flatMap(i=>i.caseIds??[])).size
          const show=()=>session?.openBatch?.(batch.batchId)
          const {label}=batchKind(batch)
          const title=batchDescription(batch)
          const concurrency=current&&suiteItem(current)?.plan.concurrency
          const shown=expanded===r.runId
          return <Fragment key={r.runId}><div className="tc-grid tc-row">
            <button className="tc-name" aria-expanded={shown} onClick={()=>setExpanded(shown?'':r.runId)}><strong title={r.runId}>{shown?'▾':'▸'} {taskCode(r.runId)} · {model(r)}</strong>{title&&<small title={title}>{title}</small>}<small>{shown?'收起':'展开'}子任务 · 已完成 {done}/{batch.items.length}{cases>0&&` · 计划 ${cases} 条用例`}</small></button>
            <span>{label}</span><div><Badge status={r.status}/>{position&&<small>{position}</small>}{concurrency&&<small>当前并发 {concurrency}</small>}</div>
            <time dateTime={r.createdAt}>{shortDate(r.createdAt)}</time>
            <div className="tc-actions"><button onClick={show}>汇总报告</button></div>
          </div>{shown&&session?.batchView(r.runId)}</Fragment>
        }
        const run=local.get(r.runId)
        const show=()=>r.soak?session?.onOpenSoak(r.runId):setSelected(r.runId)
        const p=run?.performance
        const info=r.soak?r.soak.load+' · '+r.soak.dataset:[r.testType==='stability'?'低频巡检':dataset(r,run),run?.stability&&run.stability.durationSeconds+' 秒',p&&`${run?.suiteProgress?.c??p.concurrency} 并发 · ${p.numPrompts} 请求`,p?.inputTokens&&`输入 ${p.inputTokens} / 输出 ${p.outputTokens??'—'}`,r.engine,!session&&(r.currentSession?'本会话':'其他会话')].filter(Boolean).join(' · ')
        return <div key={r.runId} className="tc-grid tc-row">
          <button className="tc-name" onClick={show}><strong title={model(r)+' · '+r.runId}>{taskCode(r.runId)} · {model(r)}</strong><small title={info}>{info}</small>{r.soak&&<small className={r.soak.attention?"tc-warning":""} title={r.soak.summary}>{r.soak.summary}</small>}</button>
          <span>{session&&r.testType==="stability"?"低频巡检":types[r.testType]??r.testType}</span>
          <div><Badge status={r.status}/>{r.soak&&<small title={r.soak.detail}>{r.soak.detail}</small>}{r.status==='running'&&r.phase&&<small>{phases[r.phase]}</small>}</div>
          <time dateTime={r.createdAt} title={new Date(r.createdAt).toLocaleString()}>{shortDate(r.createdAt)}</time>
          <div className="tc-actions"><button onClick={show}>{r.soak?"查看详情":"详情"}</button>{run&&r.status==='completed'&&<button onClick={()=>open(r.runId)}>报告</button>}</div>
        </div>
      })}
      {!visible.length?<div className="tc-empty">{rows.length?<>没有匹配的任务　<button onClick={()=>{setQuery('');setType('');setStatus('');filterModel('')}}>清除筛选</button></>:'暂无运行记录'}</div>:<p className="tc-note">显示 {visible.length} / {rows.length} 条</p>}
    </div>
    {current&&<TaskDrawer row={current} model={model(current)} run={local.get(selected)} session={session} at={at} close={()=>setSelected('')} open={open}/>}
  </>
}
export function StabilityProgress({run}:{run:Run}){
  const {progress,stability,status,phase}=run
  const remaining=progress&&stability?Math.ceil(stability.durationSeconds-progress.elapsedMs/1000):undefined
  return <div role="status">
    {progress&&stability&&<>
      <progress max={stability.durationSeconds*1000} value={progress.elapsedMs} aria-label="长稳已运行时长"/>
      <p>最近上报 · 已尝试 {progress.completed} 次，失败 {progress.failed} 次 · 已运行 {Math.floor(progress.elapsedMs/1000)} 秒</p>
    </>}
    {status==='stopping'?<p>正在等待当前在途请求结束，再核验已完成样本。</p>
      :phase==='collecting'?<p>已停止发起请求，正在核验结果。</p>
      :remaining===undefined?<p>等待首次进度上报，剩余时间未知。</p>
      :remaining>0?<p>上报时距计划停止发起新请求约 {remaining} 秒</p>:<p>已到计划时长，等待最终结果。</p>}
  </div>
}
function TaskDrawer({row,model,run,session,at,close,open}:{row:Summary;model:string;run?:Run;session?:Props;at?:string;close:()=>void;open:Props['open']}){
  const dialog=useRef<HTMLDialogElement>(null)
  const [missing,setMissing]=useState(false)
  useEffect(()=>{const node=dialog.current!;node.showModal();return ()=>node.close()},[])
  const active=row.status==='running'||row.status==='stopping'
  const suite=run?.dataset==='evalscope_suite'&&run.sessionId?reportRows([run],run.sessionId)[0]?.suite:undefined
  const end=row.finishedAt??(active?at??new Date().toISOString():'')
  const seconds=Math.floor((Date.parse(end)-Date.parse(row.createdAt))/1000)
  return <dialog ref={dialog} className="tc-drawer" aria-label="任务详情" onCancel={close}>
    <header className="tc-head"><h2>任务详情</h2><button aria-label="关闭详情" onClick={close}><X size={19}/></button></header>
    <div className="tc-body"><h3>{model}</h3><Badge status={row.status}/>
    {active&&row.phase&&<p>{phases[row.phase]}</p>}
    {run?.suiteResult?.summary&&<p>{run.suiteResult.summary}</p>}
    {suite?.rows.map(point=><p key={point.index}>并发 {point.c} · {groups[point.group]} · 第 {point.round} 轮 · E2E 吞吐 {Number(point.totalRate.toFixed(3))} token/s · 输出吞吐 {Number(point.throughput.toFixed(3))} token/s</p>)}
    {run&&active&&(run.suiteProgress?<p>并发 {run.suiteProgress.c} · {run.suiteProgress.group} · 第 {run.suiteProgress.round} 轮 · {run.suiteProgress.warm?'预热':'正式'} {run.suiteProgress.count} 条，已核验 {run.suiteResult?.rows.length??0} 批</p>:run.testType==='stability'?<StabilityProgress run={run}/>:<p>暂无样本进度，剩余时间未知。</p>)}
    {run&&!active&&run.progress&&<p>已尝试 {run.progress.completed} 次，失败 {run.progress.failed} 次</p>}
    {run?.evidence?.valid!=null&&<p>有效样本 {run.evidence.valid} 题{run.evidence.expected!=null&&` · 预期 ${run.evidence.expected} 题`}</p>}
    {run?.performanceEvidence?.successful!=null&&<p>成功请求 {run.performanceEvidence.successful} 次{run.performanceEvidence.failed!=null&&` · 失败 ${run.performanceEvidence.failed} 次`}</p>}
    <dl><dt>测试类型</dt><dd>{types[row.testType]}</dd><dt>测试内容</dt><dd>{dataset(row,run)||'—'}</dd>
      <dt>评测引擎</dt><dd>{row.engine??'—'}</dd>
      {run&&session?<><dt>评测端</dt><dd>{run.location==='local'?'DSH Host 本地':session.machineLabel(run.target??'',run.port)}</dd></>:<><dt>所属会话</dt><dd>{row.currentSession?'本会话':'其他会话'}</dd><dt>清单</dt><dd>{row.currentCatalog?'当前清单':'历史或未绑定清单'}</dd></>}
      <dt>创建时间</dt><dd>{new Date(row.createdAt).toLocaleString()}</dd>
      <dt>耗时</dt><dd>{seconds>=0?`${Math.floor(seconds/60)} 分 ${seconds%60} 秒`:'—'}</dd>
      <dt>运行 ID</dt><dd><code>{row.runId}</code></dd>
    </dl>
    {run?.error&&<p className="eval-error">{run.error}</p>}
    {!!run?.logs?.length&&<details><summary>最近执行日志</summary><ol>{run.logs.slice(-5).map((line,i)=><li key={i}>{line}</li>)}</ol></details>}
    {missing&&<p role="alert">该任务不在本会话最近记录中，请按运行 ID 查询。</p>}
    </div>
    {run||row.currentSession?<footer className="tc-actions">
      {run?.dataset==='evalscope_suite'&&run.status==='running'&&<button disabled={!session?.stop} onClick={()=>{close();session?.stop?.(run)}}>当前批次后停止</button>}
      {run?.testType==='stability'&&run.status==='running'&&<button disabled={!session?.stop} onClick={()=>{close();session?.stop?.(run)}}>停止长稳</button>}
      {(run||row.currentSession)&&<button className="primary-button" onClick={()=>{if(!open(row.runId))setMissing(true)}}>{row.status==='completed'?'查看报告':'打开运行记录'}</button>}
    </footer>:<p className="tc-note">其他会话的任务仅供查看，请前往原会话操作。</p>}
  </dialog>
}
