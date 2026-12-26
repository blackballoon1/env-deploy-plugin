import {ExecutionDetails} from './ExecutionDetails'
import {useLayoutEffect,useRef,useState} from 'react'
import type {BatchRequest,QueueScope} from './accuracy-queue'
import {estimateStability,keys,limits,reviewStability,type StabilityLoad,type StabilityResult} from './stability-plan'
import './stability.css'
export type {StabilityResult} from './stability-plan'

type Props={scope:QueueScope;ready:boolean;request:BatchRequest;onSubmitted?:(id:string)=>void;refresh:()=>void;summary:string;lock:(v:boolean)=>void}
type Approval=Awaited<ReturnType<typeof reviewStability>>
const defaults={durationSeconds:'600',intervalSeconds:'10',windowSeconds:'60',maxConsecutiveErrors:'3'}
function parse(fields:typeof defaults){
  const load=Object.fromEntries(keys.map(k=>[k,/^[0-9]+$/.test(fields[k])?Number(fields[k]):NaN])) as StabilityLoad
  try{return {load,...estimateStability(load)}}catch(e){return {load:undefined,error:e instanceof Error?e.message:'请核对长稳负载。'}}
}
export function StabilityForm(props:Props){
  return <Editor key={JSON.stringify([props.scope,props.summary])} {...props}/>
}
function Editor({scope,ready,request,refresh,summary,onSubmitted,lock}:Props){
  const [fields,setFields]=useState(defaults),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[approval,setApproval]=useState<Approval>()
  const dialog=useRef<HTMLDialogElement>(null),pending=useRef<AbortController|null>(null)
  const current=parse(fields)
  const lockRef=useRef(lock);lockRef.current=lock
  useLayoutEffect(()=>()=>{pending.current?.abort();pending.current=null;lockRef.current(false)},[])
  useLayoutEffect(()=>{
    if(!ready){pending.current?.abort();dialog.current?.close();setApproval(undefined)}
    else if(approval)dialog.current?.showModal()
  },[ready,approval])
  async function send(confirm?:Approval){
    if(pending.current||!ready||!current.load||confirm!==approval)return
    const controller=new AbortController();pending.current=controller
    setBusy(true);setNotice('')
    if(confirm){dialog.current?.close();setApproval(undefined);lockRef.current(true)}
    try{
      if(confirm){
        const id=await confirm.start(controller.signal)
        if(!controller.signal.aborted)onSubmitted?.(id)
        if(!controller.signal.aborted)setNotice(`已提交长稳任务 ${id}，请在运行记录查看进度。`)
      }else{
        const plan=await reviewStability(request,scope,current.load,controller.signal)
        if(!controller.signal.aborted)setApproval(plan)
      }
    }catch(e){
      if(!controller.signal.aborted)setNotice((confirm?'提交结果未确认，先查运行记录，不要重复提交。':'预览失败：')+(e instanceof Error?e.message:'请求异常。'))
    }finally{
      if(pending.current===controller){pending.current=null;setBusy(false);if(confirm){lockRef.current(false);refresh()}}
    }
  }
  const advanced=(key:keyof typeof fields)=>key==="windowSeconds"||key==="maxConsecutiveErrors"
  function input(key:keyof typeof fields){
    const [label,min,max]=limits[key]
    return <label key={key}>{label}<input type="number" step={1} min={min} max={max} value={fields[key]} onChange={event=>{setFields({...fields,[key]:event.target.value});setNotice("")}}/></label>
  }
  return <section className="poc-stability" aria-label="长稳负载">
    <ExecutionDetails title="巡检方式 · 单并发，非流式"><p>固定提示词 · 单并发 · 非流式 · 每次最多输出 32 token。使用评测端 evalscope-models.json 中的模型映射，不依赖 EvalScope。</p></ExecutionDetails>
    <fieldset disabled={busy||!!approval}>
      <legend>负载与停止条件</legend>
      <div className="stability-grid">{keys.filter(k=>!advanced(k)).map(input)}</div>
      <ExecutionDetails title={"统计窗口 "+fields.windowSeconds+" 秒 · 连续失败 "+fields.maxConsecutiveErrors+" 次停止"} reveal={!!current.error}>
        <div className="stability-grid">{keys.filter(advanced).map(input)}</div>
      </ExecutionDetails>
      {current.load?<p role="status">最多 {current.maxRequests} 次请求 · {current.windows} 个统计窗口 · 连续失败 {current.load.maxConsecutiveErrors} 次即停止</p>:<p className="eval-error" role="alert">{current.error}</p>}
      <button type="button" className="secondary-button" disabled={!ready||!current.load} onClick={()=>void send()}>{busy?'处理中…':'预览测试计划'}</button>
    </fieldset>
    {notice&&<p role="status">{notice}</p>}
    {approval&&<dialog ref={dialog} className="surface approval-dialog" aria-label="确认长稳负载" onClose={()=>setApproval(undefined)}>
      <h2>测试计划 · 长稳测试</h2>
      <p>{summary} · 模型配置 {scope.modelConfig}{approval.port!=null&&` · SSH 端口 ${approval.port}`} · 清单 {scope.catalogVersion}</p>
      <p>时长 {approval.stability.durationSeconds} 秒 · 间隔 {approval.stability.intervalSeconds} 秒 · 每 {approval.stability.windowSeconds} 秒统计一次 · 连续失败 {approval.stability.maxConsecutiveErrors} 次提前停止。</p>
      <p>最多 {approval.maxRequests} 次真实请求，固定提示词、单并发、非流式、每次最多输出 32 token。关闭页面不会停止已提交任务。</p>
      <footer><button type="button" className="secondary-button" autoFocus onClick={()=>dialog.current?.close()}>取消</button><button type="button" className="primary-button" disabled={busy||!ready} onClick={()=>void send(approval)}>确认执行</button></footer>
    </dialog>}
  </section>
}

const categories={http:'HTTP 错误',timeout:'请求超时',invalid:'无效响应',network:'网络异常'}
const ms=(value:number|null)=>value!=null&&Number.isFinite(value)?`${Number(value.toFixed(2))} ms`:'—'
const pct=(value:number)=>`${Number(value.toFixed(2))}%`
export function StabilityReport({result:r}:{result:StabilityResult}){
  const trend=r.trendPct
  const peak=Math.max(0,...r.windows.map(w=>w.meanMs??0))
  return <section className="poc-stability" aria-label="长稳窗口报告">
    <strong>{r.stopReason==='duration'?'达到计划时长':r.stopReason==='consecutive_errors'?'连续失败，提前停止':'停止原因待核对'}</strong>
    <p>实际 {Number((r.elapsedMs/1000).toFixed(2))} / 计划 {r.durationSeconds} 秒 · 请求间隔 {r.intervalSeconds} 秒 · 窗口 {r.windowSeconds} 秒 · 连续失败上限 {r.maxConsecutiveErrors} 次</p>
    <div className="stability-grid">
      <span>已完成（含失败）<b>{r.completed}</b></span><span>失败<b>{r.failed}</b></span><span>错误率<b>{r.completed?pct(r.errorRate):'—'}</b></span>
      <span>成功请求平均延迟变化<b>{trend==null?'—':`${trend>0?'+':''}${pct(trend)}`}</b></span>
    </div>
    <p>{trend==null?'缺少可比的完整窗口，暂不判断延迟趋势。':'末个完整窗口对比首个完整窗口；正值表示成功请求平均延迟升高，不能单凭此项判断原因。'}</p>
    {r.failed>0&&<ul>{Object.entries(categories).map(([key,label])=>r.errors[key]>0?<li key={key}>{label}：{r.errors[key]} 次</li>:null)}</ul>}
    <details open={r.windows.length<=12}><summary>分窗统计 · {r.windows.length} 个窗口</summary>
      <p>按请求发起时间分窗。延迟只计成功请求，缺少样本显示 —。条形按窗口平均延迟的最高值缩放。长稳结果仅作测量，不计用例覆盖。</p>
      <div className="stability-windows">{r.windows.map(w=>{
        const start=w.index*r.windowSeconds,end=Math.min(start+r.windowSeconds,r.durationSeconds,r.elapsedMs/1000)
        return <div key={w.index}>
          <strong>{start}–{Number(end.toFixed(2))} 秒{end-start<r.windowSeconds?'（非完整窗口）':''}</strong>
          <span>完成 {w.completed} · 失败 {w.failed} · 错误率 {w.completed?pct(w.failed*100/w.completed):'—'}</span>
          <span>平均 {ms(w.meanMs)} · P95 {ms(w.p95Ms)}</span>
          {w.meanMs!=null&&peak>0&&<meter aria-label={`窗口 ${w.index+1} 平均延迟，毫秒`} min={0} max={peak} value={w.meanMs}/>}
        </div>
      })}</div>
    </details>
  </section>
}
