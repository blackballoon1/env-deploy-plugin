import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createEvaluationService} from '../packages/testing/dsh/evaluation.js'
import {evaluationBindings} from '../packages/testing/dsh/evaluation-api.js'

const accuracy={dataset:'gsm8k',testType:'accuracy'}
const natural={testType:'performance',dataset:'gsm8k',concurrency:2,numPrompts:4}
const fixed={testType:'performance',performanceMode:'fixed_prefix',inputTokens:128,outputTokens:16,multiPrefixes:2,concurrency:4,numPrompts:4}
const plan={action:'batch_plan',loads:[accuracy,natural,fixed],location:'local',modelConfig:'m',catalogVersion:'v'}
function success(run){
  const {dataset,runId,performance:p}=run
  if(!p){
    const source='outputs/test/summary.json'
    return {metrics:[{metric:'accuracy',value:100,dataset,source}],evidence:{source,expected:1319,valid:1319,correct:1319,splitBlob:'e4c2ff4942b9a78bd74f04141224c11e28d12dc9'}}
  }
  if(!p.mode){
    const stem=`outputs/r/performances/dsh_perf_${runId.replaceAll('-','')}/${dataset}`
    const metrics=Object.entries({request_throughput:'req/s',output_throughput:'token/s',ttft_p50:'ms',ttft_p95:'ms',e2e_p50:'ms',e2e_p95:'ms'}).map(([metric,unit])=>({metric,unit,value:10,dataset,source:stem+(unit==='ms'?'.csv':'.json')}))
    return {metrics,performanceEvidence:{...p,successful:p.numPrompts,failed:0}}
  }
  const groups=['none','single','multi'].map((scenario,i)=>({scenario,prefixCount:i,prefixTokens:i?115:0,warmupRequests:i,numPrompts:4,successful:4,failed:0,elapsedSeconds:1,promptTokens:512,completionTokens:64,minInputTokens:128,maxInputTokens:128,minOutputTokens:16,maxOutputTokens:16,inputLengthMatches:4,outputLengthMatches:4,inputMatchRatio:1,outputMatchRatio:1,ttftMeanMs:10,ttftP95Ms:10,tpotMeanMs:1,tpotP95Ms:1,outputTokensPerSecond:64,logicalTokensPerSecond:576,requestsPerSecond:4,outputTokensPerSecondPerCard:null,cacheHitRate:null,cacheSource:null}))
  return {performanceEvidence:{...p,runId,modelConfig:'m',source:'summary.json',details:'requests.jsonl',configSha256:'a'.repeat(64),groups}}
}
async function setup(t,execute=success){
  const rootDir=await mkdtemp(join(tmpdir(),'mixed-loads-'))
  await writeFile(join(rootDir,'allowed-model-configs.json'),'["m"]')
  const calls=[]
  const service=createEvaluationService({rootDir,platform:'linux',executeRun:async run=>{calls.push(run);return execute(run)}})
  t.after(async()=>{service.dispose();await rm(rootDir,{recursive:true,force:true,maxRetries:4})})
  const catalog={source:'builtin',name:'p',version:'v',cases:[{id:'a',kind:'accuracy',dataset:'gsm8k',scope:'full',threshold:95}]}
  const session={id:'s'},projects={resolve:async()=>({key:'p',session}),members:async()=>['s'],remember:async()=>{}}
  const api=evaluationBindings(service,new Map(),{projects,catalogs:{active:async()=>catalog}})
  const tool=api.tool({tools:{register:x=>x}})
  const call=input=>tool.execute(input,{agent:{session}})
  const start=planId=>({...plan,action:'batch_start',planId,confirmed:true})
  async function terminal(){
    let row
    await t.waitFor(async()=>{row=(await call({action:'batch_list'})).batches[0];assert.ok(row&&!['running','stopping'].includes(row.status))},{interval:10,timeout:3000})
    return row
  }
  return {call,api,calls,start,terminal,catalog,service}
}

test('tool preview freezes order, item rules and warmup budget; GUI runs once with verified evidence',async t=>{
  const {call,calls,api,start,terminal,service}=await setup(t)
  const preview=await call(plan)
  assert.equal(preview.executes,false);assert.deepEqual(calls,[])
  assert.deepEqual(preview.budget,{accuracySamples:1319,formalRequests:16,warmupRequests:3,targetTokens:2115})
  assert.equal(preview.items[0].cases[0].threshold,95)
  const input=start(preview.planId)
  await assert.rejects(call({...input,loads:[natural,accuracy,fixed]}))
  await assert.rejects(call({...input,loads:[accuracy,natural,{...fixed,inputTokens:256}]}))
  await assert.rejects(call({...input,confirmed:false}))
  assert.equal(calls.length,0)
  const res=await api.resource(new Request('http://localhost/evaluations',{method:'POST',headers:{origin:'http://localhost','content-type':'application/json'},body:JSON.stringify({...input,sessionId:'s'})}))
  assert.equal(res.status,200);const {batch}=await res.json()
  const saved=await terminal()
  assert.equal(saved.mode,'mixed');assert.equal(saved.status,'completed',JSON.stringify(saved));assert.equal(saved.batchId,batch.batchId)
  assert.deepEqual(saved.items.map(i=>i.load),plan.loads)
  assert.deepEqual(calls.map(r=>r.engine),['aisbench','aisbench','fixed'])
  assert.deepEqual(calls.map(r=>r.runId),saved.items.map(i=>i.runId))
  assert.equal((await service.get('s',calls[0].runId)).caseCoverage.covered,1)
  await assert.rejects(call(input));assert.equal(calls.length,3)
})
test('reject conflicting, unsafe, duplicate or oversized nested loads before issuing a grant',async t=>{
  const {call,calls}=await setup(t)
  for(const loads of [[],[null],[accuracy,{...accuracy}],[{...natural,concurrency:0}],[{...accuracy,dataset:'mmlu'}],[{...natural,confirmed:true}],[{...fixed,planId:'x'}],[{...fixed,modelConfig:'m'}],[{...fixed,command:'invalid'}],[{...fixed,ramp:true}],[{...fixed,inputTokens:110000,numPrompts:80},{...fixed,inputTokens:120000,numPrompts:80}],Array.from({length:4},(_,i)=>({...natural,concurrency:i+1,numPrompts:1319}))])await assert.rejects(call({...plan,loads}))
  await assert.rejects(call({...plan,datasets:['gsm8k']}));assert.equal(calls.length,0)
})
test('changed threshold invalidates a frozen queue and missing performance evidence blocks the dependent fixed load',async t=>{
  const {call,calls,start,terminal,catalog}=await setup(t,r=>r.performance?{}:success(r))
  const first=await call(plan);catalog.cases[0].threshold=98
  await assert.rejects(call(start(first.planId)));assert.equal(calls.length,0)
  await call(start((await call(plan)).planId))
  const batch=await terminal();assert.equal(batch.status,'failed');assert.equal(calls.length,2)
  assert.deepEqual(batch.items.map(i=>i.status),['completed','incomplete','skipped'])
})

test('mixed parent supports fixed SLA ramps with a frozen budget and retrieves older children',async t=>{
  const {call,api,start,terminal,service}=await setup(t,run=>{
    if(!run.performance?.ramp)return success(run)
    const raw=success(run).performanceEvidence
    return {rampEvidence:{...run.performance,modelConfig:'m',runId:run.runId,
      levels:[1,2,4].map(concurrency=>({...raw,concurrency,maxModelLen:256}))}}
  })
  const ramp={...fixed,ramp:true,slaTtftMs:15,slaTpotMs:3}
  const loads=[accuracy,ramp]
  const preview=await call({...plan,loads})
  assert.equal(preview.budget.formalRequests,36)
  assert.equal(preview.budget.warmupRequests,9)
  const input={...start(preview.planId),loads}
  await assert.rejects(call({...input,loads:[accuracy,{...ramp,slaTtftMs:18}]}))
  await call(input)
  const batch=await terminal()
  assert.equal(batch.status,'completed',JSON.stringify(batch))
  assert.deepEqual(batch.items[0].caseIds,['a'])
  const old=await service.list('s')
  service.list=async()=>[...Array.from({length:31},(_,i)=>({...old[0],batchId:'other',runId:String(i)})),...old]
  const response=await api.resource(new Request('http://localhost/evaluations?sessionId=s&reportBatch='+batch.batchId))
  const data=await response.json()
  assert.equal(data.runs.length,30)
  assert.equal(data.batchRuns.length,2)
  assert.equal(data.batchRuns.find(r=>r.performance?.ramp).rampResult.highestPassingConcurrency,4)
})
