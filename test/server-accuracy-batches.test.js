import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtemp,writeFile,rm} from 'node:fs/promises'
import {createEvaluationService} from '../packages/testing/dsh/evaluation.js'

const plan={action:'batch_plan',location:'local',modelConfig:'demo',catalogVersion:'v1',datasets:['gsm8k','aime2024']}
const start=(planId,input=plan)=>({...input,action:'batch_start',planId,confirmed:true})
const list={action:'batch_list'}
const single={modelConfig:'demo',location:'local',dataset:'gsm8k',confirmed:true}
function verified({dataset}){
  const source='outputs/run/summary.json',gsm=dataset==='gsm8k',count=gsm?1319:30
  const split=gsm?{splitBlob:'e4c2ff4942b9a78bd74f04141224c11e28d12dc9'}:{splitSha256:'9caf1c9710b8f7c32fe4718c6d5759ad56fdc77c56ccb055ee4bffe87978f507'}
  return {metrics:[{metric:'accuracy',value:100,source,dataset}],evidence:{source,...split,expected:count,valid:count,correct:count}}
}
async function setup(t,worker=verified){
  const rootDir=await mkdtemp(join(tmpdir(),'queue-'))
  t.after(()=>rm(rootDir,{recursive:true,force:true,maxRetries:5}))
  await writeFile(join(rootDir,'allowed-model-configs.json'),'["demo"]')
  const runs=[]
  const create=()=>{
    const service=createEvaluationService({rootDir,platform:'linux',executeRun:async run=>{runs.push(run);return worker(run)}})
    t.after(()=>service.dispose());return service
  }
  const service=create()
  const opts={projectKey:'demo',catalog:{version:'v1',source:'builtin',name:'test',cases:[{kind:'accuracy',scope:'full',id:'A',dataset:'gsm8k',threshold:90}]},currentOptions:async()=>opts}
  const call=(input,session='s')=>service.batch(session,input,opts)
  async function terminal(){
    await t.waitFor(async()=>{
      const [row]=(await call(list)).batches
      assert.ok(row&&!['running','stopping'].includes(row.status))
    },{interval:10,timeout:3000})
    return (await call(list)).batches[0]
  }
  return {opts,runs,create,service,call,terminal}
}

test('a batch holds the worker and model across session boundaries before the first item',async t=>{
  const gate=Promise.withResolvers()
  const {opts,call,terminal,service,runs}=await setup(t)
  opts.currentOptions=async()=>{await gate.promise;return opts}
  const {planId}=await call(plan)
  await call(start(planId))
  try{
    await assert.rejects(service.start('other',{...single,location:'ssh',target:'different'},{...opts,allowedTargets:['different']}),/评测机或模型服务/)
    const second=await call(plan,'other')
    await assert.rejects(call(start(second.planId),'other'),/评测机或模型服务/)
    assert.equal(runs.length,0)
  }finally{gate.resolve()}
  assert.equal((await terminal()).status,'completed')
  const next=await call(plan)
  await call(start(next.planId))
  assert.equal((await terminal()).status,'completed')
  assert.equal(runs.length,4)
})

test('confirmed plan runs serially with per-run evidence even without a connected client',async t=>{
  const first=Promise.withResolvers(),entered=Promise.withResolvers()
  const {runs,call,service,create,terminal}=await setup(t,async run=>{
    if(run.dataset==='gsm8k'){entered.resolve();await first.promise}
    return verified(run)
  })
  const preview=await call(plan)
  assert.equal(preview.executes,false);assert.equal(preview.items[0].cases[0].threshold,90);assert.deepEqual(runs,[])
  const {batch}=await call(start(preview.planId));await entered.promise
  assert.equal(runs.length,1)
  assert.deepEqual((await call(list,'other')).batches,[])
  await assert.rejects(service.start('s',single),/队列/)
  await assert.rejects(call(start(preview.planId)),/已有/)
  const other=create()
  const [interrupted]=(await other.batch('s',list)).batches
  assert.equal(interrupted.status,'interrupted');assert.equal(interrupted.items[0].status,'interrupted');assert.equal(interrupted.items[1].status,'skipped')
  assert.equal(runs.length,1)
  first.resolve()
  const row=await terminal()
  assert.equal(row.status,'completed');assert.deepEqual(row.items.map(i=>i.status),['completed','completed'])
  assert.deepEqual(row.items.map(i=>i.runId),runs.map(r=>r.runId));assert.equal(runs[0].batchId,batch.batchId)
  assert.equal((await service.list('s')).length,2)
  assert.equal((await service.get('s',row.items[0].runId)).caseCoverage.covered,1)
  assert.deepEqual((await other.batch('s',list)).batches,[row])
  await assert.rejects(call(start(preview.planId)),/预览/)
})

test('stop affects future submissions only; queue lock is held between items',async t=>{
  const next=Promise.withResolvers(),entered=Promise.withResolvers()
  const {call,service,runs,opts,terminal}=await setup(t)
  opts.currentOptions=async()=>{if(runs.length){entered.resolve();await next.promise}return opts}
  const {batch}=await call(start((await call(plan)).planId))
  await entered.promise
  await assert.rejects(service.start('s',single),/队列/)
  const stop={action:'batch_stop',batchId:batch.batchId,confirmed:true}
  await assert.rejects(call(stop,'another'))
  await assert.rejects(call({...stop,confirmed:false}))
  assert.equal((await call(stop)).batch.status,'stopping')
  next.resolve()
  const row=await terminal()
  assert.equal(row.status,'stopped');assert.equal(runs.length,1);assert.deepEqual(row.items.map(i=>i.status),['completed','skipped'])
})

test('batch refuses arbitrary fields, unsupported modes and replay across identities',async t=>{
  const {call,opts,runs}=await setup(t)
  for(const patch of [{datasets:[]},{datasets:['gsm8k','gsm8k']},{datasets:['textvqa']},{engine:'evalscope'},{testType:'performance'},{modelConfig:'unknown'},{command:'no'},{confirmed:true},{target:'x'}])await assert.rejects(call({...plan,...patch}))
  const {planId}=await call(plan)
  await assert.rejects(call(start(planId),'other'))
  for(const patch of [{datasets:['aime2024','gsm8k']},{confirmed:false},{catalogVersion:'v2'},{planId:'fake'},{script:'x'}])await assert.rejects(call({...start(planId),...patch}))
  opts.catalog.cases[0].threshold=91
  await assert.rejects(call(start(planId)));assert.equal(runs.length,0)
})

test('SSH port change stops queued work before the next submission',async t=>{
  const {call,runs,opts,terminal}=await setup(t)
  const input={...plan,location:'ssh',target:'eval'}
  opts.sshTargets=[{target:'eval',port:22}]
  opts.currentOptions=async()=>({...opts,sshTargets:[{target:'eval',port:runs.length?2222:22}]})
  const preview=await call(input);assert.equal(preview.port,22)
  await call(start(preview.planId,input))
  const row=await terminal()
  assert.equal(row.status,'failed');assert.equal(runs.length,1);assert.equal(row.items[1].status,'skipped')
})
for(const [status,result] of [['failed',{failure:'cli-exit'}],['incomplete',{metrics:[]}]])test(`stop on ${status} without retry or synthetic results`,async t=>{
  const {call,runs,terminal}=await setup(t,()=>result)
  await call(start((await call(plan)).planId))
  const row=await terminal()
  assert.equal(row.status,'failed');assert.equal(runs.length,1);assert.equal(row.items[0].status,status);assert.equal(row.items[1].status,'skipped')
})

test('SSH accuracy resumes the original run and verifies coverage before the next dataset',async t=>{
  const rootDir=await mkdtemp(join(tmpdir(),'accuracy-resume-'))
  t.after(()=>rm(rootDir,{recursive:true,force:true,maxRetries:5}))
  await writeFile(join(rootDir,'allowed-model-configs.json'),'["demo"]')
  const entered=Promise.withResolvers(),seen=[]
  const opts={projectKey:'p',catalog:{version:'v1',source:'builtin',cases:[{kind:'accuracy',scope:'full',id:'A',dataset:'gsm8k',threshold:90}]},
    sshTargets:[{target:'eval',port:22}],currentOptions:async()=>opts}
  const first=createEvaluationService({rootDir,executeRun(run,progress,signal){
    entered.resolve(run.runId)
    return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))
  }})
  const input={...plan,location:'ssh',target:'eval'}
  const {planId}=await first.batch('s',input,opts)
  await first.batch('s',start(planId,input),opts)
  const runId=await entered.promise
  await first.dispose()
  const next=createEvaluationService({rootDir,executeRun(run,progress,signal,id,target,machines,{attach}){
    seen.push([run.dataset,attach,run.runId])
    return verified(run)
  }})
  try{
    await next.recover('s',opts)
    await t.waitFor(async()=>assert.equal((await next.batch('s',list)).batches[0].status,'completed'),{interval:10,timeout:3000})
    assert.deepEqual(seen[0],['gsm8k',true,runId])
    assert.deepEqual(seen[1].slice(0,2),['aime2024',false])
    assert.equal((await next.get('s',runId)).caseCoverage.covered,1)
  }finally{await next.dispose()}
})
