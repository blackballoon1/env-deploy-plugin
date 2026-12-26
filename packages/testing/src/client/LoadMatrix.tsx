import {ExecutionDetails} from './ExecutionDetails'
import {useLayoutEffect,useRef,useState} from 'react'
import {budgetFor,describeLoad,expandMatrix,preset,presets,previewMatrix,singleSubmission,validateLoads,type Load,type MatrixFields,type Review} from './load-matrix'
import type {BatchRequest,QueueScope} from './accuracy-queue'
import './load-matrix.css'
export type {Load} from './load-matrix'

type Props={scope:QueueScope;enabled:string[];ready:boolean;request:BatchRequest;onSubmitted?:(id:string)=>void;refresh:()=>void;summary:string;lock:(v:boolean)=>void;initialLoads?:Load[]}
type Approval={plan:Review;submit:ReturnType<typeof singleSubmission>}
function Budget({value}:{value:Review['budget']}){
  const {accuracySamples,formalRequests,warmupRequests,targetTokens}=value
  return <div className="matrix-budget">
    <span>精度题数 <b>{accuracySamples.toLocaleString()}</b></span>
    <span>性能正式请求 <b>{formalRequests.toLocaleString()}</b></span>
    <span>预热请求 <b>{warmupRequests.toLocaleString()}</b></span>
    <span>定长目标 token（含预热） <b>{targetTokens.toLocaleString()}</b></span>
  </div>
}
function estimate(fields:MatrixFields,custom:Load[]|undefined,enabled:string[]){
  try{
    const loads=custom?validateLoads(custom):expandMatrix(fields)
    const unavailable=loads.find(load=>load.testType==='accuracy'&&!enabled.includes(load.dataset))
    if(unavailable&&'dataset' in unavailable)throw Error(`精度数据集 ${unavailable.dataset} 不可用，请检查评测环境。`)
    return {loads,budget:budgetFor(loads)}
  }catch(e){return {error:e instanceof Error?e.message:'请核对负载参数。'}}
}
export function LoadMatrix(props:Props){
  // Reset a pending review when the catalog, machine (including display port) or model changes.
  return <Editor key={JSON.stringify([props.scope,props.summary,props.enabled,props.initialLoads])} {...props}/>
}
function Editor({scope,enabled,ready,request,refresh,summary,onSubmitted,lock,initialLoads}:Props){
  const [fields,setFields]=useState(preset),[custom,setCustom]=useState(initialLoads)
  const [templates,setTemplates]=useState<Load[][]>([])
  const [approval,setApproval]=useState<Approval>(),[busy,setBusy]=useState(false),[notice,setNotice]=useState('')
  const dialog=useRef<HTMLDialogElement>(null),pending=useRef<AbortController|null>(null)
  const lockRef=useRef(lock);lockRef.current=lock
  useLayoutEffect(()=>()=>{
    if(pending.current){pending.current.abort();pending.current=null;lockRef.current(false)}
  },[])
  useLayoutEffect(()=>{
    if(!ready){dialog.current?.close();setApproval(undefined)}
    else if(approval)dialog.current?.showModal()
  },[approval,ready])
  const {loads,budget,error}=estimate(fields,custom,enabled)
  const ramp=fields.mode==='ramp',fixed=ramp||fields.mode==='fixed_prefix'
  function reset(values:MatrixFields,selected?:Load[]){
    setFields(values);setCustom(selected);setNotice('');setApproval(undefined)
  }
  function field(label:string,key:keyof MatrixFields){
    return <label>{label}<input type="text" maxLength={120} value={fields[key]} onChange={e=>reset({...fields,[key]:e.target.value})}/></label>
  }
  async function perform(confirm?:Approval){
    if(!ready||!loads||pending.current||(confirm&&confirm!==approval))return
    const controller=new AbortController();pending.current=controller
    setBusy(true);setNotice('')
    if(confirm){dialog.current?.close();setApproval(undefined);lockRef.current(true)}
    try{
      if(confirm){
        const id=await confirm.submit(request,controller.signal)
        if(!controller.signal.aborted)onSubmitted?.(id)
        if(!controller.signal.aborted)setNotice(`批次 ${id} 已提交，可在任务中心查看。`)
      }else{
        const plan=await previewMatrix(request,scope,loads,controller.signal)
        if(!controller.signal.aborted)setApproval({plan,submit:singleSubmission(plan)})
      }
    }catch(e){
      if(!controller.signal.aborted)setNotice((confirm?'提交结果未确认。先查任务中心，勿重复提交；重试必须重新预览。':'预览失败：')+(e instanceof Error?e.message:'请求异常'))
    }finally{
      if(pending.current===controller){
        pending.current=null;setBusy(false)
        if(confirm){lockRef.current(false);refresh()}
      }
    }
  }
  return <section className="load-matrix" aria-label="批量负载">
    <strong>批量负载 · 多长度 / 多并发 / 精度前置</strong>
    <p>按列表顺序串行执行，最多 16 项。配置和预览不发推理请求。定长每档依次测无共享、单前缀、多前缀。</p>
    <fieldset disabled={busy||!!approval} onKeyDown={event=>{if(event.key==='Enter'&&event.target instanceof HTMLInputElement)event.preventDefault()}}>
      <legend>选择模板或编排负载</legend>
      <div className="matrix-actions">
        {presets.map(({label,fields})=><button key={label} type="button" className="secondary-button" onClick={()=>reset(fields)}>{label}</button>)}
        {initialLoads&&<button type="button" className="secondary-button" onClick={()=>reset(preset,initialLoads)}>恢复预填顺序</button>}
        {templates.map((list,i)=><button type="button" className="secondary-button" key={i} onClick={()=>reset(preset,list)}>模板 {i+1} · {list.length} 项</button>)}
      </div>
      {custom?<p>已载入有序负载，可移除单项。<button type="button" className="secondary-button" onClick={()=>reset(preset)}>改用参数生成</button></p>:<>
        <div className="matrix-fields">
          <label>前置精度<select value={fields.accuracy} onChange={e=>reset({...fields,accuracy:e.target.value})}><option value="">不添加</option>{['gsm8k','aime2024','aime2026'].map(id=><option key={id} value={id} disabled={!enabled.includes(id)}>{id}</option>)}</select></label>
          <label>性能负载<select value={fields.mode} onChange={e=>reset({...fields,mode:e.target.value})}><option value="gsm8k">GSM8K</option><option value="aime2024">AIME 2024</option><option value="textvqa">TextVQA（图文）</option><option value="fixed_prefix">定长前缀对照</option><option value="ramp">内置 SLA 摸高</option></select></label>
          {field(ramp?'并发上限（逗号分隔）':'并发档位（逗号分隔）','levels')}{field(fixed?'每档每组请求数':'每档请求数','requests')}
          {ramp&&<>{field('平均 TTFT 上限 (ms)','ttft')}{field('平均 TPOT 上限 (ms/token)','tpot')}</>}
          {fixed&&<>{field('输入长度列表（逗号分隔）','lengths')}{field('输出长度','output')}{field('多前缀数量','prefixes')}</>}
        </div>
        {fixed&&<p>长度单位 token，1K = 1024。{ramp?'每个输入长度从并发 1 逐档升压，任一场景超限后停止该项。预算按全档计算。':'每个输入长度均测试所有并发档位。'}每组请求数至少为多前缀数量的两倍，且不低于最大并发。</p>}
      </>}
      {error&&<p className="eval-error" role="alert">{error}</p>}
      {loads&&budget&&<>
        <Budget value={budget}/>
        <ExecutionDetails title={"负载顺序与移除 · "+loads.length+" 项"} initiallyOpen={!!custom}><ol>{loads.map((load,i)=><li key={i}>{describeLoad(load)} {loads.length>1&&<button type="button" aria-label={`移除第 ${i+1} 项`} className="secondary-button" onClick={()=>reset(fields,loads.filter((_,j)=>i!==j))}>移除</button>}</li>)}</ol></ExecutionDetails>
        <p>模板仅在当前编辑视图保留（最多 4 个），不保存模型、评测机或授权。</p>
        <div className="matrix-actions">
          <button type="button" className="secondary-button" disabled={templates.length>=4||templates.some(t=>JSON.stringify(t)===JSON.stringify(loads))} onClick={()=>setTemplates([...templates,loads])}>暂存为模板</button>
          {!!templates.length&&<button type="button" className="secondary-button" onClick={()=>setTemplates([])}>清空模板</button>}
          <button type="button" disabled={!ready} className="primary-button" onClick={()=>void perform()}>{busy?'处理中…':'预览测试计划'}</button>
        </div>
      </>}
    </fieldset>
    {notice&&<p role="status">{notice}</p>}
    {approval&&<dialog ref={dialog} className="surface approval-dialog" aria-label="确认批量负载" onClose={()=>setApproval(undefined)}>
      <h2>测试计划 · {approval.plan.loads.length} 项负载</h2>
      <p>{summary} · 模型配置 {scope.modelConfig}{approval.plan.port!=null&&` · SSH 端口 ${approval.plan.port}`} · 清单 {scope.catalogVersion}</p>
      <Budget value={approval.plan.budget}/>
      <ol>{approval.plan.loads.map((load,i)=><li key={i}>{describeLoad(load)}<div>{approval.plan.cases[i].map(c=>c.id+(c.threshold==null?'':` ≥ ${c.threshold}%`)).join('、')||'独立测量，不计用例覆盖'}</div></li>)}</ol>
      <p>消耗真实推理资源。精度与自然长度请求的 token 数未计入定长预算。关闭页面不会停止已提交批次。执行失败或证据不完整将阻止后续提交。</p>
      <footer><button type="button" autoFocus className="secondary-button" onClick={()=>dialog.current?.close()}>取消</button><button type="button" className="primary-button" disabled={busy||!ready} onClick={()=>void perform(approval)}>确认执行</button></footer>
    </dialog>}
  </section>
}
