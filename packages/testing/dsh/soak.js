import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {workerFiles} from './domain/evaluation-engines.js'
import {soakConfig,serviceAlerts} from './domain/soak.js'
import {nodePoint,checkTrend} from '../dist/host/node-metrics.js'

const active=new Set(['checking','running','stopping','unknown'])
const terminal=['completed','stopped','low_disk','missing_data','missing_evalscope','unhealthy',
  'evalscope_error','missing_summary','no_success','incomplete_round','worker_error']
const key=node=>node.role+' · '+node.target

// Read only bounded JSON lines from the bundled worker. Never publish SSH stderr.
function consume(handle,receive){
  return new Promise((resolve,reject)=>{
    let buffer='',error
    handle.stderr.resume()
    handle.on('error',reject)
    handle.stdout.setEncoding('utf8').on('data',chunk=>{
      if(error)return
      try{
        buffer+=chunk
        let pos
        while((pos=buffer.indexOf('\n'))>=0){
          if(pos>262144)throw Error()
          receive(JSON.parse(buffer.slice(0,pos)))
          buffer=buffer.slice(pos+1)
        }
        if(buffer.length>262144)throw Error()
      }catch(e){error=e;handle.kill()}
    })
    handle.once('close',code=>code===0&&!error&&!buffer?resolve():reject(Error('未收到完整的 Worker 回执。')))
  })
}

export function createSoak({store,evaluator,now=Date.now,evaluationBusy=()=>false}){
  const plans=new Map(),live=new Map()
  let disposed=false
  const script=readFile(workerFiles.soak,'utf8')
  function save(ctx){if(!disposed)store.save(ctx.session,ctx.job)}
  function add(ctx,name,point){
    if(disposed)return
    store.add(ctx.job.id,name,point)
    if(point.alerts.length){
      ctx.job.alertCount+=point.alerts.length
      ctx.job.alerts=[{at:point.at,name,text:point.alerts.join('、')},...ctx.job.alerts].slice(0,100)
    }
  }
  async function worker(ctx,node,payload,receive,tracking){
    const signal=tracking?ctx.abort.signal:AbortSignal.any([ctx.abort.signal,AbortSignal.timeout(22000)])
    const handle=await evaluator.run(node.target,await script,payload,{sessionId:ctx.session,kind:'soak',
      port:node.port,bindingId:node.bindingId,signal,tracking})
    await consume(handle,receive)
  }
  async function sample(ctx,node){
    const name=key(node),accelerator=['P','D','混部'].includes(node.role)
    let raw
    try{
      await worker(ctx,node,{action:'sample',accelerator},row=>{raw=row.raw})
      if(typeof raw!=='string')throw Error()
      const {counter,point}=nodePoint(raw,ctx.counters.get(name),now())
      ctx.counters.set(name,counter)
      if(!counter.total||point.ram==null||accelerator&&!point.devices.length)point.alerts.push('资源采集不完整')
      checkTrend(point,ctx.first.get(name),ctx.job.config.rise)
      if(!ctx.first.has(name))ctx.first.set(name,point)
      if(!ctx.abort.signal.aborted)add(ctx,name,point)
      return !point.alerts.length
    }catch{
      if(!ctx.abort.signal.aborted)add(ctx,name,{at:now(),alerts:['节点失联或采样失败']})
      return false
    }
  }
  async function poll(ctx,node){
    if(ctx.abort.signal.aborted)return
    const started=now()
    await sample(ctx,node)
    if(ctx.abort.signal.aborted)return
    save(ctx)
    const timer=setTimeout(()=>poll(ctx,node).catch(()=>{}),Math.max(1000,started+ctx.job.config.interval*1000-now()))
    ctx.timers.set(node,timer)
  }
  function release(ctx){
    ctx.abort.abort()
    for(const timer of ctx.timers.values())clearTimeout(timer)
    live.delete(ctx.job.id)
  }
  function finish(ctx,status){
    Object.assign(ctx.job,{status,ended:now()})
    save(ctx)
    release(ctx)
  }
  async function execute(ctx,tracking){
    const {job}=ctx,{config}=job
    let seq=0,end
    try{
      if(tracking==='start'){
        const checks=await Promise.all(ctx.nodes.map(n=>sample(ctx,n)))
        if(ctx.abort.signal.aborted)return
        if(checks.includes(false))return finish(ctx,'preflight_failed')
        job.status='running'
        save(ctx)
      }
      for(const node of ctx.nodes){
        // Never start a second sampler for the same node during reattachment.
        const delay=tracking==='start'?config.interval*1000:0
        ctx.timers.set(node,setTimeout(()=>poll(ctx,node).catch(()=>{}),delay))
      }
      await worker(ctx,config.load,job.payload,event=>{
        if(ctx.abort.signal.aborted||++seq<=job.seq)return
        if(!Number.isSafeInteger(event.at))throw Error()
        job.seq=seq
        if(terminal.includes(event.end)){end=event.end;return}
        if(!Number.isSafeInteger(event.completed)||!Number.isSafeInteger(event.failed))throw Error()
        const alerts=serviceAlerts(event,ctx.health,config)
        if(!event.finishedRound)add(ctx,'服务',{...event,alerts})
        Object.assign(job,{round:event.round,completed:event.completed,failed:event.failed,last:event.at})
        save(ctx)
      },tracking)
      if(!end)throw Error()
      finish(ctx,end)
    }catch{
      if(ctx.abort.signal.aborted)return
      job.status='unknown'
      save(ctx)
      release(ctx)
    }
  }
  function launch(session,job,tracking){
    const {nodes,load}=job.config
    const ctx={session,job,abort:new AbortController(),counters:new Map(),first:new Map(),
      health:{},timers:new Map(),nodes:nodes.some(n=>n.target===load.target)?nodes:[...nodes,{...load,role:'打流机'}]}
    live.set(job.id,ctx)
    save(ctx)
    void execute(ctx,tracking)
  }
  function summary(job){
    const {payload,seq,...view}=job
    if(active.has(job.status)&&!live.has(job.id))view.status='unknown'
    return view
  }
  async function action(session,input){
    if(disposed||!session)throw Error('需要当前 POC 会话。')
    const targets=evaluator.targets.get(session)
    if(input.action==='plan'){
      const config=soakConfig(input.config,targets),planId=randomUUID()
      plans.set(session,{config,planId,expires:now()+600000})
      return {config,planId}
    }
    const jobs=store.jobs(session)
    // No remote load has been submitted while the host was still preflighting.
    for(const job of jobs)if(job.status==='checking'&&!live.has(job.id)){
      job.status='preflight_failed'
      job.ended=now()
      store.save(session,job)
    }
    if(input.action==='start'){
      const plan=plans.get(session)
      if(!plan||plan.planId!==input.planId||input.confirmed!==true||now()>plan.expires)throw Error('请重新预览并确认长稳负载。')
      if(evaluationBusy(session))throw Error('本会话已有评测任务，请等待完成。')
      if(jobs.some(j=>active.has(j.status)))throw Error('已有长稳任务运行或状态待核实。')
      const {config}=plan
      for(const node of [...config.nodes,config.load]){
        if(!targets.some(t=>t.target===node.target&&t.bindingId===node.bindingId))throw Error('机器绑定已变更，请重新预览。')
      }
      plans.delete(session)
      const id=randomUUID(),{nodes,load,...params}=config
      const job={id,created:now(),config,status:'checking',seq:0,completed:0,failed:0,alertCount:0,alerts:[],
        payload:{...params,id,action:'load',cwd:process.env.DSH_EVALSCOPE_CWD||'',python:process.env.DSH_EVALSCOPE_PYTHON||''}}
      launch(session,job,'start')
      return summary(job)
    }
    const job=input.id?jobs.find(j=>j.id===input.id):jobs[0]
    if(input.id&&!job)throw Error('当前会话找不到长稳任务。')
    if(input.action==='status'){
      const summaries=jobs.map(j=>({id:j.id,model:j.config.model,created:j.created,status:summary(j).status,
        parallel:j.config.parallel,output:j.config.output,seconds:j.config.seconds,file:j.config.file,
        completed:j.completed,failed:j.failed,alertCount:j.alertCount}))
      if(input.listOnly===true)return {jobs:summaries}
      const history={}
      if(job){
        const hours=[1,6,24].includes(input.hours)?input.hours:0
        const {nodes,load}=job.config
        for(const name of ['服务',...nodes.map(key),'打流机 · '+load.target]){
          const rows=store.history(job.id,name,hours,input.compact?1:Math.min(600,Math.floor(4800/(nodes.length+2))))
          if(rows.length)history[name]=rows
        }
      }
      return {jobs:summaries,job:job&&summary(job),history}
    }
    if(!job||!input.id||!active.has(job.status))throw Error('请选择活动任务。')
    if(input.action==='attach'&&!live.has(job.id)){
      for(const node of [job.config.load,...job.config.nodes]){
        const target=targets.find(t=>t.target===node.target&&t.port===node.port)
        if(!target)throw Error('请重新登记全部原目标。')
        node.bindingId=target.bindingId
      }
      job.status='running'
      launch(session,job,'attach')
      return summary(job)
    }
    const ctx=live.get(job.id)
    if(input.action!=='stop'||input.confirmed!==true||!ctx)throw Error('请先恢复跟踪并确认停止。')
    if(ctx.job.status==='checking')finish(ctx,'stopped')
    else{
      if(ctx.job.status!=='running')throw Error('正在停止，请核对回执。')
      const {target,port,bindingId}=job.config.load
      if(!targets.some(t=>t.bindingId===bindingId&&t.target===target))throw Error('打流机绑定已变更。')
      ctx.job.status='stopping'
      save(ctx)
      try{await evaluator.requestStabilityStop(session,target,{runId:job.id,port,signal:AbortSignal.timeout(15000)})}
      catch{
        if(!ctx.abort.signal.aborted){
          ctx.job.status='unknown'
          save(ctx)
          release(ctx)
        }
        throw Error('停止回执未知，请恢复跟踪核实远端状态。')
      }
    }
    return summary(ctx.job)
  }
  return {action,busy:session=>Array.from(live.values()).some(ctx=>ctx.session===session),
    dispose(){disposed=true;for(const ctx of live.values())release(ctx);plans.clear();store.close()}}
}
