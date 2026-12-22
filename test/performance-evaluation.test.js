import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {evaluationLoad,performanceResult,performanceOptions} from '../packages/testing/dsh/domain/performance-evaluation.js'
import {createEvaluationService,performanceDatasetConfigs} from '../packages/testing/dsh/evaluation.js'
import {evaluationBindings} from '../packages/testing/dsh/evaluation-api.js'

const load={testType:'performance',dataset:'gsm8k',concurrency:4,numPrompts:32}
const config={concurrency:4,numPrompts:32}
const runId="00000000-0000-4000-8000-000000000001"
const source=`outputs/20261208_150000/performances/dsh_perf_${runId.replaceAll("-","")}/gsm8k.json`
const metrics=Object.entries({output_throughput:'token/s',request_throughput:'req/s',ttft_p50:'ms',ttft_p95:'ms',e2e_p50:'ms',e2e_p95:'ms'}).map(([metric,unit])=>({dataset:'gsm8k',metric,unit,value:1,source:unit==='ms'?source.replace('.json','.csv'):source}))
const result={metrics,performanceEvidence:{...config,successful:32,failed:0}}
const catalog={source:'builtin',version:'v1',name:'test',cases:[]}

test('rejects missing, unsafe and cross-mode load settings before plan/start',()=>{
  assert.deepEqual(evaluationLoad(load),config)
  for(const patch of [{testType:'accuracy'},{testType:'longrun'},{testType:undefined},{dataset:'livecodebench'},{concurrency:0},{concurrency:65},{concurrency:'4'},{concurrency:1.5},{numPrompts:3},{numPrompts:1320},{dataset:'aime2024',numPrompts:31},{numPrompts:undefined},{caseId:'ACC-GSM8K'},{caseThreshold:80}]) assert.throws(()=>evaluationLoad({...load,...patch}))
  assert.equal(evaluationLoad({dataset:'gsm8k'}),null)
})
test('performance evidence must match this run, counts, mode and metric units',()=>{
  const run={runId,dataset:'gsm8k',performance:config}
  assert.deepEqual(performanceResult(run,result),result)
  for(const patch of [{performanceEvidence:null},{performanceEvidence:{...result.performanceEvidence,successful:31}},{metrics:[]},{metrics:[...metrics,metrics[0]]},...['source','unit','dataset','metric','value'].map(k=>({metrics:[{...metrics[0],[k]:k==='value'?NaN:'../wrong'},...metrics.slice(1)]}))]) assert.equal(performanceResult(run,{...result,...patch}),null)
})
test('chat plan is zero traffic, web and chat share confirmed performance runs and no accuracy coverage',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'perf-adapter-'));t.after(()=>rm(dir,{recursive:true,force:true}))
  await writeFile(join(dir,'allowed-model-configs.json'),'["chat"]')
  let release,done,executions=0
  const gate=new Promise(r=>release=r),finished=new Promise(r=>done=r)
  const service=createEvaluationService({rootDir:dir,platform:'linux',async executeRun(run){executions++;assert.deepEqual(run.performance,config);await gate;return {...result,metrics:metrics.map(m=>({...m,source:m.source.replace(runId.replaceAll("-",""),run.runId.replaceAll("-",""))}))}},onUpdate:(_,run)=>{if(run.finishedAt)done(run)}})
  const api=evaluationBindings(service,new Map(),{catalogs:{active:async()=>catalog,pending:async()=>null},projects:{resolve:async()=>({key:'p'}),members:async()=>[],remember:async()=>{}}})
  const tool=api.tool({tools:{register:x=>x}}), chat=args=>tool.execute(args,{agent:{session:{id:'s'}}})
  const get=async()=> (await api.resource(new Request('http://localhost/evaluations?sessionId=s&testType=performance&dataset=gsm8k&modelConfig=chat'))).json()
  const post=async args=>api.resource(new Request('http://localhost/evaluations',{method:'POST',headers:{origin:'http://localhost','content-type':'application/json'},body:JSON.stringify({sessionId:'s',...args})}))
  assert.deepEqual((await get()).performance.datasets,['gsm8k','aime2024','textvqa'])
  assert.equal((await chat({action:'plan',...load})).executes,false)
  assert.deepEqual((await chat({action:'plan',...load,dataset:'textvqa'})).performance,{concurrency:4,numPrompts:32})
  await assert.rejects(chat({action:'plan',dataset:'textvqa',modelConfig:'chat'}),/请选择已接入的数据集/)
  assert.equal(executions,0)
  const args={...load,confirmed:true,catalogVersion:'v1',location:'local',modelConfig:'chat'}
  for(const patch of [{catalogVersion:'old'},{confirmed:false},{numPrompts:0},{modelConfig:'untrusted'},{caseId:'PERF-001'}])assert.equal((await post({...args,...patch})).status,400)
  const response=await post(args);assert.equal(response.status,202)
  const {run}=await response.json();assert.equal(run.caseCoverage,undefined)
  await assert.rejects(chat({action:'start',confirmed:true,catalogVersion:'v1',location:'local',modelConfig:'chat',dataset:'gsm8k'}),/已有任务/)
  release();await finished
  const status=await chat({action:'status',runId:run.runId});assert.equal(status.status,'completed');assert.equal(status.performanceEvidence.successful,32);assert.equal(status.metrics.length,6)
  assert.deepEqual((await get()).runs[0].performance,config)
  assert.deepEqual((await chat({action:'coverage',modelConfig:'chat'})).coveredIds,[])
  assert.equal(executions,1)
})
test('GSM8K reports conflicting authorized hyphenated configs by filename',async t=>{
  const rootDir=await mkdtemp(join(tmpdir(),'perf-config-'))
  t.after(()=>rm(rootDir,{recursive:true,force:true}))
  await writeFile(join(rootDir,'allowed-model-configs.json'),'["qwen3-6","../bad"]')
  let finish
  const done=new Promise(resolve=>{finish=resolve})
  const service=createEvaluationService({rootDir,platform:'linux',executeRun:async()=>({failure:'model-conflict'}),
    onUpdate:(_,run)=>{if(run.finishedAt)finish(run)}})
  assert.ok(!service.configs().includes('../bad'))
  await service.start('test',{...load,modelConfig:'qwen3-6',location:'local',confirmed:true})
  const run=await done
  assert.equal(run.status,'failed')
  assert.match(run.error,/内容不同的 qwen3-6\.py/)
})
test('TextVQA is performance-only, capped at one conservative batch, and never scored',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'perf-textvqa-'));t.after(()=>rm(dir,{recursive:true,force:true}))
  await writeFile(join(dir,'allowed-model-configs.json'),'["chat"]')
  // Contract with the AISBench perf table in evaluation-worker.py.
  assert.equal(performanceDatasetConfigs.textvqa,'textvqa_gen_base64')
  assert.equal(performanceOptions.maxSamples.textvqa,32)
  assert.ok(performanceOptions.datasets.includes('textvqa'))
  const textvqa={testType:'performance',dataset:'textvqa',concurrency:4,numPrompts:32}
  assert.deepEqual(evaluationLoad(textvqa),{concurrency:4,numPrompts:32})
  for(const patch of [{numPrompts:33},{concurrency:33,numPrompts:33},{numPrompts:3},{dataset:'textvqa_gen_base64'},{caseId:'PERF-TEXTVQA'}]) assert.throws(()=>evaluationLoad({...textvqa,...patch}))
  const rows=id=>Object.entries({output_throughput:'token/s',request_throughput:'req/s',ttft_p50:'ms',ttft_p95:'ms',e2e_p50:'ms',e2e_p95:'ms'}).map(([metric,unit])=>({dataset:'textvqa',metric,unit,value:1,source:`outputs/20261208_150000/performances/dsh_perf_${id.replaceAll('-','')}/textvqa.${unit==='ms'?'csv':'json'}`}))
  let resolveFinal
  const service=createEvaluationService({rootDir:dir,platform:'linux',
    executeRun:async run=>({metrics:rows(run.runId),performanceEvidence:{concurrency:4,numPrompts:32,successful:32,failed:0}}),
    onUpdate:(_,run)=>{if(run.status!=='running')resolveFinal(run)}})
  const done=new Promise(r=>{resolveFinal=r})
  const started=await service.start('t',{...textvqa,location:'local',modelConfig:'chat',confirmed:true})
  assert.equal(started.testType,'performance');assert.equal(started.dataset,'textvqa');assert.equal(started.caseCoverage,undefined);assert.equal(started.metrics.length,0)
  const final=await done
  assert.equal(final.status,'completed');assert.equal(final.performanceEvidence.successful,32);assert.equal(final.metrics.length,6);assert.equal(final.evidence,undefined)
  // Accuracy keeps rejecting the image+text data set: no bindCases, no sample cap.
  await assert.rejects(service.start('t2',{location:'local',dataset:'textvqa',modelConfig:'chat',confirmed:true}),/不支持的精度数据集/)
  // And accuracy-only sets cannot be borrowed for a performance run.
  await assert.rejects(service.start('t3',{testType:'performance',dataset:'livecodebench',concurrency:4,numPrompts:4,location:'local',modelConfig:'chat',confirmed:true}),/性能模式目前仅支持/)
  assert.ok(!service.datasets().includes('textvqa'))
})
