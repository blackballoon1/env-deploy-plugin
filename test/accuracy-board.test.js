import {test} from 'node:test'
import assert from 'node:assert/strict'
import {accuracyBoard} from '../packages/testing/src/client/accuracy-board.ts'

const scope={modelConfig:'model',catalogVersion:'v1',sessionId:'s',location:'ssh',target:'host'}
const dataset='aime2024', source='outputs/run/summary.json'
const catalog={version:'v1',cases:[80,90].map((threshold,i)=>({id:String(i),dataset,kind:'accuracy',scope:'full',threshold}))}
const pending={capability:'supported',state:'pending',verdict:null}
const completed={...pending,state:'completed',verdict:'failed'}
const stats=(a,b)=>({...scope,rows:[{id:'0',...a},{id:'1',...b}]})
const view=(coverage,runs=[])=>accuracyBoard([dataset],scope,catalog,coverage,runs,22)[0]
function result(day,correct){
  return {...scope,caseCoverage:scope,testType:'accuracy',engine:'aisbench',dataset,port:22,runId:`r${day}`,createdAt:`2026-12-0${day}`,status:'completed',metrics:[{metric:'accuracy',value:100*correct/30,source,dataset}],evidence:{expected:30,valid:30,correct,source,splitSha256:'9caf1c9710b8f7c32fe4718c6d5759ad56fdc77c56ccb055ee4bffe87978f507'}}
}
test('latest and previous scores retain zero and all confirmed thresholds and isolate the worker',()=>{
  const foreign=[{sessionId:'other'},{modelConfig:'x'},{port:23},{target:'else'},{catalogVersion:'v2'},{engine:'evalscope'},{caseCoverage:null}]
  const row=view(stats(completed,pending),[result(1,0),result(2,24),...foreign.map((patch,i)=>({...result(3,30),runId:'x'+i,...patch}))])
  assert.equal(row.previous.score,0);assert.equal(row.latest.score,80);assert.equal(row.count,30)
  assert.deepEqual(row.thresholds,[{value:80,gap:0},{value:90,gap:-10}]);assert.equal(row.failed,true)
})
test('invalid latest evidence cannot backfill a score or become an untested item',()=>{
  const row=view(stats(pending,pending),[result(1,30),{...result(2,24),metrics:[]}])
  assert.equal(row.latest.score,null);assert.equal(row.previous.score,100);assert.equal(row.pending,false);assert.equal(row.failed,false)
  assert.equal(row.thresholds[0].gap,null)
})
test('missing, mixed, blocked, stale or unverified states never authorize quick selection',()=>{
  assert.equal(view(stats(pending,pending)).pending,true)
  for(const state of ['blocked','excluded','error','running','unverified'])assert.equal(view(stats(completed,{...pending,state})).failed,false)
  for(const c of [undefined,{...stats(completed,pending),modelConfig:'x'},{...stats(pending,pending),catalogVersion:'other'},stats({...pending,capability:'partial'},pending),stats({...completed,verdict:'measured'},pending)]){
    assert.equal(view(c).pending,false);assert.equal(view(c).failed,false)
  }
})
