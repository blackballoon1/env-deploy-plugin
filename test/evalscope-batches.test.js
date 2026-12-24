import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createEvaluationService} from '../packages/testing/dsh/evaluation.js'
import {evaluationBindings} from '../packages/testing/dsh/evaluation-api.js'
import {renderEvaluation} from '../packages/testing/dsh/tools/evaluation-output.js'
import {batchRows} from '../packages/testing/src/client/report-model.ts'

const target='ssh-'+'a'.repeat(32)
const scope={modelConfig:'demo',target,location:'ssh',catalogVersion:'v1'}
const base={serviceUrl:'http://113.46.2.168/v2/infer/11111111-1111-4111-8111-111111111111',strategy:'curve',source:'gsm8k',weights:[100],exact:true,thinking:false}
const short={...base,scenario:'none',levels:[64,128,256,384,512,768],lengths:[512],output:20,countMultiplier:3}
const long={...base,scenario:'single',share:90,levels:[32,48,64,128],lengths:[131072],output:1024,count:960,largeBudget:true}
async function setup(t,hook=()=>{}){
  const rootDir=await mkdtemp(join(tmpdir(),'suite-batch-')),sent=[]
  let running=false
  const service=createEvaluationService({rootDir,executeRun:async run=>{
    assert.equal(running,false);running=true
    const {point:p,suite:s}=run.performance
    sent.push([p.c,p.count,p.warmupNum]);await hook(p);running=false
    const stats={avg:6,p50:5,p90:8,p95:10,p99:12},input=s.lengths[0]
    return {point:{ttft:stats,tpot:stats,e2e:stats,identity:'a'.repeat(64),count:p.count,concurrency:p.c,success:p.count,input,buckets:[{tokens:input,n:p.count,ttft:stats,tpot:stats}],output:s.output,rps:4,throughput:400,totalRate:1424,cache:null}}
  }})
  t.after(async()=>{service.dispose();await rm(rootDir,{recursive:true,force:true,maxRetries:3})})
  const api=evaluationBindings(service,new Map([['one',[{target,hostname:'machine',username:'user',port:22}]]]),{catalogs:{active:async()=>({version:'v1',cases:[]})},projects:{resolve:async()=>({key:'p'}),remember:async()=>{},members:async()=>[]}})
  const tool=api.tool({tools:{register:x=>x}})
  const call=input=>tool.execute(input,{agent:{session:{id:'one'}}})
  const plan=suites=>call({...scope,action:'batch_plan',suites})
  const start=(suites,planId)=>call({...scope,action:'batch_start',suites,planId,confirmed:true})
  const finish=async()=>{
    await t.waitFor(async()=>{const {batches}=await call({action:'batch_list'});assert.ok(batches.length&&batches.every(b=>b.finishedAt))},{timeout:5000,interval:10})
    return (await call({action:'batch_list'})).batches
  }
  return {api,service,tool,sent,call,plan,start,finish}
}

test('workbench reconciles a history read spanning a serial child handoff',async t=>{
  const gate=Promise.withResolvers()
  const {api,service,plan,start,finish,sent}=await setup(t,p=>p.c===128?gate.promise:undefined)
  const suites=[short],preview=await plan(suites)
  const {batches:[batch]}=await start(suites,preview.planId)
  try{
    await t.waitFor(()=>assert.ok(sent.some(([c])=>c===128)))
    const first=(await service.list('one')).find(r=>r.status==='completed')
    t.mock.method(service,'list',async()=>[{...first,status:'running',suiteResult:undefined}])
    const report=await (await api.resource(new Request(`http://localhost/evaluations?sessionId=one&reportBatch=${batch.batchId}`))).json()
    const [a,b]=report.batches[0].items
    for(const rows of [report.runs,report.batchRuns]){
      assert.equal(rows.length,2)
      assert.equal(rows.find(r=>r.runId===a.runId)?.status,'completed')
      assert.equal(rows.find(r=>r.runId===b.runId)?.status,'running')
    }
    assert.ok(batchRows(report.batches[0],report.batchRuns,'one')[0].verified)
  }finally{gate.resolve();await finish()}
})

test('two EvalScope scenarios, one grant, ten serial children with exact budgets',async t=>{
  const {tool,sent,plan,start,finish}=await setup(t)
  assert.ok(tool.parameters.properties.suites)
  const suites=[short,long],preview=await plan(suites)
  assert.deepEqual(preview.budget,{numPrompts:10176,preheat:2384,total:12560,tokens:547673088})
  assert.deepEqual(preview.items.map(i=>i.load.suite.count),[192,384,768,1152,1536,2304,960,960,960,960])
  await assert.rejects(start([short,{...long,count:961}],preview.planId))
  assert.equal(sent.length,0)
  const receipt=await start(suites,preview.planId)
  assert.deepEqual(receipt.batches.map(b=>b.items.length),[6,4])
  const text=renderEvaluation({action:'batch_start'},receipt)[0].text
  for(const b of receipt.batches)assert.ok(text.includes(b.batchId))
  const batches=await finish()
  assert.equal(batches.length,2)
  assert.deepEqual(batches.map(b=>[b.scenarioIndex,b.scenarioCount,b.items.length]),[[1,2,6],[2,2,4]])
  assert.ok(batches.every(b=>b.status==='completed'&&b.items.every(i=>i.status==='completed'&&i.runId)))
  assert.deepEqual(sent,preview.items.flatMap(({load:{suite:s}})=>[[s.levels[0],s.count,s.levels[0]]]))
  await assert.rejects(start(suites,preview.planId))
})

test('reuses only matching completed standalone results without mutating or running them again',async t=>{
  const {api,sent,call,plan,start,finish}=await setup(t),reuseRunIds=[]
  for(const c of [64,128]){
    const {countMultiplier,...single}=short
    const input={...scope,engine:'evalscope',dataset:'evalscope_suite',testType:'performance',suite:{...single,strategy:'fixed',levels:[c],count:c*countMultiplier}}
    const {planId}=await call({...input,action:'plan'})
    const {runId}=await call({...input,action:'start',planId,confirmed:true})
    await t.waitFor(async()=>assert.equal((await call({action:'status',runId})).status,'completed'))
    const result=await call({action:'status',runId});assert.deepEqual(JSON.parse(JSON.stringify(result)),result)
    reuseRunIds.push(runId)
  }
  await assert.rejects(plan([{...short,reuseRunIds:[reuseRunIds[1]]}]))
  const suites=[{...short,reuseRunIds},long],preview=await plan(suites)
  assert.deepEqual(preview.budget,{numPrompts:9600,preheat:2192,total:11792,tokens:547264512})
  await start(suites,preview.planId)
  const batch=(await finish()).find(b=>b.items.length===6)
  assert.deepEqual(batch.items.filter(i=>i.reused).map(i=>i.runId),reuseRunIds)
  const report=await (await api.resource(new Request(`http://localhost/evaluations?sessionId=one&reportBatch=${batch.batchId}`))).json()
  assert.equal(report.batchRuns?.length,6,report.error)
  assert.equal(report.batchRuns.filter(r=>!r.batchId).length,2)
  const rows=batchRows(batch,report.batchRuns,'one')
  assert.deepEqual(rows.map(r=>r.verified&&r.suite?.rows[0].c),short.levels)
  assert.equal(rows[0].metrics.find(m=>m.label.endsWith('E2E 吞吐')).value,1424)
  const legacy={...batch,mode:undefined}
  const shuffled=report.batchRuns.map(r=>({...r,performance:Object.fromEntries(Object.entries(r.performance).reverse())}))
  const restored=batchRows(legacy,shuffled,'one')
  assert.deepEqual(restored,rows)
  const changed=structuredClone(shuffled)
  changed[0].performance.numPrompts++
  assert.equal(batchRows(legacy,changed,'one').filter(r=>r.verified).length,5)
  const {build}=await import('esbuild')
  const result=await build({entryPoints:['packages/testing/src/client/report-reports.ts'],format:'esm',bundle:true,write:false})
  const {reportDocument}=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'))
  const doc=reportDocument(restored)
  assert.doesNotMatch(JSON.stringify(doc),/AISBench|缺少匹配记录|独立测量|11111111-/)
  const table=doc.sections.find(s=>s.heading==='EvalScope 并发档位汇总').tables[0]
  assert.deepEqual(table.rows.map(r=>Number(r[0])),short.levels)
  assert.equal(table.rows[0][table.headers.indexOf('E2E 吞吐 (tok/s)')],'1424')
  assert.equal(table.headers.length,8)
  assert.deepEqual(table.rows[0],['64','192','512','20','400','1424','6','6'])
  assert.ok(reportDocument(restored,[],new Date(),true).sections[1].tables[0].headers.includes('TTFT P95 (ms)'))
  assert.equal(sent.length,10)
  await assert.rejects(plan(suites))
})

test('rejects malformed matrices and halts later scenarios after failure',async t=>{
  const {plan,start,finish,sent}=await setup(t,()=>{throw Error('offline')})
  for(const bad of [{counts:[1]},{count:3000},{countMultiplier:0},{levels:[64,64]},{strategy:'sla'}])await assert.rejects(plan([{...short,...bad}]))
  await assert.rejects(plan([short,{...long,largeBudget:false}]))
  const suites=[{...base,scenario:'none',levels:[64,128],lengths:[512],counts:[193,385]},long]
  const {planId}=await plan(suites);await start(suites,planId)
  const items=(await finish()).flatMap(b=>b.items)
  assert.equal(sent.length,1);assert.equal(items.filter(i=>i.status==='skipped').length,5)
})

test('stopping a queued scenario does not interrupt the preceding one',async t=>{
  const gate=Promise.withResolvers()
  const {call,plan,start,finish,sent}=await setup(t,()=>gate.promise)
  const suites=[short,long],preview=await plan(suites)
  const {batches}=await start(suites,preview.planId)
  try{
    await call({action:'batch_stop',batchId:batches[1].batchId,confirmed:true})
  }finally{gate.resolve()}
  const done=await finish()
  assert.equal(done.find(b=>b.batchId===batches[0].batchId).status,'completed')
  assert.equal(done.find(b=>b.batchId===batches[1].batchId).status,'stopped')
  assert.equal(sent.length,6)
})
