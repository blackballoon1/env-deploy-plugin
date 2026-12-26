import {ExecutionDetails} from './ExecutionDetails'
import {useState,useRef,useEffect} from 'react'
import {workbenchFetch} from './workbench-fetch'
import {serviceEndpoint,suiteLoad,suiteLimits,validServiceModel} from '../../dsh/domain/evalscope-suite.js'
import './evalscope.css'

type Props={evaluator?:{maintenance?:boolean;bindingId?:string};direct?:boolean;sessionId:string;config:string;location:'ssh'|'local';target:string;machine:string;catalogVersion?:string;ready:boolean;configured:boolean;onSubmitted?:(id:string)=>void;refresh:()=>void}
const goals=[['fixed','固定并发','单档延迟与吞吐'],['sla','SLA 自动摸高','升压与边界复核'],['curve','多档并发曲线','完整扫描指定档位']]
const sources={gsm8k:'GSM8K 真实文本',custom:'自定义 JSONL',aime:'AIME 2024 题面',repeat:'重复提示词'}
const scenarios={natural:'自然长度',none:'无共享前缀',single:'单共享前缀',multi:'多共享前缀',three:'定长三组对照'}
const values=(s:string)=>s.trim().split(/[,，\s]+/).map(Number)
const stats=['avg','p50','p90','p95','p99']
export function EvalScopeForm({evaluator,direct=false,sessionId,config:saved,location,target,machine,catalogVersion,ready,configured,onSubmitted,refresh}:Props){
  const [address,setAddress]=useState(''),[model,setModel]=useState(''),[models,setModels]=useState<string[]>([])
  const config=direct?model.trim():saved
  const [strategy,goal]=useState('fixed'),[source,choose]=useState('gsm8k'),[scenario,group]=useState('natural')
  const [form,set]=useState({fixed:'1',levels:'4,8,16',lengths:'4096',weights:'100',output:'128',prefixes:'8',share:'90',count:'',warmup:'',rounds:'3',variationPct:'10',ttft:'',tpot:'',ttftStat:'p95',tpotStat:'p95',cards:'',decodeCards:'',timeout:'300',seed:'1234'})
  const [exact,force]=useState(false),[thinking,think]=useState(false)
  const [largeBudget,allowLarge]=useState(false)
  const [plan,review]=useState<{id:string;key:string;note:string;canPrepare?:boolean}>()
  const [install,setInstall]=useState(''),[notice,setNotice]=useState('')
  const bindingId=evaluator?.bindingId
  async function preparation(runId?:string){
    const res=await workbenchFetch('./test-machines?sessionId='+encodeURIComponent(sessionId),{
      method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({action:'prepare_evalscope',sessionId,target,bindingId,...(runId?{runId}:{confirmed:true})})})
    const data=await res.json()
    if(!res.ok||!data.runId)throw Error('未能确认安装状态，请核对评测机后再操作。')
    return data
  }
  async function prepare(){
    if(pending.current||!approved?.canPrepare||!evaluator?.maintenance||!bindingId)return
    pending.current=true;wait(true);review(undefined);warn('');setNotice('')
    try{
      const job=await preparation()
      setInstall(job.runId)
    }catch(e){warn((e as Error).message)}
    finally{pending.current=false;wait(false)}
  }
  useEffect(()=>{
    if(!install)return
    let stopped=false,timer:number
    async function poll(){
      try{
        const job=await preparation(install)
        if(stopped)return
        if(job.status==='running'){timer=window.setTimeout(poll,3000);return}
        setInstall('')
        if(job.status==='succeeded')setNotice('环境已准备好，请重新预览测试计划。')
        else warn('安装未确认成功，请让助手检查当前评测机。')
      }catch(e){if(!stopped){setInstall('');warn((e as Error).message)}}
    }
    void poll()
    return ()=>{stopped=true;window.clearTimeout(timer)}
  },[install,bindingId,target,sessionId])
  const [error,warn]=useState(''),[busy,wait]=useState(false),pending=useRef(false)
  const fixed=scenario!=='natural',multi=['three','multi'].includes(scenario)
  const optional=(name:keyof typeof form)=>form[name]?{[name]:Number(form[name])}:{}
  const suite={...(direct&&address.trim()?{serviceUrl:address.trim()}:{}),strategy,source,scenario,levels:values(strategy==='fixed'?form.fixed:form.levels),
    output:Number(form.output),exact,thinking,timeout:Number(form.timeout),seed:Number(form.seed),...(largeBudget&&{largeBudget:true}),
    ...(fixed&&{lengths:values(form.lengths),weights:values(form.weights)}),
    ...(multi&&{prefixes:Number(form.prefixes)}),...(fixed&&scenario!=='none'&&{share:Number(form.share)}),
    ...optional('count'),...optional('warmup'),...optional('cards'),...optional('decodeCards'),
    ...(strategy==='sla'&&{rounds:Number(form.rounds),...(Number(form.rounds)>1&&{variationPct:Number(form.variationPct)})}),...optional('ttft'),...optional('tpot'),ttftStat:form.ttftStat,tpotStat:form.tpotStat}
  const payload={sessionId,engine:'evalscope',testType:'performance',dataset:'evalscope_suite',modelConfig:config,location,...(location==='ssh'?{target}:{}),catalogVersion,suite}
  const key=JSON.stringify([payload,machine]),approved=plan?.key===key?plan:undefined
  let issue='',load
  try{load=suiteLoad(suite)}catch(e){issue=(e as Error).message}
  const disabled=busy||!!install||!ready||!catalogVersion||(direct?!address.trim():!configured)||!!issue
  async function inspect(fields:Record<string,unknown>){
    const res=await workbenchFetch('./evaluations',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({sessionId,action:'inspect_environment',location,target,...fields})})
    const data=await res.json()
    if(!res.ok)throw Error(data.error||'请检查评测机连接。')
    return data
  }
  async function discover(){
    if(pending.current)return
    pending.current=true;wait(true);warn('');review(undefined)
    try{
      const data=await inspect({serviceUrl:serviceEndpoint(address.trim())})
      const ids:string[]=data.models??[]
      setModels(ids)
      setModel(ids.length===1?ids[0]:'')
      if(!ids.length)warn('未获取模型列表，请手动填写模型 ID。')
    }catch(e){warn((e as Error).message)}
    finally{pending.current=false;wait(false)}
  }
  async function submit(start:boolean){
    if(disabled||pending.current||(start&&!approved))return
    if(direct&&!config)return discover()
    if(direct&&!validServiceModel(config))return warn('请填写服务实际模型 ID，例如 /models。')
    pending.current=true;wait(true);warn('');review(undefined)
    try{
      const res=await workbenchFetch('./evaluations',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...payload,...(start?{action:'start',confirmed:true,planId:approved!.id}:{action:'plan'})})})
      const data=await res.json()
      if(!res.ok)throw Error(data.error||'请求失败')
      if(start){
        if(!data.run?.runId)throw Error('未收到运行 ID。')
        onSubmitted?.(data.run.runId)
      }else{
        if(!data.planId||data.executes!==false||data.engine!==payload.engine||data.dataset!==payload.dataset||data.modelConfig!==config||data.catalogVersion!==catalogVersion||JSON.stringify(data.performance)!==JSON.stringify(suiteLoad(suite)))throw Error('预览和负载不一致。')
        let canPrepare=false
        if(direct){
          const check=await inspect({directModel:config,fixedInput:fixed})
          const next=check.engines?.[0]?.next
          canPrepare=check.engines?.[0]?.canPrepare===true
          if(!canPrepare&&next?.length)warn(next.join(' '))
        }
        review({id:data.planId,key,note:data.note,canPrepare})
      }
    }catch(e){warn((start?'请先核对运行记录。':'')+(e as Error).message)}
    finally{pending.current=false;wait(false);if(start)refresh()}
  }
  function field(name:keyof typeof form,label:string,hint='',text=false){
    return <label>{label}<input type={text?'text':'number'} step="any" value={form[name]} placeholder={hint} onChange={e=>set({...form,[name]:e.target.value})}/></label>
  }
  const stat=(k:'ttftStat'|'tpotStat')=><label>统计口径<select value={form[k]} onChange={e=>set({...form,[k]:e.target.value})}>{stats.map(x=><option key={x} value={x}>{x.toUpperCase()}</option>)}</select></label>
  const criteria=<div className="suite-fields">{field("ttft","TTFT 上限 ms","不限")}{stat("ttftStat")}{field("tpot","TPOT 上限 ms/token","不限")}{stat("tpotStat")}</div>
  return <form className="eval-form suite" onChange={()=>{review(undefined);warn('')}} onSubmit={e=>{e.preventDefault();void submit(false)}}>
    <fieldset disabled={busy||!!install}>
      <div className="perf-mode-picker">{goals.map(([id,name,desc])=><button key={id} type="button" className="perf-mode-card" aria-pressed={strategy===id} onClick={()=>{goal(id);review(undefined);warn('')}}><strong>{name}</strong><span>{desc}</span></button>)}</div>
      {direct&&<>
        <h4>待测服务</h4>
        <div className="suite-fields">
          <label>服务地址<input type="url" value={address} placeholder="http://192.168.1.10:8000" onChange={e=>{setAddress(e.target.value);setModels([]);setModel('')}}/></label>
          <label>模型 ID<input list="service-models" value={model} placeholder="可自动识别或手动填写" onChange={e=>setModel(e.target.value)}/></label>
          <datalist id="service-models">{models.map(id=><option key={id} value={id}/>)}</datalist>
          <button type="button" className="secondary-button" disabled={!target||!address.trim()} onClick={()=>void discover()}>识别模型</button>
        </div>
        <small>{models.length>1?'发现多个模型，请选择本次测试的模型。':'支持无鉴权的 OpenAI 兼容服务和 ModelArts。识别模型不发推理请求。'}</small>
      </>}
      <h4>数据与缓存</h4>
      <div className="suite-fields">
        <label>数据来源<select value={source} onChange={e=>{choose(e.target.value);group('natural')}}>{Object.entries(sources).map(([id,title])=><option key={id} value={id}>{title}</option>)}</select></label>
        <label>输入场景<select value={scenario} disabled={source==='repeat'||source==='aime'} onChange={e=>group(e.target.value)}>{Object.entries(scenarios).map(([id,title])=><option key={id} value={id}>{title}</option>)}</select></label>
        {fixed&&<>{field('lengths','输入 token（可逗号分隔）','4096,8192',true)}{field('weights','对应占比 %','60,40',true)}</>}
        {multi&&field('prefixes','前缀数量')}{fixed&&scenario!=='none'&&field('share','目标共享比例 %')}
        {field('output',exact?'目标输出 token':'输出上限 token')}
        <label>结束条件<select value={Number(exact)} onChange={e=>force(e.target.value==='1')}><option value="0">自然结束</option><option value="1">指定长度并核验</option></select></label>
        <label>思考模式<select value={Number(thinking)} onChange={e=>think(e.target.value==='1')}><option value="0">请求关闭</option><option value="1">请求开启</option></select></label>
      </div>
      <small>{source==='repeat'?'重复输入可能命中缓存，仅用于诊断。':source==='aime'?'锁定版 AIME 共 30 题，预热也占用题目。':(source==='gsm8k'?'gsm8k.jsonl · question 字段':'prompts.jsonl · prompt 字段')+(fixed?' · 需要本地分词器和聊天模板。混长按最短输入规划共享前缀。':' · 每次请求使用不同题面。')}</small>
      <h4>并发与预算</h4>
      <div className="suite-fields">
        {strategy==='fixed'?field('fixed','并发数'):field('levels','递增档位','4,8,16',true)}
        {field('count','每组正式请求','当前并发 × 4')}{field('warmup','每组预热','默认等于当前档并发')}
        {strategy==='sla'&&field('rounds','边界总轮数（含首轮）')}
        {strategy==='sla'&&Number(form.rounds)>1&&field('variationPct','复测波动须小于（%）')}
      </div>
      {strategy==="sla"?<><h4>SLA 判据 · 至少填写一项</h4>{criteria}</>:<ExecutionDetails title={"SLA 判据 · "+([form.ttft&&"TTFT ≤ "+form.ttft+" ms",form.tpot&&"TPOT ≤ "+form.tpot+" ms/token"].filter(Boolean).join("，")||"可选")}>{criteria}</ExecutionDetails>}
      <ExecutionDetails title="高级设置 · 卡数、超时与随机种子"><p>单档并发 1–{suiteLimits.maxConcurrency}，每组正式请求最多 {suiteLimits.maxCount} 条，预热最多 {suiteLimits.maxWarmup} 条。</p><div className="suite-fields">{field('cards','推理总卡数','可选')}{field('decodeCards','PD 分离 D 卡数','混部留空')}{field('timeout','单请求超时（秒）')}{field('seed','种子')}</div></ExecutionDetails>
    </fieldset>
    {(largeBudget||issue.includes('largeBudget'))&&<label><input type="checkbox" checked={largeBudget} disabled={busy} onChange={e=>allowLarge(e.target.checked)}/>允许预览超过 536870912 token 的预算，执行前仍需确认</label>}
    {issue?<p role="status">{issue}</p>:load&&<>
      <p>各档每组正式请求 {load.counts.join(' / ')} 条。最多 {load.total} 次请求，含 {load.preheat} 次预热。失败即停，独立计量。</p>
      {!fixed&&source!=='repeat'&&!(direct&&source==='gsm8k'&&load.total<=256)&&<p>自然长度需至少 {load.total} 条不重复题面，含预热和复测。</p>}
      {load.concurrency>=512&&<p>高并发测试前请核对评测机的文件描述符、内存、网络和服务连接上限。请求超时可在高级设置调整。</p>}
    </>}
    {install&&<p role="status">正在准备评测环境，完成后可重新预览。</p>}
    {notice&&!approved&&<p role="status">{notice}</p>}
    {!approved&&<button disabled={disabled||direct&&!config} className="secondary-button">预览测试计划</button>}
    {approved&&<div className="suite-review"><strong>{machine} · {config}</strong><p>{approved.note}</p>
      <button type="button" className="secondary-button" onClick={()=>review(undefined)}>取消</button>
      {approved.canPrepare?<div>
        <p>评测机缺少运行环境。安装会联网下载依赖，新建独立环境，不修改系统 Python，也不会开始压测。</p>
        {evaluator?.maintenance?<button type="button" className="primary-button" disabled={disabled} onClick={()=>void prepare()}>确认准备环境</button>
          :<p>如需安装，请在页首「评测机」为此机器开启运维。</p>}
      </div>:<button type="button" className="primary-button" disabled={disabled} onClick={()=>void submit(true)}>确认执行</button>}</div>}
    {error&&<p role="alert" className="eval-error">{error}</p>}
  </form>
}
