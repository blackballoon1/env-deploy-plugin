import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'
import {evaluationLoad} from '../packages/testing/dsh/domain/performance-evaluation.js'
import {fixedPrefixResult,rampResult,fixedBudget} from '../packages/testing/dsh/domain/fixed-prefix.js'
import {createEvaluationService} from '../packages/testing/dsh/evaluation.js'
import {evaluationBindings} from '../packages/testing/dsh/evaluation-api.js'

const input={testType:'performance',performanceMode:'fixed_prefix',modelConfig:'fixture_chat',location:'local',inputTokens:100,outputTokens:8,multiPrefixes:2,concurrency:2,numPrompts:4}
const p=evaluationLoad(input)
const sampleRun={performance:p,modelConfig:input.modelConfig,runId:'00000000-0000-4000-8000-000000000001'}
const result=(run=sampleRun)=>({performanceEvidence:{...p,runId:run.runId,modelConfig:run.modelConfig,source:'summary.json',details:'requests.jsonl',configSha256:'f'.repeat(64),groups:['none','single','multi'].map((scenario,count)=>({
  scenario,prefixCount:count,warmupRequests:count,prefixTokens:count?90:0,numPrompts:4,successful:4,failed:0,elapsedSeconds:2,promptTokens:400,completionTokens:32,
  inputLengthMatches:4,outputLengthMatches:4,inputMatchRatio:1,outputMatchRatio:1,minInputTokens:100,maxInputTokens:100,minOutputTokens:8,maxOutputTokens:8,
  cacheHitRate:null,cacheSource:null,ttftMeanMs:1,ttftP95Ms:2,tpotMeanMs:3,tpotP95Ms:4,outputTokensPerSecond:16,logicalTokensPerSecond:216,requestsPerSecond:2,outputTokensPerSecondPerCard:null,
  unsafeRawText:'must-not-surface'
}))}})

test('fixed load excludes natural cases; bounds total budget and requires declared card source',()=>{
  for (const patch of [{dataset:'gsm8k'},{testType:'accuracy'},{performanceMode:'natural'},{caseId:'PERF-001'},{inputTokens:15},{inputTokens:262145},{outputTokens:4097},{concurrency:33},{numPrompts:3},{multiPrefixes:1},{multiPrefixes:33},{inputTokens:262144,numPrompts:256},{cardCount:1},{cardCount:513,cardCountSource:'user_confirmed'}]) assert.throws(()=>evaluationLoad({...input,...patch}))
  assert.equal(evaluationLoad({...input,cardCount:8,cardCountSource:'user_confirmed'}).cardCount,8)
})
test('group validator checks counts/ratios, source, actual lengths and derived metrics; projects only safe fields',()=>{
  assert.ok(!JSON.stringify(fixedPrefixResult(sampleRun,result())).includes('must-not-surface'))
  for(const patch of [{runId:'old'},{modelConfig:'other'}]) assert.equal(fixedPrefixResult({...sampleRun,...patch},result()),null)
  for(const patch of [{warmupRequests:1},{prefixCount:1},{cacheHitRate:.9,cacheSource:null},{inputMatchRatio:.9},{maxInputTokens:120},{outputTokensPerSecondPerCard:8},{requestsPerSecond:200},{failed:1},{ttftP95Ms:NaN}]) {
    const r=result();Object.assign(r.performanceEvidence.groups[0],patch);assert.equal(fixedPrefixResult(sampleRun,r),null)
  }
})
const ramp={...input,ramp:true,concurrency:3,slaTtftMs:1,slaTpotMs:3}
const rp=evaluationLoad(ramp)
function rampEv(run,cs=[1,2,3]) {
  const ev={...rp,modelConfig:run.modelConfig,runId:run.runId}
  return {rampEvidence:{...ev,levels:cs.map(concurrency=>({...result(run).performanceEvidence,...ev,concurrency,maxModelLen:256}))}}
}
test('ramp binds positive average SLAs, bounds worst-case totals including priming requests',()=>{
  assert.deepEqual(fixedBudget(rp),{levels:[1,2,3],formalRequests:36,warmupRequests:9,formalTargetTokens:3888,warmupTargetTokens:909})
  for(const patch of [{ramp:false},{slaTtftMs:Infinity},{slaTpotMs:0},{slaTtftMs:'2'},{outputTokens:1},{numPrompts:100},{inputTokens:260000,numPrompts:16}]) assert.throws(()=>evaluationLoad({...ramp,...patch}))
  // Formal-only totals fit; including warmup exceeds the ceiling.
  assert.throws(()=>evaluationLoad({...ramp,concurrency:2,numPrompts:44,inputTokens:120000}))
  assert.throws(()=>evaluationLoad({...input,slaTtftMs:1}))
})
test('ramp validation derives per-scenario and common maxima; refuses skipped/extra levels, relabeling, unverified extrapolation',()=>{
  const run={...sampleRun,performance:rp}
  let r=rampEv(run);assert.equal(rampResult(run,r).stopReason,'limit_reached')
  r=rampEv(run,[1,2]);r.rampEvidence.levels[1].groups[0].ttftMeanMs=1.01
  const value=rampResult(run,r)
  assert.equal(value.stopReason,'sla_exceeded');assert.equal(value.highestPassingConcurrency,1);assert.deepEqual(value.highestPassingByScenario,{none:1,single:2,multi:2});assert.equal(value.levels[1].passed,false)
  for(const change of [e=>e.levels.reverse(),e=>e.levels.push(rampEv(run).rampEvidence.levels[2]),e=>e.levels[1].configSha256='0'.repeat(64),e=>e.slaTtftMs=2,e=>e.levels[0].runId='x']) {const bad=structuredClone(r);change(bad.rampEvidence);assert.equal(rampResult(run,bad),null)}
  r=rampEv(run,[1,2]);r.rampEvidence.levels[1].groups.splice(1);r.failure='fixed-prefix-warmup';assert.equal(rampResult(run,r).stopReason,'incomplete_evidence');assert.equal(rampResult(run,r).highestPassingConcurrency,1)
})
test('HTTP and chat require one grant binding both SLA values, cap, and mode; return checked status',async t=>{
  let calls=0
  const {chat,post,done}=await fixture(t,{executeRun:async run=>{calls++;return rampEv(run)}})
  const plan=await chat({...ramp,action:'plan'});assert.deepEqual(plan.levels,[1,2,3]);assert.equal(plan.warmupRequests,9)
  const start={...ramp,action:'start',planId:plan.planId,confirmed:true,catalogVersion:plan.catalogVersion}
  for(const patch of [{slaTtftMs:2},{slaTpotMs:2},{concurrency:2},{ramp:undefined,slaTtftMs:undefined,slaTpotMs:undefined}]) assert.equal((await post({...start,...patch})).status,400)
  assert.equal(calls,0);assert.equal((await post(start)).status,202);const completed=await done
  const status=await chat({action:'status',runId:completed.runId});assert.equal(status.status,'completed');assert.equal(status.rampResult.highestPassingConcurrency,3);assert.equal(status.caseCoverage,undefined);assert.equal((await post(start)).status,400)
})
async function fixture(t,overrides={}) {
  const rootDir=await mkdtemp(join(tmpdir(),'fixed-prefix-'));t.after(()=>rm(rootDir,{recursive:true,force:true}))
  await writeFile(join(rootDir,'allowed-model-configs.json'),'["fixture_chat"]')
  let finish
  const done=new Promise(r=>finish=r)
  const service=createEvaluationService({platform:'linux',rootDir,onUpdate:(_,row)=>{if(row.finishedAt)finish(row)},...overrides})
  const catalog={source:'builtin',version:'v1',cases:[]}, machines=[{target:'test-eval',port:2222}]
  const api=evaluationBindings(service,new Map([['A',machines],['B',machines]]),{catalogs:{active:async()=>catalog},projects:{resolve:async()=>({key:'project'}),remember:async()=>{},members:async()=>[]}})
  const tool=api.tool({tools:{register:x=>x}})
  const chat=(args,id='A')=>tool.execute(args,{agent:{session:{id}}})
  const post=(args,id='A')=>api.resource(new Request('http://localhost/eval',{method:'POST',headers:{origin:'http://localhost','content-type':'application/json'},body:JSON.stringify({sessionId:id,...args})}))
  return {service,rootDir,machines,done,chat,post,tool}
}

test('fixed previews survive a lossless JSON round trip with and without SSH or catalog context',async t=>{
  const {chat,service}=await fixture(t)
  const local=await chat({...input,action:'plan'})
  const ssh=await chat({...ramp,location:'ssh',target:'test-eval',action:'plan'})
  const standalone=service.planFixed('B',input,{})
  for(const plan of [local,ssh,standalone]){
    assert.deepEqual(JSON.parse(JSON.stringify(plan)),plan)
    assert.equal(plan.performanceMode,'fixed_prefix')
    assert.equal(plan.performance.mode,plan.performanceMode)
    assert.ok(!('dataset' in plan || 'projectKey' in plan))
  }
  assert.equal(local.catalogVersion,'v1')
  assert.ok(!('target' in local || 'port' in local || 'catalogVersion' in standalone))
  assert.equal(ssh.target,'test-eval')
  assert.equal(ssh.port,2222)
})

test('zero-traffic HTTP plan binds local workload and one-use confirmation; persists actuals independent of coverage',async t=>{
  let calls=0
  const {rootDir,done,chat,post,tool}=await fixture(t,{executeRun:async run=>{calls++;return result(run)}})
  assert.deepEqual(tool.parameters.properties.performanceMode.enum,['fixed_prefix'])
  assert.equal((await chat({action:'options'})).performance.fixedPrefix,true)
  const res=await post({...input,action:'plan'}), plan=await res.json()
  assert.equal(res.status,200);assert.equal(plan.executes,false);assert.equal(plan.formalRequests,12);assert.equal(plan.warmupRequests,3);assert.equal(plan.warmupTargetTokens,303)
  const start={action:'start',...input,confirmed:true,catalogVersion:plan.catalogVersion,planId:plan.planId}
  for(const patch of [{planId:'other'},{confirmed:false},{concurrency:1},{inputTokens:101},{catalogVersion:'v2'},{modelConfig:'nope'},{location:'ssh',target:'test-eval'},{endpoint:'http://elsewhere'}]) assert.equal((await post({...start,...patch})).status,400)
  assert.equal((await post(start,'B')).status,400);assert.equal(calls,0)
  const run=await chat(start);await done
  const reopened=createEvaluationService({rootDir}), persisted=await reopened.get('A',run.runId)
  assert.equal(persisted.status,'completed');assert.equal(persisted.caseCoverage,undefined);assert.equal(persisted.dataset,undefined);assert.equal(persisted.fixedPrefixResult.groups.length,3)
  assert.doesNotMatch(JSON.stringify(persisted),/must-not-surface/)
  assert.deepEqual((await chat({action:'status',runId:run.runId})).fixedPrefixResult,persisted.fixedPrefixResult)
  assert.equal((await post({action:'status',runId:run.runId},'B')).status,404)
  assert.equal((await post(start)).status,400);assert.equal(calls,1)
})

test('chat plan binds SSH identity and port; default runner sends standalone script and captures partial evidence without network',async t=>{
  let invocation
  const partial=result();partial.performanceEvidence.groups.splice(1);partial.failure='fixed-prefix-warmup'
  const {machines,chat,post,done}=await fixture(t,{sshStream:(target,script,payload,opts)=>{
    invocation={target,script,payload,opts}
    partial.performanceEvidence.runId=payload.runId
    const child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stderr:new PassThrough(),kill(){}})
    setImmediate(()=>{child.stdout.write(JSON.stringify({result:partial})+'\n');child.emit('close',0)})
    return child
  }})
  const ssh={...input,location:'ssh',target:'test-eval'}, plan=await chat({...ssh,action:'plan'})
  const start={...ssh,action:'start',confirmed:true,planId:plan.planId,catalogVersion:plan.catalogVersion}
  machines[0].port=2200;assert.equal((await post(start)).status,400);machines[0].port=2222
  assert.equal((await post(start)).status,202);const run=await done
  assert.equal(run.status,'incomplete');assert.equal(run.fixedPrefixResult.groups.length,1);assert.equal(run.caseCoverage,undefined)
  assert.equal(invocation.target,'test-eval');assert.equal(invocation.opts.port,2222);assert.equal(invocation.opts.kind,'fixed');assert.match(invocation.script,/Standalone, data-only vLLM/)
  const args=invocation.payload;assert.deepEqual(args.performance,p);assert.equal(args.runId,run.runId)
})
