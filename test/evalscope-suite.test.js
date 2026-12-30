import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {boundaryVariation,suiteSummary,suiteLoad,schedule,replaySuite,verifyPoint} from '../packages/testing/dsh/domain/evalscope-suite.js'
import {createEvaluationService} from '../packages/testing/dsh/evaluation.js'
import {evaluationBindings} from '../packages/testing/dsh/evaluation-api.js'

const base={strategy:'sla',source:'gsm8k',levels:[4,8,16],ttft:10,cards:4,decodeCards:2}
function data(p,fail=false){
  const stats={avg:6,p50:5,p90:8,p95:fail?11:10,p99:12}
  return {ttft:stats,tpot:stats,e2e:stats,identity:'a'.repeat(64),count:p.count,concurrency:p.c,success:p.count,...(p.group==='natural'?{input:256}:{input:4096,buckets:[{tokens:4096,n:p.count,ttft:stats,tpot:stats}]}),output:100,rps:4,throughput:400,totalRate:1424,cache:null}
}
function simulate(spec,exceed){
  const load=suiteLoad(spec),it=schedule(load),rows=[]
  let next=it.next()
  while(!next.done){
    const p=next.value
    const row=verifyPoint(load.suite,p,data(p,exceed(p)))
    rows.push(row)
    next=it.next(row)
  }
  return {load,rows,...next.value}
}
test('boundary stability stays separate from SLA and excludes warmup',()=>{
  const result=simulate({...base,variationPct:5},p=>p.c===16)
  const {load,rows,highest}=result
  assert.ok(rows.every(r=>!r.warm&&r.warmupNum===r.c))
  assert.match(suiteSummary(load,rows,result),/稳定/)
  const row=rows.find(r=>!r.warm&&r.round===2)
  row.throughput=380
  assert.equal(boundaryVariation(load,rows,highest)[0].verdict,'波动超限')
  assert.equal(replaySuite(load,rows).highest,8)
  row.throughput=400
  row.tpot=null
  assert.equal(boundaryVariation(load,rows,highest)[0].verdict,'证据不足')
  assert.throws(()=>suiteLoad({...base,variationPct:0}))
})
test('suite validates budgets, output, cards, mixed lengths, dataset and thresholds',()=>{
  const load=suiteLoad(base)
  assert.equal(load.total,420)
  assert.equal(load.numPrompts,336)
  for(const change of [{levels:[1,1]},{levels:[1,4097]},{levels:[8,4]},{warmup:15},{count:8},{source:'aime'},
    {ttft:undefined},{ttftStat:'p80'},{cards:1},{output:1,tpot:3},{path:'/tmp'},{source:'repeat',scenario:'none',lengths:[512],weights:[100]},
    {scenario:'multi',lengths:[1024],weights:[90]},{scenario:'three',lengths:[131072],weights:[100],count:1024}]){
    assert.throws(()=>suiteLoad({...base,...change}))
  }
  const plan=suiteLoad({...base,scenario:'three',lengths:[1024,2048],weights:[60,40]})
  assert.equal(plan.total,1260)
  assert.deepEqual(plan.groups,['none','single','multi'])
})
test('SLA first violation, repeated boundary, replay, evidence gaps and PD denominators',()=>{
  const {load,rows,highest,firstFail}=simulate(base,p=>p.c===16)
  assert.equal(highest,8);assert.equal(firstFail,16)
  assert.deepEqual(rows.filter(r=>!r.warm).map(r=>r.c),[4,8,16,8,8])
  assert.equal(rows.reduce((n,r)=>n+r.count+r.warmupNum,0),220)
  assert.equal(rows[0].perCard,356);assert.equal(rows[0].perDecode,200)
  assert.equal(replaySuite(load,rows).highest,8)
  assert.throws(()=>replaySuite(load,rows.slice(1)))
  assert.throws(()=>replaySuite(load,rows.slice(0,-1)))
  assert.throws(()=>replaySuite(load,rows.map((r,i)=>i===1?{...r,success:0}:r)))
  assert.equal(simulate(base,p=>p.c===16||p.round===2&&p.c===8).highest,4)
  assert.equal(simulate(base,()=>true).highest,null)
  assert.equal(simulate({...base,ttftStat:'avg'},()=>true).highest,16)
  assert.equal(simulate({...base,strategy:'curve'},()=>true).rows.length,3)
  assert.equal(simulate({...base,scenario:'three',lengths:[4096],weights:[100]},p=>p.c===16&&p.group==='multi').highest,8)
})
async function setup(t,executeRun,suite=base){
  const rootDir=await mkdtemp(join(tmpdir(),'dsh-suite-'))
  await writeFile(join(rootDir,'allowed-model-configs.json'),'["demo"]')
  let done
  const finished=new Promise(resolve=>{done=resolve})
  const service=createEvaluationService({rootDir,platform:'linux',executeRun,onUpdate:(_,r)=>{if(r.finishedAt)done(r)}})
  t.after(async()=>{service.dispose();await rm(rootDir,{recursive:true,force:true})})
  const api=evaluationBindings(service,new Map(),{catalogs:{active:async()=>({version:'v1',cases:[]})},projects:{resolve:async()=>({key:'p'}),remember:async()=>{}}})
  const tool=api.tool({tools:{register:x=>x}})
  const call=input=>tool.execute(input,{agent:{session:{id:'one'}}})
  const input={engine:'evalscope',dataset:'evalscope_suite',modelConfig:'demo',location:'local',testType:'performance',catalogVersion:'v1',suite}
  const res=await api.resource(new Request('http://localhost/evaluations',{method:'POST',headers:{origin:'http://localhost','content-type':'application/json'},body:JSON.stringify({...input,sessionId:'one',action:'plan'})}))
  const plan=await res.json()
  assert.equal(plan.executes,false,plan.error);assert.deepEqual(plan.performance,suiteLoad(suite))
  const start={...input,action:'start',planId:plan.planId,confirmed:true}
  await assert.rejects(call({...start,suite:{...suite,output:4096}}))
  return {call,start,finished}
}
test('live counts ignore replayed and invalid frames, reset per stage and stay out of verified rows',async t=>{
  const {promise:ready,resolve:enter}=Promise.withResolvers()
  const {promise:hold,resolve:resume}=Promise.withResolvers()
  const {call,start,finished}=await setup(t,async (run,progress)=>{
    const p=run.performance.point
    assert.equal(run.suiteLive.completed,undefined)
    if(!p.index){
      const live={completed:3,warm:2,failed:0,elapsedMs:9000,rate:123,ttft:45,private:'secret'}
      for(const patch of [{},{completed:2},{completed:9999},{failed:5},{completed:4,warm:0}])
        progress('evaluating',{live:{...live,...patch}})
      enter()
      await hold
    }
    return {point:data(p)}
  })
  const {runId}=await call(start)
  await ready
  try{
    const status=await call({action:'status',runId})
    assert.equal(status.suiteLive.completed,3)
    assert.equal(status.suiteLive.rate,123)
    assert.equal(status.suiteLive.private,undefined)
    assert.equal(status.suiteResult.rows.length,0)
  }finally{resume()}
  const final=await finished
  assert.equal(final.status,'completed',final.error)
  assert.equal(final.suiteLive,undefined)
  assert.ok(final.suiteResult.rows.every(row=>!row.live))
})
test('768 concurrency survives HTTP plan, start, worker dispatch and report replay',async t=>{
  const sent=[]
  const {call,start,finished}=await setup(t,async run=>{
    const point=run.performance.point
    sent.push([point.c,point.warmupNum,point.count])
    return {point:data(point)}
  },{strategy:'fixed',levels:[768],source:'custom'})
  assert.equal(sent.length,0)
  const {engines}=await call({action:'options'})
  assert.equal(engines.evalscope.suiteLimits.maxConcurrency,4096)
  assert.equal(engines.evalscope.suiteLimits.maxRequests,262144)
  await call(start)
  const final=await finished
  assert.equal(final.status,'completed',final.error)
  assert.deepEqual(sent,[[768,768,3072]])
  assert.equal(replaySuite(final.performance,final.suiteResult.rows).rows[0].success,3072)
})
test('large suites enforce per-stage and aggregate limits including warmup',()=>{
  const fixed={strategy:'fixed',source:'custom',levels:[4096]}
  assert.equal(suiteLoad({...fixed,count:32768,warmup:4096}).total,36864)
  for(const bad of [{count:32769},{warmup:4097},{count:4095},{levels:[4097]}]){
    assert.throws(()=>suiteLoad({...fixed,...bad}))
  }
  const curve={strategy:'curve',source:'custom',levels:[1,2,4,8,16,32,768,4096],count:28672,warmup:4096}
  assert.equal(suiteLoad(curve).total,262144)
  assert.throws(()=>suiteLoad({...curve,count:28673,largeBudget:true}),/262144/)
  const result=simulate({...base,levels:[1,256,512,768,1024],refine:true},p=>p.c>768)
  assert.equal(replaySuite(result.load,result.rows).highest,768)
})
test('zero traffic preview and one confirmed parent run through HTTP and tool',async t=>{
  let calls=0
  const {call,start,finished}=await setup(t,async run=>{
    calls++
    const p=run.performance.point
    return {point:data(p,p.c===16)}
  })
  assert.equal(calls,0)
  const initial=await call(start)
  const final=await finished
  assert.equal(final.status,'completed',final.error)
  assert.equal(final.suiteResult.highest,8);assert.equal(calls,5)
  assert.equal(final.caseCoverage,undefined)
  const status=await call({action:'status',runId:initial.runId})
  assert.equal(status.suiteResult.rows.length,5)
  await assert.rejects(call(start))
})
test('stop during native warmup and measurement prevents the next stage',async t=>{
  let release,entered,calls=0
  const active=new Promise(resolve=>{entered=resolve})
  const {call,start,finished}=await setup(t,async run=>{
    calls++;entered()
    await new Promise(resolve=>{release=resolve})
    return {point:data(run.performance.point)}
  })
  const {runId}=await call(start)
  await active
  await call({action:'stop',runId,confirmed:true})
  release()
  assert.equal((await finished).status,'cancelled')
  assert.equal(calls,1)
})
test('missing worker evidence stops without capacity claim',async t=>{
  let calls=0
  const {call,start,finished}=await setup(t,async()=>{calls++;return {failure:'suite-request'}})
  await call(start)
  const r=await finished
  assert.equal(r.status,'incomplete')
  assert.equal(r.suiteResult.highest,undefined)
  assert.equal(calls,1)
})

test('alignment error includes bounded numeric details and stops before the next stage',async t=>{
  let calls=0
  const {call,start,finished}=await setup(t,async()=>{
    calls++
    return {failure:'suite-input',sample:1,target:131072,actual:131071,trace:'private prompt'}
  })
  await call(start)
  const result=await finished
  assert.equal(result.status,'incomplete')
  assert.match(result.error,/并发 4 .*正式.*目标 131072.*131071.*偏差 -1 token/)
  assert.doesNotMatch(result.logs.join(''),/private/)
  assert.equal(calls,1)
})

const direct={
  strategy:'sla',source:'gsm8k',scenario:'single',lengths:[131072],weights:[100],share:90,
  output:1024,exact:true,thinking:false,ttft:10000,tpot:25,rounds:4,refine:true,largeBudget:true,
  levels:[1,2,4,8,16,32,64,128,256],serviceUrl:'http://113.46.2.168/v2/infer/11111111-2222-3333-4444-555555555555'
}
test('direct SLA binds service to preview, refines concurrency and repeats three times',async t=>{
  const rootDir=await mkdtemp(join(tmpdir(),'dsh-direct-'))
  let done,calls=0
  const finished=new Promise(resolve=>{done=resolve})
  const service=createEvaluationService({rootDir,onUpdate:(_,r)=>{if(r.finishedAt)done(r)},executeRun:async run=>{
    calls++
    const p=run.performance.point
    assert.equal(run.performance.suite.serviceUrl,direct.serviceUrl+'/v1/chat/completions')
    const row=data(p)
    if(p.c>173)row.tpot={avg:24,p50:23,p90:24,p95:26,p99:27}
    row.output=1024;row.input=131072;row.buckets[0].tokens=row.input
    return {point:row}
  }})
  t.after(async()=>{service.dispose();await rm(rootDir,{recursive:true,force:true})})
  const api=evaluationBindings(service,new Map([['one',[{target:'bench',port:22}]]]))
  const tool=api.tool({tools:{register:x=>x}})
  const call=input=>tool.execute(input,{agent:{session:{id:'one'}}})
  const input={engine:'evalscope',dataset:'evalscope_suite',modelConfig:'DeepSeek-V4.1-Flash',location:'ssh',target:'bench',testType:'performance',suite:direct}
  await assert.rejects(call({...input,action:'plan',target:'unknown'}))
  await assert.rejects(call({...input,action:'plan',modelConfig:'../foo'}))
  await assert.rejects(call({...input,action:'plan',suite:base}))
  const plan=await call({...input,action:'plan'})
  assert.equal(plan.executes,false)
  assert.equal(calls,0)
  assert.equal(plan.performance.total,23020)
  assert.equal(schedule(plan.performance).next().value.warmupNum,1)
  const fixedWarmup=suiteLoad({...direct,warmup:256})
  assert.equal(fixedWarmup.total,30192)
  assert.equal(schedule(fixedWarmup).next().value.warmupNum,256)
  assert.deepEqual(suiteLoad(fixedWarmup.suite),fixedWarmup)
  const mixed=suiteLoad({...direct,scenario:'multi',prefixes:4,lengths:[4096,8192],weights:[50,50]})
  assert.equal(schedule(mixed).next().value.warmupNum,1)
  const start={...input,action:'start',planId:plan.planId,confirmed:true}
  await assert.rejects(call({...start,suite:{...direct,serviceUrl:direct.serviceUrl.replace('.168/','.169/')}}))
  await call(start)
  const final=await finished
  assert.equal(final.status,'completed',final.error)
  assert.equal(final.suiteResult.highest,173)
  const rows=final.suiteResult.rows
  assert.ok(rows.every(r=>!r.warm&&r.warmupNum===r.c))
  assert.deepEqual(rows.filter(r=>!r.warm&&r.c===173).map(r=>r.round),[1,2,3,4])
  assert.equal(replaySuite(plan.performance,rows).highest,173)
  assert.ok(rows.at(-1).cursor+rows.at(-1).count<=plan.performance.total)
})
test('direct mode rejects credentials, non-public destinations and implicit large budgets',()=>{
  for(const ip of ['127.0.0.1','169.254.169.254','10.0.0.5','100.64.0.1','localhost','user@8.8.8.8','0x7f.0.0.1','8.8.8.8:8080'])
    assert.throws(()=>suiteLoad({...direct,serviceUrl:direct.serviceUrl.replace('113.46.2.168',ip)}))
  for(const suffix of ['?key=secret','#x','/other','/../models'])
    assert.throws(()=>suiteLoad({...direct,serviceUrl:direct.serviceUrl+suffix}))
  assert.throws(()=>suiteLoad({...direct,largeBudget:false}))
})

test('OpenAI-compatible service accepts ports and slash IDs without any saved models',async t=>{
  const rootDir=await mkdtemp(join(tmpdir(),'openai-direct-'))
  const service=createEvaluationService({rootDir})
  t.after(async()=>{await service.dispose();await rm(rootDir,{recursive:true,force:true})})
  const opts={sshTargets:[{target:'bench',port:22}]}
  const suite={strategy:'fixed',source:'gsm8k',levels:[1],serviceUrl:'http://10.1.2.3:8000'}
  const input={engine:'evalscope',dataset:'evalscope_suite',testType:'performance',modelConfig:'/models',location:'ssh',target:'bench',suite}
  const plan=service.planPrompt('one',input,opts)
  assert.equal(plan.modelConfig,'/models')
  assert.equal(plan.performance.suite.serviceUrl,'http://10.1.2.3:8000/v1/chat/completions')
  assert.equal(plan.executes,false)
  for(const suffix of ['','/','/v1','/v1/','/v1/chat/completions']){
    const value=suiteLoad({...suite,serviceUrl:'https://llm.example.com:8443'+suffix})
    assert.equal(value.suite.serviceUrl,'https://llm.example.com:8443/v1/chat/completions')
  }
  for(const modelConfig of ['../escape','/','a/../b','a//b','/a?token','a\\b']){
    assert.throws(()=>service.planPrompt('one',{...input,modelConfig},opts))
  }
  for(const url of ['127.0.0.1','169.254.169.254','10.0.0.1:65536','user@10.1.2.3','0x7f.0.0.1','localhost','10.1.2.3/v1?key=x','10.1.2.3/other','10.1.2.3:0']){
    assert.throws(()=>suiteLoad({...suite,serviceUrl:'http://'+url}))
  }
  await assert.rejects(service.start('one',{...input,suite:{...suite,serviceUrl:'http://10.1.2.3:8001'},planId:plan.planId,confirmed:true},opts))
})
