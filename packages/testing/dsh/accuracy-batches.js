import {mixedPlan} from './domain/batch-loads.js'
import {evalscopePlan,verifyReuse} from './domain/evalscope-batches.js'
import {createHash,randomUUID} from 'node:crypto'
import {mkdir,readFile,readdir,rename,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {planCases} from './case-coverage.js'

const fields=['action','engine','testType','datasets','loads','suites','modelConfig','location','target','catalogVersion']
const actions={batch_plan:fields,batch_start:[...fields,'confirmed','planId'],batch_list:['action'],batch_stop:['action','batchId','confirmed']}
const activeStatus=status=>status==='running'||status==='stopping'||status==='queued'
// A tool may reorder JSON keys, but array order is part of the grant.
function sortedKeys(key,value){
  if(!value||typeof value!=='object'||Array.isArray(value))return value
  return Object.fromEntries(Object.keys(value).sort().map(k=>[k,value[k]]))
}
// The tool transport requires a JSON tree, not shared object references.
const publicTree=value=>JSON.parse(JSON.stringify(value))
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
export function createAccuracyBatches({folder,signal,validatedRequest,describeModel,reserve,busy,submit,grantPreview,previews,getRun}){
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
      if([...live].some(entry=>entry?.batches.some(b=>name===b.batchId+'.json')))continue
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
      for(const batch of entry.batches)rows.set(batch.batchId,structuredClone(batch))
    }
    return publicTree({batches:[...rows.values()].sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||(a.scenarioIndex??0)-(b.scenarioIndex??0))})
  }
  function preview(id,input,opts){
    const {datasets,modelConfig,location,target,catalogVersion}=input
    const mixed=Object.hasOwn(input,'loads'),suites=Object.hasOwn(input,'suites')
    if(suites&&['loads','datasets','testType','engine'].some(k=>Object.hasOwn(input,k)))throw Error('EvalScope 批次须单独传 suites。')
    if(mixed&&['datasets','testType','engine'].some(k=>Object.hasOwn(input,k)))throw Error('混合批次须单独传 loads。')
    if((input.engine!==undefined&&input.engine!=='aisbench')||(input.testType!==undefined&&input.testType!=='accuracy'))throw Error('批量仅支持 AISBench 精度测试。')
    if(!mixed&&!suites&&(!Array.isArray(datasets)||!datasets.length||datasets.length>8||new Set(datasets).size!==datasets.length))throw Error('请选择 1–8 个不同的精度数据集。')
    if(!catalogVersion||catalogVersion!==opts.catalog?.version||!opts.projectKey)throw Error('请重新核对当前项目与用例清单。')
    if(location==='local'&&'target' in input)throw Error('本地评测不接受 SSH 目标。')
    const scope={modelConfig,location,...(location==='ssh'?{target}:{}),catalogVersion}
    const mixedPreview=mixed?mixedPlan(input.loads,scope,opts.catalog,request=>validatedRequest(id,request,opts),dataset=>planCases(opts.catalog,dataset,modelConfig)):undefined
    const matrix=suites?evalscopePlan(input.suites,load=>validatedRequest(id,{...scope,...load},opts)):null
    const items=matrix?.items??mixedPreview?.items??Array.from(datasets,dataset=>{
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
    if(matrix)Object.assign(binding,{suites:input.suites,cwd:process.env.DSH_EVALSCOPE_CWD,python:process.env.DSH_EVALSCOPE_PYTHON,bindingId:machine?.bindingId})
    const fingerprint=createHash('sha256').update(JSON.stringify(binding,matrix?sortedKeys:undefined)).digest('hex')
    return {scope,items,port:machine?.port,fingerprint,budget:mixedPreview?.budget,...matrix}
  }
  async function run(id,input,plan,currentOptions,entry){
    const {batches,save}=entry
    for(const batch of batches){
      if(batch.status==='queued'){batch.status='running';await save(batch)}
      for(const item of batch.items){
        if(batch.status!=='running')break
        if(item.reused)continue
        signal.throwIfAborted()
        const opts=await currentOptions()
        signal.throwIfAborted()
        if(batch.status!=='running')break
        if(preview(id,input,opts).fingerprint!==plan.fingerprint)throw Error('计划已变更。')
        const result=await submit(id,{...plan.scope,...(item.load??{dataset:item.dataset}),confirmed:true},opts,{
          batchId:batch.batchId,submitted(runId){Object.assign(item,{runId,status:'running'});return save(batch)},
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
        await save(batch)
      }
      if(activeStatus(batch.status))finish(batch,batch.status==='stopping'?'stopped':'completed')
      if(batch.status!=='completed'||batch===batches.at(-1))break
      await save(batch)
    }
  }
  async function execute(id,input,plan,currentOptions,entry){
    try{
      await run(id,input,plan,currentOptions,entry)
    }catch{
      const batch=entry.batches.find(b=>activeStatus(b.status))
      if(batch)finish(batch,signal.aborted?'interrupted':'failed',signal.aborted?interrupted:'评测环境、授权、清单或执行状态无法复核，已停止后续提交。请先核对运行记录。')
    }
    for(const batch of entry.batches)if(activeStatus(batch.status))finish(batch,batch.status==='stopping'?'stopped':'skipped')
    entry.finalWrite=entry.save()
    try{await entry.finalWrite}finally{active.delete(id);entry.release()}
  }
  async function batch(id,raw,opts={}){
    signal.throwIfAborted();folder(id)
    if(!raw||typeof raw.action!=='string'||!Object.hasOwn(actions,raw.action)||Object.keys(raw).some(k=>!actions[raw.action].includes(k)))throw Error('批量请求包含未知操作或参数。')
    const input=structuredClone(raw)
    if(input.action==='batch_list')return list(id)
    if(input.action==='batch_stop'){
      const entry=active.get(id)
      const batch=entry?.batches.find(b=>b.batchId===input.batchId)
      if(input.confirmed!==true||!batch||!activeStatus(batch.status))throw Error('请确认停止本会话正在执行的批次。')
      for(const row of entry.batches.slice(entry.batches.indexOf(batch))){
        row.status='stopping'
        for(const item of row.items)if(item.status==='queued')item.status='skipped'
      }
      await entry.save()
      return publicTree({batch,batches:entry.batches})
    }
    if(active.has(id)||busy(id))throw Error('本会话已有任务，或 Host 已达并发上限。')
    const plan=preview(id,input,opts)
    if(plan.checks?.length){
      const previous=previews.get(id)
      await verifyReuse(id,plan.checks,getRun)
      const {batches}=await list(id)
      const attached=new Set(batches.flatMap(b=>b.items.map(item=>item.runId)))
      if(plan.checks.some(c=>attached.has(c.runId)))throw Error('复用运行已关联其他批次。')
      signal.throwIfAborted()
      if(active.has(id)||busy(id)||previews.get(id)!==previous)throw Error('本会话已有任务或计划已变更，请重新预览。')
    }
    if(input.action==='batch_plan')return publicTree({...plan.scope,port:plan.port,executes:false,planId:grantPreview(id,{batch:plan.fingerprint}),items:plan.items,budget:plan.budget,batches:plan.batches})
    const grant=previews.get(id)
    if(input.confirmed!==true||!grant||grant.planId!==input.planId||grant.until<=Date.now()||grant.key!==JSON.stringify({batch:plan.fingerprint}))throw Error('请重新预览并明确确认相同的测试批次。')
    if(typeof opts.currentOptions!=='function')throw Error('当前环境无法复核评测授权。')
    previews.delete(id)
    const createdAt=new Date().toISOString()
    const batches=(plan.batches??[plan]).map((row,i,group)=>({
      ...plan.scope,...(plan.port!==undefined&&{port:plan.port}),batchId:randomUUID(),createdAt,status:i?'queued':'running',
      ...(row.mode==='evalscope'&&{scenarioIndex:i+1,scenarioCount:group.length}),
      ...(row.budget&&{mode:row.mode??'mixed',budget:row.budget}),
      items:row.items.map(({cases,...item})=>({...item,caseIds:cases.map(c=>c.id),status:item.reused?'completed':'queued'})),
    }))
    const writers=new Map(batches.map(b=>[b,journal(id,b)]))
    const save=batch=>batch?writers.get(batch)():Promise.all([...writers.values()].map(write=>write()))
    const scope=plan.serviceUrl?{...plan.scope,performance:{suite:{serviceUrl:plan.serviceUrl}}}:plan.scope
    const entry={batches,save,release:reserve(scope,opts)}
    active.set(id,entry)
    try{await entry.save()}catch(e){active.delete(id);entry.release();throw e}
    const receipt=publicTree({batch:batches[0],batches})
    void execute(id,input,plan,opts.currentOptions,entry).catch(()=>{/* Failed writes leave a non-resumable journal. */})
    return receipt
  }
  return {batch,has:id=>active.has(id)}
}
