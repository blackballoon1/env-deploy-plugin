import {useRef,useState} from 'react'
import {workbenchFetch} from './workbench-fetch'

type Props={sessionId:string;config:string;location:'ssh'|'local';target:string;machine:string;catalogVersion?:string;ready:boolean;configured:boolean;onSubmitted?:(id:string)=>void;refresh:()=>void}

export function PromptPerformance({sessionId,config,location,target,machine,catalogVersion,ready,configured,onSubmitted,refresh}:Props){
  const [concurrency,setConcurrency]=useState(1),[numPrompts,setCount]=useState(8)
  const [plan,setPlan]=useState<{id:string;key:string;note:string}>()
  const [error,setError]=useState(''),[busy,setBusy]=useState(false)
  const pending=useRef(false)
  const [dataset,setDataset]=useState('evalscope_prompt')
  const limit=dataset==='evalscope_prompt'?256:30
  const payload={sessionId,engine:'evalscope',testType:'performance',dataset,modelConfig:config,location,...(location==='ssh'?{target}:{}),catalogVersion,concurrency,numPrompts}
  const key=JSON.stringify([payload,machine])
  const reviewed=plan?.key===key?plan:undefined
  const disabled=!configured||!ready||!catalogVersion||busy
  async function submit(start:boolean){
    if(disabled||pending.current||(start&&!reviewed))return
    pending.current=true;setBusy(true);setError('');setPlan(undefined)
    try{
      const response=await workbenchFetch('./evaluations',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...payload,...(start?{action:'start',confirmed:true,planId:reviewed!.id}:{action:'plan'})})})
      const data=await response.json()
      if(!response.ok)throw Error(data.error||'请求未成功')
      if(start){if(!data.run?.runId)throw Error('未收到运行 ID，请先检查记录。');onSubmitted?.(data.run.runId)}
      else {
        if(!data.planId||data.executes!==false||data.dataset!==dataset||data.engine!=='evalscope'||data.catalogVersion!==catalogVersion||data.performance?.concurrency!==concurrency||data.performance?.numPrompts!==numPrompts)throw Error('预览与当前负载不符。')
        setPlan({id:data.planId,key,note:data.note})
      }
    }catch(e){setError((start?'提交未确认，请先检查运行记录。':'')+(e instanceof Error?e.message:'请求失败'))}
    finally{pending.current=false;setBusy(false);if(start)refresh()}
  }
  return <form className="eval-form" onSubmit={e=>{e.preventDefault();void submit(false)}}>
    <label>EvalScope 输入<select disabled={busy} value={dataset} onChange={e=>{setPlan(undefined);setDataset(e.target.value);setError('')}}>
      <option value="evalscope_prompt">重复提示词</option><option value="evalscope_aime2024">AIME 2024 真实题面</option>
    </select></label>
    <p>EvalScope 1.16.0 · 直连无鉴权 Chat 服务，最多输出 128 token／请求。{limit===30?'按本地 aime2024.jsonl 原始顺序发送前 N 题，仅测性能。':'重复同一提示词，可能命中缓存。'}</p>
    {!configured&&<p role="status">尚未配置 DSH_EVALSCOPE_CWD。请管理员指定评测机工作目录，并准备对应模型映射。</p>}
    <div className="preparation-fields">
      <label>并发数<input type="number" min={1} max={64} required disabled={busy} value={concurrency||''} onChange={e=>{setPlan(undefined);setConcurrency(Number(e.target.value))}}/></label>
      <label>请求数<input type="number" min={Math.max(1,concurrency)} max={limit} required disabled={busy} value={numPrompts||''} onChange={e=>{setPlan(undefined);setCount(Number(e.target.value))}}/></label>
    </div>
    <button className="secondary-button" disabled={disabled}>预览测试计划</button>
    {reviewed&&<div role="status"><strong>{machine} · {config} · 并发 {concurrency} · 正式 {numPrompts} 次，预热 {concurrency} 次，共 {numPrompts+concurrency} 次真实请求</strong><p>{reviewed.note}</p>
      <button type="button" className="secondary-button" onClick={()=>setPlan(undefined)}>取消</button>
      <button type="button" className="primary-button" disabled={disabled} onClick={()=>void submit(true)}>确认执行</button></div>}
    {error&&<p role="alert" className="eval-error">{error}</p>}
  </form>
}
