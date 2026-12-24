import {test} from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {reportRows} from '../packages/testing/src/client/report-model.ts'
import {suiteLoad,schedule,verifyPoint} from '../packages/testing/dsh/domain/evalscope-suite.js'
const built=await build({entryPoints:['packages/testing/src/client/report-reports.ts'],format:'esm',bundle:true,write:false})
const {reportDocument}=await import('data:text/javascript;base64,'+Buffer.from(built.outputFiles[0].contents).toString('base64'))
const source='outputs/HIDDEN/score.json'
const run={sessionId:'s',runId:'HIDDEN',testType:'accuracy',status:'completed',exitCode:0,createdAt:'2026-01-01T01:00:00Z',modelConfig:'HIDDEN',location:'ssh',target:'HIDDEN',logs:['HIDDEN'],dataset:'aime2024',metrics:[{metric:'accuracy',value:50,dataset:'aime2024',source}],evidence:{source,expected:30,correct:15,valid:30,splitSha256:'9caf1c9710b8f7c32fe4718c6d5759ad56fdc77c56ccb055ee4bffe87978f507'},caseCoverage:{planned:1,modelConfig:'HIDDEN',catalogVersion:'HIDDEN',cases:[{id:'HIDDEN',kind:'accuracy',dataset:'aime2024',scope:'full',threshold:55,status:'passed'}]}}
test('delivery refuses unverified binding and redacts identifiers',()=>{
 const result=reportRows([run,{...run,runId:'bad',status:'incomplete',dataset:'mmlu',metrics:[{...run.metrics[0],dataset:'mmlu',value:99}],caseCoverage:{...run.caseCoverage,planned:1,cases:[{...run.caseCoverage.cases[0],id:'private'}]}}],'s')
 const doc=reportDocument(result)
 assert.equal(doc.sections.filter(section=>section.heading==='运行总览').length,1)
 assert.match(doc.summary.join(' '),/通过 0/)
 assert.doesNotMatch(JSON.stringify(doc),/HIDDEN|private|outputs\/|mmlu|runId|target|logs/)
})
test('malformed or absent stability and empty reports cannot be misrepresented',()=>{
 const invalid={durationSeconds:10,elapsedMs:10000,intervalSeconds:5,windowSeconds:10,maxConsecutiveErrors:2,completed:2,failed:1,stopReason:'manual',trendPct:null,errors:{http:1},windows:[{index:0,completed:1,failed:0,meanMs:100,p95Ms:100}]}
 assert.throws(()=>reportDocument([]));assert.throws(()=>reportDocument([],[invalid]))
})

function fixedRun(c,extra={}){
 const performance=suiteLoad({strategy:'fixed',source:'gsm8k',levels:[c],scenario:'none',lengths:[131072],weights:[100],output:1024,exact:true,count:c*3,...extra},true)
 const point=schedule(performance).next().value
 const stats={avg:6,p50:5,p90:8,p95:10,p99:12}
 const input=performance.suite.lengths[0]
 const row=verifyPoint(performance.suite,point,{ttft:stats,tpot:stats,e2e:stats,identity:c.toString(16).padStart(64,'0'),
   count:point.count,concurrency:c,success:point.count,input,buckets:[{tokens:input,n:point.count,ttft:stats,tpot:stats}],
   output:1024,rps:4,throughput:c*2,totalRate:1424,cache:25})
 return {sessionId:'s',runId:'HIDDEN'+c,modelConfig:'HIDDEN',location:'local',testType:'performance',engine:'evalscope',
   dataset:'evalscope_suite',performance,suiteResult:{rows:[row]},status:'completed',exitCode:0,createdAt:'2026-01-01',
   commandInputs:{0:{url:'http://HIDDEN/v1/chat/completions',model:'HIDDEN',thinkingKey:'thinking',maxPromptLength:131072}}}
}
test('128K → 1K keeps three independent levels in one section with redacted commands',()=>{
 const rows=reportRows([fixedRun(128),fixedRun(32),fixedRun(64)],'s')
 for(const expanded of [false,true]){
   const doc=reportDocument(rows,[],new Date(),expanded,'vllm serve /HIDDEN --api-key HIDDEN --tensor-parallel-size 8 --host HIDDEN')
   const items=doc.sections.filter(s=>s.heading.startsWith('性能测试'))
   assert.equal(items.length,1)
   assert.deepEqual(items[0].tables[0].rows.map(r=>parseInt(r[0])),[32,64,128])
   assert.deepEqual(items[0].charts[0].points.map(p=>p.c),[32,64,128])
   const json=JSON.stringify(doc)
   assert.doesNotMatch(json,/HIDDEN|api-key|--host/)
   assert.match(json,/vllm serve .*--tensor-parallel-size 8/)
   for(const c of [32,64,128])assert.ok(json.includes('--parallel '+c+' --number '+c*3+' --warmup-num '+c))
 }
})
test('different lengths and services stay separate, repeat runs remain visible',()=>{
 const second=fixedRun(64)
 second.commandInputs[0].url='http://other/v1/chat/completions'
 const rows=reportRows([fixedRun(32),{...fixedRun(32),runId:'again'},second,fixedRun(128,{lengths:[8192]})],'s')
 const doc=reportDocument(rows)
 const items=doc.sections.filter(s=>s.heading.startsWith('性能测试'))
 assert.equal(items.length,3)
 assert.equal(items[0].tables[0].rows.length,2)
 assert.equal(items[0].charts.length,0)
 assert.doesNotMatch(JSON.stringify(doc),/服务启动命令|HIDDEN|http:/)
})
