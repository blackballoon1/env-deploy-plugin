import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {stabilityLoad,stabilityProgress,stabilityResult} from '../packages/testing/dsh/domain/stability.js'
import {createEvaluationService} from '../packages/testing/dsh/evaluation.js'
import {evaluationBindings} from '../packages/testing/dsh/evaluation-api.js'

const p={durationSeconds:20,intervalSeconds:5,windowSeconds:10,maxConsecutiveErrors:2}
const input={testType:'stability',modelConfig:'demo',catalogVersion:'v',location:'local',...p}
const sample=(atMs,latencyMs,code='ok')=>({atMs,latencyMs,code,ok:code==='ok'})
const samples=[sample(0,100),sample(5000,200),sample(10000,300),sample(15000,100,'http')]
const evidence=({runId,modelConfig})=>({runId,modelConfig,...p,stopReason:'duration',elapsedMs:20000,samples})
test('host recomputes nearest rank, errors and complete-window trend; rejects forged stops, overlaps and gaps',()=>{
  const run={runId:'r',modelConfig:'demo',stability:p}
  const check=patch=>stabilityResult(run,{stabilityEvidence:{...evidence(run),...patch}})
  const result=check({trendPct:-99,errorRate:0,secret:'s'})
  assert.equal(result.trendPct,100);assert.equal(result.errorRate,25);assert.equal(result.errors.http,1)
  assert.deepEqual(result.windows[0],{completed:2,failed:0,index:0,p95Ms:200,meanMs:150})
  assert.equal(result.secret,undefined);assert.equal(result.samples,undefined)
  const errors=[sample(0,200,'timeout'),sample(5000,100,'network')]
  const stopped=check({samples:errors,stopReason:'consecutive_errors',elapsedMs:5100})
  assert.equal(stopped.trendPct,null);assert.equal(stopped.windows[0].meanMs,null)
  for(const patch of [{runId:'x'},{modelConfig:'wrong'},{intervalSeconds:1},{stopReason:'consecutive_errors'},{elapsedMs:19999},{samples:errors},{samples:[...errors,samples[2]]},{samples:[sample(0,6000),samples[1]]},{samples:[sample(0,1),sample(13000,50)]},{samples:[sample(0,1,'unknown')]},{samples:[sample(0,-1)]}])assert.equal(check(patch),null)
})
test('bounds and progress are typed, monotonic and scrub extra fields',()=>{
  for(const patch of [{durationSeconds:86400},{intervalSeconds:0},{windowSeconds:30},{maxConsecutiveErrors:1.1},{dataset:'gsm8k'},{url:'x'}])assert.throws(()=>stabilityLoad({...input,...patch}))
  const before={completed:2,failed:1,elapsedMs:5100}
  assert.deepEqual(stabilityProgress(p,{...before,raw:'secret'}),before)
  assert.equal(stabilityProgress(p,{...before,completed:3},before),undefined)
  assert.equal(stabilityProgress(p,{completed:3,failed:0,elapsedMs:11000},before),undefined)
})
test('manual stop requires a live owned run, sends one stop marker, then verifies the manual terminal samples',async t=>{
  const rootDir=await mkdtemp(join(tmpdir(),'stop-stability-'));await writeFile(join(rootDir,'allowed-model-configs.json'),'["demo"]')
  const old=process.env.DSH_EVALSCOPE_CWD;process.env.DSH_EVALSCOPE_CWD='/fixture'
  const gate=Promise.withResolvers(),started=Promise.withResolvers();let stopCalls=0,runId
  const service=createEvaluationService({rootDir,platform:'linux',executeRun:async run=>{runId=run.runId;started.resolve();await gate.promise;return {stabilityEvidence:{runId:run.runId,modelConfig:run.modelConfig,...p,stopReason:'manual',elapsedMs:10100,samples:[sample(0,100),sample(5000,200)]}}},sshStopStability:async()=>{stopCalls++},writeStopMarker:async()=>{stopCalls++}})
  t.after(async()=>{gate.resolve();service.dispose();if(old==null)delete process.env.DSH_EVALSCOPE_CWD;else process.env.DSH_EVALSCOPE_CWD=old;await rm(rootDir,{recursive:true,force:true,maxRetries:5})})
  const catalog={version:'v',cases:[]},scope={projectKey:'project',catalog,sshTargets:[],allowedTargets:[]}
  const planned=service.planStability('owner',{...input,location:'local'},scope)
  await service.start('owner',{...input,location:'local',planId:planned.planId,confirmed:true},scope);await started.promise
  await assert.rejects(service.stop('stranger',runId,{confirmed:true}),/未找到长稳/)
  await assert.rejects(service.stop('owner','not-a-run-id',{confirmed:true}),/运行 ID/)
  await assert.rejects(service.stop('owner',runId,{confirmed:false}),/明确确认/)
  const accepted=await service.stop('owner',runId,{confirmed:true})
  assert.equal(accepted.accepted,true);assert.equal(accepted.run.status,'stopping');assert.match(accepted.note,/在途请求仍可能完成/)
  await assert.rejects(service.stop('owner',runId,{confirmed:true}),/停止信号已发送/)
  gate.resolve()
  const final=await new Promise(resolve=>{
    const original=service.get.bind(service)
    const timer=setInterval(async()=>{const row=await original('owner',runId);if(row?.finishedAt){clearInterval(timer);resolve(row)}},5)
  })
  assert.equal(final.status,'cancelled');assert.equal(stopCalls,1);assert.equal(final.stopReason,'manual');assert.equal(final.stabilityResult.completed,2);assert.equal(final.caseCoverage,undefined);assert.equal(stopCalls,1)
})

test('SSH stop is refused after port rebind or Host tracking loss; restart never replays a marker',async t=>{
  const rootDir=await mkdtemp(join(tmpdir(),'stop-stability-'));await writeFile(join(rootDir,'allowed-model-configs.json'),'["demo"]')
  const old=process.env.DSH_EVALSCOPE_CWD;process.env.DSH_EVALSCOPE_CWD='/fixture'
  const gate=Promise.withResolvers(),started=Promise.withResolvers();let invoked=0,id
  const sshStop=async()=>{invoked++}
  const make=()=>createEvaluationService({rootDir,platform:'linux',executeRun:async r=>{id=r.runId;started.resolve();await gate.promise;return {failure:'stability-result'}},sshStopStability:sshStop})
  const catalog={version:'v',cases:[]},targets=[{target:'trusted',hostname:'host',username:'user',port:22}],options={projectKey:'project',catalog,sshTargets:targets,allowedTargets:['trusted']}
  let service=make();t.after(async()=>{gate.resolve();service.dispose();if(old==null)delete process.env.DSH_EVALSCOPE_CWD;else process.env.DSH_EVALSCOPE_CWD=old;await rm(rootDir,{recursive:true,force:true,maxRetries:5})})
  const planned=service.planStability('owner',{...input,location:'ssh',target:'trusted'},options)
  await service.start('owner',{...input,location:'ssh',target:'trusted',planId:planned.planId,confirmed:true},options);await started.promise
  await assert.rejects(service.stop('owner',id,{confirmed:true,sshTargets:[{...targets[0],port:23}]}),/授权已变更/)
  assert.equal(invoked,0)
  gate.resolve();await new Promise(resolve=>setTimeout(resolve,10));service.dispose()
  service=make()
  await assert.rejects(service.stop('owner',id,{confirmed:true,sshTargets:targets}),/失去跟踪/)
  assert.equal(invoked,0)
})
test('chat and HTTP share a one-shot stability grant and read live, bounded evidence without case coverage',async t=>{
  const rootDir=await mkdtemp(join(tmpdir(),'stability-'))
  const env=process.env.DSH_EVALSCOPE_CWD
  process.env.DSH_EVALSCOPE_CWD='/fixture'
  await writeFile(join(rootDir,'allowed-model-configs.json'),'["demo"]')
  const gate=Promise.withResolvers();let calls=0
   const service=createEvaluationService({rootDir,platform:'linux',writeStopMarker:async()=>{},executeRun:async(run,progress,signal,_sessionId,_target,_sshTargets,control)=>{
    calls++;progress('evaluating',{completed:1,failed:0,elapsedMs:100,secret:'SECRET'});await gate.promise
     const manuallyStopped=control?.isStopRequested?.()===true,ev=evidence(run)
     return {stabilityEvidence:{...ev,samples:manuallyStopped?ev.samples.slice(0,2):ev.samples,stopReason:manuallyStopped?'manual':'duration',elapsedMs:manuallyStopped?10100:20000}}
  }})
  t.after(async()=>{gate.resolve();service.dispose();if(env==null)delete process.env.DSH_EVALSCOPE_CWD;else process.env.DSH_EVALSCOPE_CWD=env;await rm(rootDir,{recursive:true,force:true,maxRetries:5})})
  const session={id:'s'},projects={resolve:async()=>({key:'p',session}),members:async()=>['s'],remember:async()=>{}}
  const api=evaluationBindings(service,new Map(),{projects,catalogs:{active:async()=>({version:'v',cases:[]})}})
  const tool=api.tool({tools:{register:t=>t}}),call=args=>tool.execute(args,{agent:{session}})
  const plan=await call({...input,action:'plan'})
  assert.equal(plan.maxRequests,4);assert.equal(plan.executes,false);assert.equal(calls,0)
  const start={...input,action:'start',confirmed:true,planId:plan.planId}
  await assert.rejects(call({...start,durationSeconds:30}));assert.equal(calls,0)
  const preflight=await api.resource(new Request('http://localhost/evaluations',{method:'POST',headers:{origin:'http://localhost','content-type':'application/json'},body:JSON.stringify({sessionId:'s',action:'stop',runId:'00000000-0000-4000-8000-000000000000',confirmed:true,location:'local'})}))
  assert.equal(preflight.status,400);assert.match((await preflight.json()).error,/仅接受/)
  assert.equal(calls,0)
  const response=await api.resource(new Request('http://localhost/evaluations',{method:'POST',headers:{origin:'http://localhost','content-type':'application/json'},body:JSON.stringify({...start,sessionId:'s'})}))
  assert.equal(response.status,202);const {run}=await response.json();assert.equal(run.engine,'stability')
  const status=()=>call({action:'status',runId:run.runId})
  const stopHttp=await api.resource(new Request('http://localhost/evaluations',{method:'POST',headers:{origin:'http://localhost','content-type':'application/json'},body:JSON.stringify({sessionId:'s',action:'stop',runId:run.runId,confirmed:true})}))
  assert.equal(stopHttp.status,200,JSON.stringify(await stopHttp.clone().json()));const httpStop=await stopHttp.json();assert.equal(httpStop.accepted,true);assert.equal(httpStop.run.status,'stopping');assert.match(httpStop.note,/在途请求仍可能完成/)
  await assert.rejects(call({action:'stop',runId:run.runId,confirmed:true}),/停止信号已发送/)
  assert.deepEqual((await status()).progress,{completed:1,failed:0,elapsedMs:100})
  gate.resolve();await t.waitFor(async()=>{const row=await status();if(!['cancelled','incomplete','failed'].includes(row.status))throw Error('still running');assert.equal(row.status,'cancelled')})
  const done=await status();assert.equal(done.stabilityResult.errorRate,0);assert.equal(done.stabilityResult.stopReason,'manual');assert.equal(done.caseCoverage,undefined)
  assert.doesNotMatch(JSON.stringify(done),/SECRET|fixture|samples/)
  await assert.rejects(call(start));assert.equal(calls,1)
})
