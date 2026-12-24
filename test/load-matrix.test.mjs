import {test} from 'node:test'
import assert from 'node:assert/strict'
import {budgetFor,expandMatrix,preset,presets,previewMatrix,singleSubmission,validateLoads} from '../packages/testing/src/client/load-matrix.ts'
import {mixedPlan} from '../packages/testing/dsh/domain/batch-loads.js'
import {evaluationLoad} from '../packages/testing/dsh/domain/performance-evaluation.js'

const scope={sessionId:'s',location:'ssh',target:'e',catalogVersion:'v',modelConfig:'m'}
const fixed={...preset,mode:'fixed_prefix',levels:'2，4',lengths:'2K,4096',accuracy:'aime2024'}
const rows=[...expandMatrix(fixed),...expandMatrix(preset)]
const host=loads=>mixedPlan(loads,scope,{version:'v',cases:[]},r=>({performance:evaluationLoad(r)}),()=>[{id:'acc',threshold:0}])
function fixture(){
  const controller=new AbortController(),{signal}=controller,calls=[]
  const {sessionId,...other}=scope
  const plan={...other,port:2222,planId:'p',executes:false,...host(rows)}
  const batch={...other,port:2222,batchId:'b',items:plan.items.map(({load,dataset})=>({load,dataset,status:'queued'}))}
  async function request(url,init){
    assert.equal(url,'./evaluations');assert.equal(init.method,'POST');assert.equal(init.signal,signal)
    const body=JSON.parse(init.body);calls.push(body);assert.equal(body.sessionId,sessionId)
    return body.action==='batch_plan'?plan:{batch}
  }
  return {controller,calls,request,signal,plan,batch,review:()=>previewMatrix(request,{...scope,confirmed:true,oldPort:22},rows,signal)}
}
test('presets and custom matrix follow Host contract, first accuracy then length-major levels',()=>{
  for(const {fields} of presets){const loads=expandMatrix(fields);assert.deepEqual(budgetFor(loads),host(loads).budget)}
  assert.deepEqual(rows.slice(1,5).map(l=>[l.inputTokens,l.concurrency]),[[2048,2],[2048,4],[4096,2],[4096,4]])
  assert.deepEqual(budgetFor(rows),{accuracySamples:30,formalRequests:112,warmupRequests:12,targetTokens:2*(24*(2048+128+4096+128)+3*(2049+4097))})
  assert.deepEqual(budgetFor(rows),host(rows).budget)
})
test('malformed values, unsupported modes, duplicates and aggregate overages never reach HTTP',async()=>{
  const {request,signal,calls}=fixture()
  for(const change of [{levels:'1,1'},{levels:'2,,4'},{levels:'1e1'},{levels:'0'},{levels:'33'},{lengths:'16, 17, 18, 19, 20, 21, 22, 23'},{lengths:'2k,2048'},{output:'5K'},{prefixes:'5'},{accuracy:'mmlu'},{mode:'textvqa',requests:'33'}])assert.throws(()=>expandMatrix({...fixed,...change}))
  for(const loads of [[],[rows[0],rows[0]],[{...rows[1],ramp:true}],[{...rows[0],confirmed:true}],[{...rows[5],runId:'x'}],expandMatrix({...preset,levels:'1,2,4,8',requests:'1319'}),expandMatrix({...fixed,lengths:'128K',requests:'64'})])await assert.rejects(previewMatrix(request,scope,loads,signal))
  assert.throws(()=>validateLoads(Array(17).fill(rows[0])));assert.equal(calls.length,0)
})
test('preview checks scope, ordered loads, thresholds and exact budget before a one-shot confirmed start',async()=>{
  const {review,calls,request,signal}=fixture()
  const approval=await review();assert.equal(approval.cases[0][0].threshold,0)
  assert.deepEqual(calls,[{...scope,action:'batch_plan',loads:rows}])
  const submit=singleSubmission(approval);approval.loads[0].dataset='aime2026'
  const start=submit(request,signal)
  await assert.rejects(submit(request,signal));assert.equal(await start,'b')
  assert.deepEqual(calls.slice(1),[{...scope,action:'batch_start',loads:rows,planId:'p',confirmed:true}])
})
test('foreign sessions, reordered previews, missing warmups, malformed case IDs and expired scope fail closed',async()=>{
  for(const change of [{sessionId:'other'},{modelConfig:'other'},{target:'other'},{location:'local'},{port:-1},{catalogVersion:'past'},{planId:''},{executes:true},{items:host(rows).items.reverse()},{budget:{...budgetFor(rows),warmupRequests:0}},{items:host(rows).items.map(r=>({...r,cases:[{id:'',threshold:0}]}))}]){
    const {plan,review,calls}=fixture();Object.assign(plan,change);await assert.rejects(review());assert.equal(calls.length,1)
  }
})
test('failed receipt, lost response and abort cannot replay an old grant',async()=>{
  for(const mode of ['stale','lost','abort']){
    const {review,request,batch,calls,controller,signal}=fixture(),submit=singleSubmission(await review())
    if(mode==='stale')batch.port=22
    if(mode==='abort')controller.abort()
    await assert.rejects(submit(async(...args)=>{const result=await request(...args);if(mode==='lost')throw Error('lost');return result},signal))
    await assert.rejects(submit(request,signal),/重新预览/)
    assert.equal(calls.length,mode==='abort'?1:2)
  }
})

test('SLA matrix retains both thresholds, input lengths and full ramp costs',()=>{
  const loads=expandMatrix({...fixed,mode:'ramp',levels:'4',ttft:'80.5',tpot:'4'})
  assert.equal(loads.length,3)
  assert.equal(loads[2].slaTtftMs,80.5)
  assert.equal(loads[2].ramp,true)
  assert.deepEqual(host(loads).budget,budgetFor(loads))
  assert.throws(()=>expandMatrix({...fixed,mode:'ramp',ttft:'80'}))
})
