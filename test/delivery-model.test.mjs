import {test} from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {reportRows} from '../packages/testing/src/client/report-model.ts'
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
