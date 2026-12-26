import {ExecutionDetails} from './ExecutionDetails'
import {accuracyEnvironment,type EnvironmentSnapshot} from './EnvironmentCheck'
import {useLayoutEffect,useRef,useState} from 'react'
import {batchDuration,checkedBatchLoad,initialSelection,isBatchActive,previewAccuracy,reusableDatasets,reusableLoads,startAccuracy,stopAccuracy,type BatchRecord,type BatchRequest,type QueuePlan,type QueueScope,type ReuseMode} from './accuracy-queue'
import './accuracy-batch.css'
import {accuracyBoard} from './accuracy-board'
import {batchProgress,batchBudget,batchKind} from './accuracy-queue'
import {suiteItem} from './report-model'
import type {Catalog,Coverage} from './CaseCatalogPanel'
export {isBatchActive,reusableLoads,type BatchRecord,type MixedLoad,type ReuseMode} from './accuracy-queue'

type Shared={labels:Record<string,string>;request:BatchRequest;onSubmitted?:(id:string)=>void;refresh:()=>void}
interface Props extends Shared {
  environment?:EnvironmentSnapshot
  catalog:Catalog;coverage?:Coverage;runs:readonly unknown[];port?:number
  scope:QueueScope;enabled:string[];initial:string;initialDatasets?:string[];summary:string
  ready:boolean;lock:(locked:boolean)=>void
}
interface CenterProps extends Shared {
  embedded?:string
  sessionId?:string;batches:BatchRecord[];catalogVersion?:string;blocked?:boolean
  onOpenBatch?:(id:string)=>void
  onOpenRun?:(id:string)=>boolean;history?:boolean
  onReuseMixed?:(batch:BatchRecord,mode:ReuseMode)=>void
  machineLabel:(target:string,port?:number)=>string;modelLabel:(key:string)=>string
}
const statusLabels={running:'执行中',stopping:'正在停止后续',stopped:'已停止',completed:'已完成',failed:'失败',interrupted:'跟踪中断',queued:'等待中',skipped:'未提交',incomplete:'结果不完整'}
type Approval={kind:'start';plan:QueuePlan;summary:string;warning?:string}|{kind:'stop';batch:BatchRecord}
const autoVerified=new Set(['gsm8k','aime2024','aime2026'])
function VerificationHint(){
  return <p className="prefix-insight">仅 GSM8K、AIME 2024 和 AIME 2026 支持完整自动核验。其他数据集即使取得分数也会因待核验而停止后续项目，建议放在最后或单项运行。</p>
}

// Leaving the view may cancel a request, but never cancels an accepted batch.
function useApproval({request,refresh,labels,onSubmitted}:Shared,lock?:Props['lock']) {
  const [approval,setApproval]=useState<Approval>()
  const [busy,setBusy]=useState(false),[message,setMessage]=useState('')
  const dialog=useRef<HTMLDialogElement>(null),pending=useRef<AbortController|null>(null)
  useLayoutEffect(()=>()=>{pending.current?.abort();pending.current=null;lock?.(false)},[lock])
  useLayoutEffect(()=>{if(approval)dialog.current?.showModal()},[approval])
  async function perform(action:'plan'|'start'|'stop',task:(signal:AbortSignal)=>Promise<void>){
    if(pending.current)return
    const controller=new AbortController()
    pending.current=controller;setBusy(true);setMessage('')
    if(action!=='plan')lock?.(true)
    try{await task(controller.signal)}catch(e){
      if(!controller.signal.aborted)setMessage((action==='plan'?'预览失败：':'操作未确认，先刷新任务中心核对，不会自动重试。')+(e instanceof Error?e.message:'请求异常'))
    }finally{
      if(pending.current===controller){
        pending.current=null;setBusy(false)
        if(action!=='plan'){lock?.(false);refresh()}
      }
    }
  }
  function review(scope:QueueScope,datasets:string[],summary:string,previous?:BatchRecord){
    void perform('plan',async signal=>{
      const plan=await previewAccuracy(request,scope,datasets,signal,previous?.port)
      const warning=previous?.status==='interrupted'||previous?.items.some(i=>i.status==='interrupted')?'上一批跟踪中断，远端任务可能仍在运行。请先核实评测机，不要重复提交。':undefined
      setApproval({kind:'start',plan,summary,warning})
    })
  }
  function confirm(sessionId:string){
    if(!approval||pending.current)return
    dialog.current?.close();setApproval(undefined)
    void perform(approval.kind,async signal=>{
      if(approval.kind==='start'){
        const batch=await startAccuracy(request,approval.plan,signal)
        onSubmitted?.(batch.batchId)
        setMessage(`已提交至服务端 · ${batch.batchId}。可离开页面，在任务中心查看进度。`)
      }else{
        const batch=await stopAccuracy(request,sessionId,approval.batch.batchId,signal)
        setMessage(batch.status==='stopping'?'已请求停止后续项目，已提交的任务会继续运行。':`批次状态：${statusLabels[batch.status]}。`)
      }
    })
  }
  function controls(sessionId:string,canConfirm:boolean){
    return <>
      {(busy||message)&&<p role="status">{busy?'正在处理…':message}</p>}
      <dialog ref={dialog} className="surface approval-dialog" aria-label={approval?.kind==='stop'?'停止后续项目':'核对精度批次'} onClose={()=>setApproval(undefined)}>
        {approval?.kind==='start'&&<>
          <h2>测试计划 · 串行运行 {approval.plan.items.length} 项精度测试</h2>
          <p>{approval.summary} · 配置 {approval.plan.scope.modelConfig} · 用例版本 {approval.plan.scope.catalogVersion}</p>
          {approval.plan.items.some(i=>!autoVerified.has(i.dataset))&&<VerificationHint/>}
          <ol>{approval.plan.items.map(item=><li key={item.dataset}>{labels[item.dataset]??item.dataset} · {item.cases.length?item.cases.map(c=>`${c.id}（${c.threshold==null?'仅记录':`≥ ${c.threshold}%`}）`).join('、'):'独立评测，不计入覆盖'}</li>)}</ol>
          {approval.warning&&<p role="alert" className="eval-error">{approval.warning}</p>}
          <p>每项均消耗真实推理资源。服务端将按以上顺序自动提交，关闭页面不影响已确认批次。SSH 断线后自动接回原任务，核验成功才继续。Host 重启后需在原会话重新连接或登记评测机。</p>
        </>}
        {approval?.kind==='stop'&&<><h2>停止后续项目？</h2><p>批次 {approval.batch.batchId} · {approval.batch.modelConfig}</p><p>已提交的任务仍会继续运行；停止生效后不再启动等待中的项目。{approval.batch.mode==='evalscope'&&'同次提交中排在此批次之后的场景也会停止。'}</p></>}
        {!canConfirm&&<p role="alert">当前条件已变化，请取消并重新核对。</p>}
        <footer><button type="button" autoFocus className="secondary-button" onClick={()=>dialog.current?.close()}>取消</button>
          <button type="button" className="primary-button" disabled={!canConfirm||busy} onClick={()=>confirm(sessionId)}>{approval?.kind==='stop'?'确认停止后续':'确认执行'}</button></footer>
      </dialog>
    </>
  }
  return {review,controls,busy,approval,stop:(batch:BatchRecord)=>setApproval({kind:'stop',batch}),clear:()=>setMessage('')}
}

export function AccuracyBatch(props:Props){
  const {scope,enabled,initial,initialDatasets,summary}=props
  const [selected,setSelected]=useState(()=>initialSelection(initial,initialDatasets))
  return <BatchSelection key={JSON.stringify([scope,summary,enabled])} {...props} selected={selected} setSelected={setSelected}/>
}

function BatchSelection(props:Props&{selected:string[];setSelected:(ids:string[])=>void}){
  const {scope,labels,enabled,summary,ready,lock,selected,setSelected}=props
  const {review,controls,busy,clear}=useApproval(props,lock)
  const unavailable=selected.filter(id=>!enabled.includes(id))
  const board=accuracyBoard(Object.keys(labels),scope,props.catalog,props.coverage,props.runs,props.port)
  const query=(key:'pending'|'failed')=>board.filter(row=>row[key]&&enabled.includes(row.dataset)).map(row=>row.dataset)
  const pct=(n:number|null|undefined)=>n==null?'—':`${Number(n.toFixed(3))}%`
  const canPreview=ready&&selected.length>0&&!unavailable.length
  function choose(ids:string[]){setSelected(ids);clear()}
  return <div className="eval-form accuracy-batch">
    <p>服务端按勾选顺序串行运行。离开页面后仍会继续；可在任务中心停止后续项目。</p>
    <ExecutionDetails title="成绩与快捷选择规则">
    <p>成绩取本会话最近记录中同评测端、模型配置和清单的两次尝试。仅显示核验分数；差距为最新成绩减门槛。题量为标准全量，不代表本机已备齐。</p>
    <p>快捷选择依据当前模型的项目用例判定，仅选可核验且无阻塞的已关联数据集。未测要求全部关联项待执行且无本地尝试；未达标要求至少一项明确失败。预览会列出同一负载的全部关联项。</p>
    </ExecutionDetails>
    <VerificationHint/>
    {unavailable.length>0&&<div role="alert" className="eval-error">以下已选项在当前范围不可用：{unavailable.map(id=>labels[id]??id).join('、')}。请检查环境或移除后再预览。
      <button className="secondary-button" type="button" disabled={busy} onClick={()=>choose(selected.filter(id=>enabled.includes(id)))}>移除不可用项</button></div>}
    <div className="batch-actions"><strong>已选 {selected.length} 项</strong>
      {(['pending','failed'] as const).map(key=>{const ids=query(key);return <button key={key} className="secondary-button" type="button" disabled={busy||!ready||!ids.length} onClick={()=>choose(ids)}>{key==='pending'?'只选未测':'只选未达标'}（{ids.length}）</button>})}
      <button className="secondary-button" type="button" disabled={busy} onClick={()=>choose(enabled.filter(id=>autoVerified.has(id)))}>仅选可自动核验</button>
      <button className="secondary-button" type="button" disabled={busy} onClick={()=>choose(enabled)}>全选可用</button>
      <button className="secondary-button" type="button" disabled={busy} onClick={()=>choose([])}>清空</button>
    </div>
    {Array.from(new Set(board.map(row=>row.category))).map(category=><section key={category} aria-label={category}><strong>{category}</strong>{board.filter(row=>row.category===category).map(({dataset:id,count,latest,previous,thresholds})=>{
      const checked=selected.includes(id)
      return <label key={id} className="batch-item">
        <input type="checkbox" disabled={busy||(!checked&&!enabled.includes(id))} checked={checked} onChange={()=>choose(checked?selected.filter(k=>k!==id):[...selected,id])}/>
        <span>{labels[id]} · {count?`${count} 题`:'题量待核对'}
          <small>{accuracyEnvironment(props.environment,id)}</small>
          <small>上次 {pct(previous?.score)} · 最新 {pct(latest?.score)} {latest&&latest.score==null?(latest.status==='running'?'执行中':'无核验成绩'):''}</small>
          {thresholds.length?thresholds.map(({value,gap})=><small key={value}>标准 ≥ {value}%{gap!=null&&` · 差距 ${gap>0?'+':''}${Number(gap.toFixed(3))} 个百分点`}</small>):<small>无已关联分数门槛</small>}
        </span><span>{!enabled.includes(id)?'未启用':checked?`第 ${selected.indexOf(id)+1} 项`:''}</span>
      </label>
    })}</section>)}
    <button type="button" className="primary-button" disabled={!canPreview||busy} onClick={()=>review(scope,selected,summary)}>预览测试计划</button>
    {controls(scope.sessionId,canPreview)}
  </div>
}

export function BatchCenter(props:CenterProps){
  if(!props.sessionId||!props.batches?.length)return null
  return <SessionBatches key={props.sessionId} {...props} sessionId={props.sessionId}/>
}

function SessionBatches(props:CenterProps&{sessionId:string}){
  const {sessionId,labels,modelLabel,machineLabel,catalogVersion,batches,blocked,refresh,history=true,onOpenRun,onReuseMixed}=props
  const [missing,setMissing]=useState('')
  const {review,controls,stop,approval,busy}=useApproval(props)
  const records=batches.filter(b=>(!b.sessionId||b.sessionId===sessionId)&&(history||isBatchActive(b))&&(!props.embedded||props.embedded===b.batchId))
  if(!records.length)return null
  const ready=!batches.some(b=>(!b.sessionId||b.sessionId===sessionId)&&isBatchActive(b))&&!blocked&&!!catalogVersion
  const canConfirm=approval?.kind==='stop'?records.some(b=>b.batchId===approval.batch.batchId&&['queued','running'].includes(b.status)):ready&&approval?.plan.scope.catalogVersion===catalogVersion
  const recent=records.filter(b=>!isBatchActive(b)).sort((a,b)=>b.createdAt.localeCompare(a.createdAt))
  const title=history?'批次任务':'进行中的批次'
  function renderBatch(batch:BatchRecord){
      const {items,status}=batch
      const mixed=batch.mode==='mixed'
      const {evalscope,label:kind}=batchKind(batch)
      const {waiting,done,current,position}=batchProgress(batch)
      function labelFor(item:BatchRecord['items'][number]){
        if(evalscope)return (suiteItem(item)?.label??'负载信息不完整或不支持')+(item.reused?' · 复用历史运行':'')
        const name=labels[item.dataset]??(item.dataset==='textvqa'?'TextVQA':item.dataset)
        if(!mixed)return name
        const load=checkedBatchLoad(item)
        if(!load)return '负载信息不完整或不支持'
        if(load.testType==='accuracy')return `精度 · ${name} 全量`
        if('performanceMode' in load)return `${load.ramp?'内置 SLA 摸高 · TTFT ≤ '+load.slaTtftMs+' ms · TPOT ≤ '+load.slaTpotMs+' ms/token':'定长对照'} · 输入 ${load.inputTokens} / 输出 ${load.outputTokens} token · 多前缀 ${load.multiPrefixes} 个 · 并发 ${load.concurrency} · 每组 ${load.numPrompts} 请求`
        return `性能 · ${name} · 并发 ${load.concurrency} · ${load.numPrompts} 请求`
      }
      const summary=`${modelLabel(batch.modelConfig)} · ${batch.location==='local'?'DSH Host 本地':machineLabel(batch.target??'',batch.port)}`
      const outdated=batch.catalogVersion!==catalogVersion
      const reuse=(mode:ReuseMode,label:string)=>{
        if(mixed){
          const count=reusableLoads(batch,mode).length
          const text={failed:'复用失败 / 不完整项',unsubmitted:'复用未提交项',all:'复用全部负载'}
          return count>0&&onReuseMixed&&<button type="button" className="secondary-button" disabled={busy||!ready||outdated} onClick={()=>onReuseMixed(batch,mode)}>{text[mode]}（{count}）</button>
        }
        const datasets=reusableDatasets(batch,mode)
        return datasets.length>0&&<button type="button" className="secondary-button" disabled={busy||!ready||outdated} onClick={()=>review({...batch,sessionId},datasets,summary,batch)}>{label}（{datasets.length}）</button>
      }
      const body=<div className="batch-body">
          <small>批次 {batch.batchId} · 用例版本 {batch.catalogVersion}</small>
          {evalscope&&batch.budget&&<span>{batchBudget(batch)}</span>}
          {batch.error&&<p className="eval-error">{batch.error}</p>}
          {status==='interrupted'&&<p>跟踪中断不代表远端已停止。请在原会话重新连接或登记原评测机，查看能否恢复。无法恢复时请核实原运行记录，避免重复提交。</p>}
          {items.map((i,index)=><div key={index} className="batch-item" aria-current={i===current?'step':undefined}><span>{index+1}. {labelFor(i)}{i.runId&&<small>运行 ID：{i.runId}</small>}{i.error&&<small className="eval-error">{i.error}</small>}{i.runId&&missing===i.runId&&<small role="alert">当前记录未找到该运行，请刷新或按运行 ID 查询。</small>}</span><span>{statusLabels[i.status]}</span>
            {onOpenRun&&i.runId&&<button type="button" className="secondary-button" onClick={()=>setMissing(onOpenRun(i.runId!)?'':i.runId!)}>查看运行</button>}
          </div>)}
          {actions()}
        </div>
      if(props.embedded)return <div key={batch.batchId} className="batch-record">{body}</div>
      return <details className="batch-record" key={batch.batchId} open={status==='running'}>
        <summary><strong>{modelLabel(batch.modelConfig)}</strong>　<b className="tc-badge" data-state={status}>{statusLabels[status]}</b>
          <span>{kind} · 已完成 {done}/{items.length} · 等待 {waiting}{position&&` · ${position}`}{current?` · ${labelFor(current)}`:evalscope&&` · ${suiteItem(items[0])?.title??'负载信息不完整'}`}</span>
          <span>{batch.location==='local'?'DSH Host 本地':machineLabel(batch.target??'',batch.port)} · {new Date(batch.createdAt).toLocaleString()} · 耗时 {batchDuration(batch)}</span>
          <progress value={done} max={items.length||1} aria-label={`已完成${kind}项目`}/>
        </summary>
        {body}
      </details>
      function actions(){
          return <div className="batch-actions">
            {!props.embedded&&props.onOpenBatch&&<button type="button" className="primary-button" onClick={()=>props.onOpenBatch?.(batch.batchId)}>汇总报告与导出</button>}
            {(status==='running'||status==='queued')&&<button type="button" className="secondary-button" disabled={busy} onClick={()=>stop(batch)}>停止后续项目</button>}
            {status==='stopping'&&<span>等待当前任务结束，不再提交后续项目。</span>}
            {!evalscope&&!isBatchActive(batch)&&(outdated?<span>清单版本已变更或暂不可用，请在测试执行中重新选择。</span>:<>
              {mixed&&onReuseMixed&&<small>复用仅填入负载，需重新预览并确认。</small>}
              {reuse('failed','重新预览失败 / 不完整项')}{reuse('unsubmitted','预览未提交项')}{reuse('all','复用全部并预览')}
            </>)}
          </div>
      }
  }
  if(props.embedded)return <div className="accuracy-batch batch-center">{controls(sessionId,!!canConfirm)}{records.map(renderBatch)}</div>
  return <section className="surface accuracy-batch batch-center" aria-label={title}>
    <header className="card-header"><h2>{title} · {records.length} 批</h2><button className="secondary-button" type="button" onClick={refresh}>刷新批次</button></header>
    {controls(sessionId,!!canConfirm)}
    {records.filter(isBatchActive).map(renderBatch)}
    {history&&recent.map(renderBatch)}
  </section>
}
