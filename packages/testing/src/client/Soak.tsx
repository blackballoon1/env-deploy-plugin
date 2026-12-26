import {ExecutionDetails} from './ExecutionDetails'
import {useEffect,useState} from 'react'
import {ResourceTrends,type Point} from '../../../shared/ResourceTrends'
import {replaySuite} from '../../dsh/domain/evalscope-suite.js'
import type {Run} from './TestingPanel'
import {workbenchFetch} from './workbench-fetch'
import {makeXlsx} from './delivery-xlsx'
import {soakReport} from './soak-report'
import {taskCode} from './task-label'
import './soak-list.css'

const states:Record<string,string>={checking:'检查节点',running:'打流中',stopping:'等待停流回执',unknown:'跟踪中断，远端状态待核实',
  stopped:'已停止',completed:'已到时',low_disk:'磁盘空间不足',missing_data:'未找到合规样本',missing_evalscope:'未找到 EvalScope 1.16.0',
  unhealthy:'健康预检失败',evalscope_error:'打流进程异常',missing_summary:'轮次汇总缺失',no_success:'整轮无成功请求',
  incomplete_round:'轮次请求数不符',worker_error:'执行器异常',preflight_failed:'节点预检失败，未打流'}
const initial={target:'',url:'',health:'',model:'',file:'prompts.jsonl',parallel:512,number:1000000,output:1024,seconds:3600,
  interval:30,stall:180,reserve:10,rise:10,degrade:50,failures:3,ignoreEos:false}
const numbers={parallel:'固定并发',number:'每轮请求数',output:'输出 token 上限',seconds:'持续秒数（0 手动停止）',
  interval:'采样周期（秒）'}
const thresholds={stall:'无进展告警（秒）',reserve:'磁盘保留（GiB）',rise:'内存 / 显存增长（百分点）',degrade:'性能变化阈值（%）',failures:'连续探测失败次数'}
type Machine={target:string;hostname?:string}
type Config=typeof initial&{nodes:(Machine&{role:string})[];load:Machine}
type Plan={config:Config;planId:string}
export type Job={id:string;created:number;status:string;config:Config;model:string;round?:number;completed:number;failed:number;
  ended?:number;last?:number;alertCount:number;alerts:{name:string;at:number;text:string}[]}
type JobSummary=Pick<Job,'id'|'created'|'status'|'model'|'completed'|'failed'|'alertCount'>&Pick<Config,'parallel'|'output'|'seconds'|'file'>
type ResponseData={jobs:JobSummary[];job?:Job;history:Record<string,Point[]>}
const identity=(j:JobSummary)=>`${taskCode(j.id)} · ${j.model} · ${j.parallel} 并发 · 输出上限 ${j.output} · ${j.seconds?j.seconds+' 秒':'手动停止'} · ${j.file}`
function highest(r:Run){
  if(r.status!=='completed')return null
  if(r.rampResult)return r.rampResult.highestPassingConcurrency
  try{return r.performance?.suite&&r.suiteResult?replaySuite(r.performance,r.suiteResult.rows).highest:null}
  catch{return null}
}
const time=(at:number)=>new Date(at).toLocaleString('zh-CN')
function details(c:Config){
  return <p>{c.load.target} → {c.url} · {c.model} · {c.parallel} 并发 × 每轮 {c.number.toLocaleString()} 请求 ·
    {c.seconds?c.seconds+' 秒':'持续至手动停止'} · 输出上限 {c.output} · {c.file} · 每 {c.interval} 秒采样 ·
    监控 {c.nodes.map(n=>n.role+' '+n.target).join('、')} · 健康检查 {c.health}</p>
}

export function Soak({sessionId,machines,runs,mode}:{sessionId:string;machines:Machine[];runs:Run[];mode:string}){
  const targets=machines.map(m=>m.target)
  const [config,set]=useState(initial),[roles,assign]=useState<Record<string,string>>({})
  const [plan,preview]=useState<Plan>(),[error,fail]=useState(''),[busy,lock]=useState(false)
  const [hours,range]=useState(0),[id,select]=useState(''),[tick,refresh]=useState(0)
  const [data,show]=useState<ResponseData>(),[offline,network]=useState('')
  const [query,search]=useState('')
  const edit=mode==='stability',listing=!edit&&!id
  const job=id&&data?.job?.id!==id?undefined:data?.job
  const [exporting,setExporting]=useState(false)
  async function download(id:string){
    setExporting(true);fail('')
    try{
      const snapshot:ResponseData=await call({action:'status',id,hours:0})
      const current=snapshot.job
      if(!current||current.id!==id)throw Error('找不到所选长稳记录')
      const bytes=makeXlsx(soakReport(current,snapshot.history,states[current.status]??current.status))
      const url=URL.createObjectURL(new Blob([new Uint8Array(bytes)],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}))
      try{
        const link=document.createElement('a')
        link.href=url
        link.download='高并发长稳报告-'+new Date(current.created).toISOString().replaceAll(':','-')+'.xlsx'
        link.click()
      }finally{window.setTimeout(()=>URL.revokeObjectURL(url),30000)}
    }catch(e){fail('长稳报告导出失败，请重试。'+String(e))}
    finally{setExporting(false)}
  }
  // Old jobs only stored opaque SSH target IDs. Match those against this session.
  const hosts=new Map(machines.map(m=>[m.target,m.hostname]))
  const labels=new Map<string,string>()
  if(job){
    const {nodes,load}=job.config
    for(const [index,m] of [...nodes,{...load,role:'打流机'}].entries()){
      const host=m.hostname||hosts.get(m.target)||m.role+' 节点 '+(index+1)
      labels.set(m.role+' · '+m.target,host)
    }
  }
  async function call(operation:object,signal?:AbortSignal){
    const response=await workbenchFetch('./test-machines?'+new URLSearchParams({sessionId}),{
      method:'POST',headers:{'content-type':'application/json'},signal,
      body:JSON.stringify({sessionId,action:'soak',operation})})
    const result=await response.json()
    if(!response.ok)throw Error(result.error||'长稳操作失败')
    return result
  }
  useEffect(()=>{
    const controller=new AbortController()
    let timer:number
    async function load(){
      try{
        const result=await call({action:'status',id,hours,compact:listing},controller.signal)
        if(!controller.signal.aborted){show(result);network('')}
      }catch(e){if(!controller.signal.aborted)network(String(e))}
      if(!controller.signal.aborted)timer=window.setTimeout(load,10000)
    }
    void load()
    return ()=>{controller.abort();clearTimeout(timer)}
  },[sessionId,id,hours,tick,listing])
  async function act(action:string){
    lock(true);fail('')
    try{
      const nodes=targets.filter(target=>roles[target]).map(target=>({target,role:roles[target]}))
      const result=await call(action==='plan'?{action,config:{...config,nodes}}:
        action==='start'?{action,planId:plan?.planId,confirmed:true}:{action,id:job?.id,confirmed:true})
      if(action==='plan')preview(result)
      else{preview(undefined);select(result.id);refresh(t=>t+1)}
    }catch(e){fail(String(e))}finally{lock(false)}
  }
  const choices=edit?runs.map(r=>({r,c:highest(r)})).filter(x=>x.c):[]
  const trends=job&&data&&<ResourceTrends key={job.id} history={data.history} labels={labels} hours={hours} setHours={range}/>
  if(listing){
    const jobs=data?.jobs??[]
    if(!jobs.length&&!offline)return null
    const visible=jobs.filter(j=>[identity(j),j.id,time(j.created),states[j.status]].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
    return <section className="surface soak-panel">
      <div className="soak-bar"><h2>高并发打流 · {jobs.length} 个任务</h2>
        <input type="search" aria-label="搜索打流任务" placeholder="模型、并发、样本或编号" value={query} onChange={e=>search(e.target.value)}/>
      </div>
      {offline&&<p role="alert">{offline}</p>}
      <div className="soak-list">{visible.map(j=><button key={j.id} type="button" onClick={()=>{show(undefined);select(j.id);range(0);fail('')}}>
        <span><strong>{identity(j)}</strong><small>{time(j.created)} · 已完成 {j.completed.toLocaleString()} · 失败 {j.failed} · 告警 {j.alertCount}</small></span>
        <b data-alert={j.failed>0||j.alertCount>0||!['completed','stopped','running','checking','stopping'].includes(j.status)}>{states[j.status]}</b><span>{mode==='reports'?'查看报告':'查看任务'} ›</span>
      </button>)}</div>
      {!visible.length&&<p>没有匹配的打流任务</p>}
    </section>
  }
  return <section className="surface soak-panel">
    <h2>裸机高并发长稳{mode==='reports'?'报告':''}</h2>
    {!edit&&<button className="text-button" onClick={()=>select('')}>返回打流任务列表</button>}
    {id&&!job&&!offline&&<p role="status">正在读取打流任务…</p>}
    {edit&&<details open={!job||undefined}><summary>配置 EvalScope 循环打流</summary>
      <ExecutionDetails title="节点与样本准备"><p>在「评测机」登记打流机、全部 P / D 或混部节点和网关。样本放在打流机 EvalScope 工作目录的 soak-data 下，循环复用，不控制命中率。</p></ExecutionDetails>
      <fieldset disabled={busy||!!plan} style={{border:0,padding:0,minWidth:0}}>
      {choices.length>0&&<label>复用摸高结果 <select value="" onChange={e=>{
        const item=choices.find(x=>x.r.runId===e.target.value)
        if(!item)return
        const {r,c}=item,s=r.performance?.suite
        set({...config,parallel:Number(c),model:r.modelConfig,url:String(s?.serviceUrl??''),health:'',
          output:Number(s?.output??r.performance?.outputTokens??config.output),target:r.target??''})
      }}><option value="">选择已通过的最高档</option>{choices.map(({r,c})=><option key={r.runId} value={r.runId}>{r.modelConfig} · {c} 并发 · {time(Date.parse(r.createdAt))}</option>)}</select></label>}
      <div className="soak-fields"><label>打流机<select value={config.target} onChange={e=>set({...config,target:e.target.value})}>
        <option value="">选择评测机</option>{targets.map(t=><option key={t}>{t}</option>)}</select></label>
        {Object.entries({url:'服务地址',model:'服务模型 ID',health:'健康地址（默认同源 /health）',file:'样本文件名（.jsonl）'}).map(([k,label])=>
          <label key={k}>{label}<input value={String(config[k as keyof typeof initial])} onChange={e=>set({...config,[k]:e.target.value})}/></label>)}
        {Object.entries(numbers).map(([k,label])=><label key={k}>{label}<input type="number" min="0" value={Number(config[k as keyof typeof numbers])} onChange={e=>set({...config,[k]:Number(e.target.value)})}/></label>)}
      </div>
      <ExecutionDetails title={"告警与磁盘保护 · 保留 "+config.reserve+" GiB"+(Object.keys(thresholds).some(k=>config[k as keyof typeof thresholds]!==initial[k as keyof typeof thresholds])?" · 已修改":"")}>
        <div className="soak-fields">{Object.entries(thresholds).map(([k,label])=><label key={k}>{label}<input type="number" min="0" value={config[k as keyof typeof thresholds]} onChange={e=>set({...config,[k]:Number(e.target.value)})}/></label>)}</div>
      </ExecutionDetails>
      <label><input type="checkbox" checked={config.ignoreEos} onChange={e=>set({...config,ignoreEos:e.target.checked})}/> 服务支持时忽略 EOS</label>
      <h3>逐机选择监控角色</h3><div className="soak-fields">{targets.map(t=><label key={t}>{t}
        <select value={roles[t]??''} onChange={e=>assign({...roles,[t]:e.target.value})}><option value="">不参与服务监控</option>
        {['P','D','混部','网关'].map(r=><option key={r}>{r}</option>)}</select></label>)}</div>
      <button type="button" className="primary-button" disabled={!targets.length} onClick={()=>act('plan')}>预览长稳计划</button>
      </fieldset>
      {plan&&<div>{details(plan.config)}<p>启动后会持续发送真实请求。请核对已覆盖全部节点、样本长度与磁盘预算。关闭页面不会停止打流。</p>
        <div className="soak-bar"><button className="secondary-button" disabled={busy} onClick={()=>preview(undefined)}>返回修改</button>
        <button className="primary-button" disabled={busy} onClick={()=>act('start')}>确认开始打流</button></div></div>}
    </details>}
    {(error||offline)&&<p role="alert" className="eval-error">{error||offline}</p>}
    {job&&data&&<><div className="soak-bar"><select aria-label="长稳记录" value={job.id} onChange={e=>{select(e.target.value);range(0);fail('')}}>
      {data.jobs.map(j=><option key={j.id} value={j.id}>{identity(j)} · {time(j.created)} · {states[j.status]}</option>)}</select>
      {job.status==='unknown'&&<button className="secondary-button" disabled={busy} onClick={()=>act('attach')}>恢复跟踪</button>}
      {['checking','running'].includes(job.status)&&<button className="secondary-button" disabled={busy||!!offline} onClick={()=>{if(window.confirm('停止本次打流？服务端可能仍有在途请求。'))void act('stop')}}>停止打流</button>}
      <button className="text-button" onClick={()=>refresh(t=>t+1)}>刷新</button>
      <button type="button" className="secondary-button" disabled={exporting} onClick={()=>void download(job.id)}>{exporting?'正在生成报告…':'导出长稳 Excel 报告'}</button></div>
      {edit?<ExecutionDetails title="本次打流配置">{details(job.config)}</ExecutionDetails>:details(job.config)}
      <b>{states[job.status]} · {Math.floor(((job.ended??Date.now())-job.created)/1000)} 秒 · 第 {job.round??0} 轮 · 已完成 {job.completed.toLocaleString()} · 失败 {job.failed} · 成功率 {job.completed?((1-job.failed/job.completed)*100).toFixed(2)+'%':'—'} · 异常采样 {job.alertCount}</b>
      <p>任务 {job.id} {job.last&&' · 进度更新于 '+time(job.last)}</p>
      {job.status==='running'&&Date.now()-(job.last??job.created)>Math.max(60000,job.config.interval*2500)&&<p role="alert">打流进度已过期，请检查跟踪通道。</p>}
      {!!job.alerts.length&&<details className="soak-warning"><summary>最近异常 · {job.alerts[0].text}</summary>{job.alerts.map((a,i)=><p key={i}>{time(a.at)} · {a.name} · {a.text}</p>)}</details>}
      {edit?<ExecutionDetails title="资源与服务趋势">{trends}</ExecutionDetails>:trends}
    </>}
  </section>
}
