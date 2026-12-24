import {mixedPlan} from './domain/batch-loads.js'
import {createHash,randomUUID} from 'node:crypto'
import {mkdir,readFile,readdir,rename,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {planCases} from './case-coverage.js'

const fields=['action','engine','testType','datasets','loads','modelConfig','location','target','catalogVersion']
const actions={batch_plan:fields,batch_start:[...fields,'confirmed','planId'],batch_list:['action'],batch_stop:['action','batchId','confirmed']}
const activeStatus=status=>status==='running'||status==='stopping'
const interrupted='Host 跟踪中断，不会自动重跑。请核对已提交任务的运行记录。'
function finish(batch,status,error){
  batch.status=status
  batch.finishedAt=new Date().toISOString()
  if(error)batch.error=error
  for(const item of batch.items){
    if(item.status==='queued')item.status='skipped'
    if(item.status==='running')item.status=status==='interrupted'?'interrupted':'failed'
  }
  return batch
}

// Separate from the run store: a queue journal is not case evidence.
// Reading a previous Host's journal never schedules a task.
export function createAccuracyBatches({folder,signal,validatedRequest,describeModel,reserve,busy,submit,grantPreview,previews}){
  const active=new Map()
  const directory=id=>join(folder(id),'batches')
  function journal(id,batch){
    const dir=directory(id),file=join(dir,batch.batchId+'.json')
    let writes=Promise.resolve()
    return ()=>{
      const snapshot=JSON.stringify(batch)
      // A stop and a worker completion can race. Write in mutation order.
      writes=writes.then(async()=>{
        await mkdir(dir,{recursive:true,mode:0o700})
        const tmp=join(dir,randomUUID()+'.tmp')
        await writeFile(tmp,snapshot,{flag:'wx',mode:0o600})
        await rename(tmp,file)
      })
      return writes
    }
  }
  async function list(id){
    // Hold the live row while reading: a concurrent terminal rename may finish
    // after we read a running snapshot but before we look in active again.
    const live=new Set([active.get(id)])
    let names
    try{names=await readdir(directory(id))}catch(e){if(e.code!=='ENOENT')throw e;names=[]}
    const rows=new Map()
    live.add(active.get(id))
    for(const name of names.filter(n=>/^[a-f0-9-]{36}\.json$/.test(n))){
      if([...live].some(entry=>entry&&name===entry.batch.batchId+'.json'))continue
      const row=JSON.parse(await readFile(join(directory(id),name),'utf8'))
      if(row.batchId+'.json'!==name)throw Error('批次记录不匹配。')
      if(activeStatus(row.status))finish(row,'interrupted',interrupted)
      rows.set(row.batchId,row)
    }
    live.add(active.get(id))
    for(const entry of live){
      if(!entry)continue
      // Do not advertise a terminal state until it is durably recorded.
      if(entry.finalWrite)await entry.finalWrite
      rows.set(entry.batch.batchId,structuredClone(entry.batch))
    }
    return {batches:[...rows.values()].sort((a,b)=>b.createdAt.localeCompare(a.createdAt))}
  }
  function preview(id,input,opts){
    const {datasets,modelConfig,location,target,catalogVersion}=input
    const mixed=Object.hasOwn(input,'loads')
    if(mixed&&['datasets','testType','engine'].some(k=>Object.hasOwn(input,k)))throw Error('混合批次须单独传 loads。')
    if((input.engine!==undefined&&input.engine!=='aisbench')||(input.testType!==undefined&&input.testType!=='accuracy'))throw Error('批量仅支持 AISBench 精度测试。')
    if(!mixed&&(!Array.isArray(datasets)||!datasets.length||datasets.length>8||new Set(datasets).size!==datasets.length))throw Error('请选择 1–8 个不同的精度数据集。')
    if(!catalogVersion||catalogVersion!==opts.catalog?.version||!opts.projectKey)throw Error('请重新核对当前项目与用例清单。')
    if(location==='local'&&'target' in input)throw Error('本地评测不接受 SSH 目标。')
    const scope={modelConfig,location,...(location==='ssh'?{target}:{}),catalogVersion}
    const mixedPreview=mixed?mixedPlan(input.loads,scope,opts.catalog,request=>validatedRequest(id,request,opts),dataset=>planCases(opts.catalog,dataset,modelConfig)):undefined
    const items=mixedPreview?.items??Array.from(datasets,dataset=>{
      validatedRequest(id,{...scope,dataset},opts)
      return {dataset,cases:planCases(opts.catalog,dataset,modelConfig)}
    })
    const machine=location==='ssh'?opts.sshTargets?.find(m=>m.target===target):undefined
    if(location==='ssh'&&!machine)throw Error('评测机已变更，请重新核对。')
    const binding={scope,items,project:opts.projectKey,source:opts.catalog.source,model:describeModel(modelConfig),
      machine:machine&&[machine.hostname,machine.username,machine.port],cwd:process.env.DSH_AISBENCH_CWD,
      fixed:items.some(i=>i.load?.performanceMode==='fixed_prefix')&&process.env.DSH_AISBENCH_FIXED_PYTHON,
      gsm8k:items.some(i=>i.dataset==='gsm8k')&&process.env.DSH_AISBENCH_GSM8K_TEST,
      scorer:items.some(i=>i.dataset==='livecodebench')&&process.env.DSH_AISBENCH_LCB_SCORER_IMAGE}
    const fingerprint=createHash('sha256').update(JSON.stringify(binding)).digest('hex')
    return {scope,items,port:machine?.port,fingerprint,budget:mixedPreview?.budget}
  }
  async function run(id,input,plan,currentOptions,entry){
    const {batch,save}=entry
    try{
      for(const item of batch.items){
        if(batch.status!=='running')break
        signal.throwIfAborted()
        const opts=await currentOptions()
        signal.throwIfAborted()
        if(batch.status!=='running')break
        if(preview(id,input,opts).fingerprint!==plan.fingerprint)throw Error('计划已变更。')
        const result=await submit(id,{...plan.scope,...(item.load??{dataset:item.dataset}),confirmed:true},opts,{
          batchId:batch.batchId,submitted(runId){Object.assign(item,{runId,status:'running'});return save()},
        })
        signal.throwIfAborted()
        if(result.runId!==item.runId||result.batchId!==batch.batchId||(result.performanceMode??result.dataset)!==item.dataset||(result.catalogVersion??result.caseCoverage?.catalogVersion)!==batch.catalogVersion)throw Error('结果绑定不匹配。')
        item.status=result.status
        if(result.status!=='completed'||result.performanceEvidence?.failed>0){
          if(result.status==='completed'){item.status='incomplete';item.error='性能请求存在失败，已停止依赖项。'}
          item.error=item.error||result.error||'结果无法核验。'
          finish(batch,'failed',`${item.dataset}：${item.error} 后续未提交。`)
          break
        }
        await save()
      }
      if(activeStatus(batch.status))finish(batch,batch.status==='stopping'?'stopped':'completed')
    }catch{
      finish(batch,signal.aborted?'interrupted':'failed',signal.aborted?interrupted:'评测环境、授权、清单或执行状态无法复核，已停止后续提交。请先核对运行记录。')
    }
    entry.finalWrite=save()
    try{await entry.finalWrite}finally{active.delete(id);entry.release()}
  }
  async function batch(id,raw,opts={}){
    signal.throwIfAborted();folder(id)
    if(!raw||typeof raw.action!=='string'||!Object.hasOwn(actions,raw.action)||Object.keys(raw).some(k=>!actions[raw.action].includes(k)))throw Error('批量请求包含未知操作或参数。')
    const input=structuredClone(raw)
    if(input.action==='batch_list')return list(id)
    if(input.action==='batch_stop'){
      const entry=active.get(id)
      if(input.confirmed!==true||!entry||entry.batch.batchId!==input.batchId||!activeStatus(entry.batch.status))throw Error('请确认停止本会话正在执行的批次。')
      entry.batch.status='stopping'
      for(const item of entry.batch.items)if(item.status==='queued')item.status='skipped'
      await entry.save()
      return {batch:structuredClone(entry.batch)}
    }
    if(active.has(id)||busy(id))throw Error('本会话已有任务，或 Host 已达并发上限。')
    const plan=preview(id,input,opts)
    if(input.action==='batch_plan')return {...plan.scope,port:plan.port,executes:false,planId:grantPreview(id,{batch:plan.fingerprint}),items:plan.items,...(plan.budget&&{budget:plan.budget})}
    const grant=previews.get(id)
    if(input.confirmed!==true||!grant||grant.planId!==input.planId||grant.until<=Date.now()||grant.key!==JSON.stringify({batch:plan.fingerprint}))throw Error('请重新预览并明确确认相同的测试批次。')
    if(typeof opts.currentOptions!=='function')throw Error('当前环境无法复核评测授权。')
    previews.delete(id)
    const batch={...plan.scope,...(plan.port!==undefined&&{port:plan.port}),batchId:randomUUID(),createdAt:new Date().toISOString(),status:'running',...(plan.budget&&{mode:'mixed',budget:plan.budget}),items:plan.items.map(({dataset,load,cases})=>({dataset,caseIds:cases.map(c=>c.id),...(load&&{load}),status:'queued'}))}
    const entry={batch,save:journal(id,batch),release:reserve(plan.scope,opts)}
    active.set(id,entry)
    try{await entry.save()}catch(e){active.delete(id);entry.release();throw e}
    void run(id,input,plan,opts.currentOptions,entry).catch(()=>{/* Failed writes leave a non-resumable journal. */})
    return {batch:structuredClone(batch)}
  }
  return {batch,has:id=>active.has(id)}
}
