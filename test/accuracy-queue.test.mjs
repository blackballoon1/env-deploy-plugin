import test from 'node:test'
import assert from 'node:assert/strict'
import {batchDuration,initialSelection,isBatchActive,previewAccuracy,reusableDatasets,reusableLoads,startAccuracy,stopAccuracy} from '../packages/testing/src/client/accuracy-queue.ts'

const scope={sessionId:'one',modelConfig:'demo',location:'ssh',target:'eval',catalogVersion:'catalog-v1'}
const datasets=['gsm8k','aime2024']
function fixture(){
  const controller=new AbortController(),calls=[]
  const preview={...scope,planId:'id',executes:false,port:22,items:[{dataset:'gsm8k',cases:[{id:'acc',threshold:0}]},{dataset:'aime2024',cases:[]}]}
  const batch={...scope,batchId:'batch',port:22,status:'running',items:datasets.map(dataset=>({dataset,status:'queued'}))}
  const state={preview,batch}
  async function request(url,init){
    assert.equal(url,'./evaluations');assert.equal(init.method,'POST');assert.equal(init.signal,controller.signal)
    const input=JSON.parse(init.body);calls.push(input)
    if(input.action==='batch_plan')return state.preview
    if(state.disconnect)throw Error('断开')
    return {batch:state.batch}
  }
  const plan=(ids=datasets,source=scope,port)=>previewAccuracy(request,source,ids,controller.signal,port)
  const start=preview=>startAccuracy(request,preview,controller.signal)
  const stop=()=>stopAccuracy(request,scope.sessionId,'batch',controller.signal)
  return {state,calls,controller,plan,start,stop}
}

test('prefill preserves unavailable datasets for explicit removal, never falls back to a different dataset',()=>{
  assert.deepEqual(initialSelection('gsm8k'),['gsm8k'])
  assert.deepEqual(initialSelection('gsm8k',['aime2024','mmlu','gsm8k','aime2024']),['aime2024','mmlu','gsm8k'])
  assert.deepEqual(initialSelection('gsm8k',['mmlu']),['mmlu'])
})
test('preview has no confirmation, one POST starts the whole ordered batch, no polling',async()=>{
  const {calls,plan,start}=fixture()
  const preview=await plan()
  assert.deepEqual(calls,[{...scope,datasets,action:'batch_plan'}])
  assert.equal(preview.items[0].cases[0].threshold,0)
  assert.equal((await start(preview)).batchId,'batch')
  assert.deepEqual(calls.slice(1),[{...scope,datasets,action:'batch_start',planId:'id',confirmed:true}])
})
test('history reuse strips prior execution IDs and grants and requires a fresh preview',async()=>{
  const {calls,plan,state}=fixture()
  state.preview.items=state.preview.items.slice(0,1)
  await plan(['gsm8k'],{...state.batch,planId:'old',confirmed:true},22)
  assert.deepEqual(calls,[{...scope,datasets:['gsm8k'],action:'batch_plan'}])
  await assert.rejects(plan(['gsm8k'],state.batch,2222),/端口/)
})
test('invalid input cannot trigger a request',async()=>{
  const {calls,plan}=fixture()
  await assert.rejects(plan([]));await assert.rejects(plan(['gsm8k','gsm8k']));await assert.rejects(plan(datasets,{...scope,target:undefined}))
  assert.equal(calls.length,0)
})
test('reject unsafe previews, changed catalog, malformed rules and reordered datasets',async()=>{
  for(const change of [{planId:''},{executes:true},{catalogVersion:'new'},{target:'another'},{modelConfig:'another'},{items:[]},{items:[{dataset:'gsm8k',cases:[{id:'acc',threshold:200}]},{dataset:'aime2024',cases:[]}]},{items:datasets.toReversed().map(dataset=>({dataset,cases:[]}))}]){
    const {state,plan,calls}=fixture()
    Object.assign(state.preview,change)
    await assert.rejects(plan());assert.equal(calls.length,1)
  }
})
test('reject unexpected session, model, endpoint, scope, or batch item',async()=>{
  for(const change of [{batchId:''},{sessionId:'other'},{target:'eval2'},{port:23},{modelConfig:'other'},{catalogVersion:'other'},{items:[]}]){
    const {state,plan,start}=fixture();Object.assign(state.batch,change)
    await assert.rejects(start(await plan()),/不一致/)
  }
})
test('never replay a lost submission',async()=>{
  const {state,plan,start,calls}=fixture();state.disconnect=true
  await assert.rejects(start(await plan()),/断开/);assert.equal(calls.length,2)
})
test('unmount before confirmation does not submit or attempt a stop',async()=>{
  const {controller,plan,start,calls}=fixture();const preview=await plan();controller.abort()
  await assert.rejects(start(preview),{name:'AbortError'});assert.equal(calls.length,1)
})
test('stop is batch-specific, never cancels a run, and stopping still blocks reuse',async()=>{
  const {state,stop,calls}=fixture()
  await assert.rejects(stop(),/状态/)
  state.batch.status='stopping';assert.ok(isBatchActive(await stop()))
  assert.deepEqual(calls[1],{sessionId:'one',batchId:'batch',action:'batch_stop',confirmed:true})
  state.batch.batchId='other';await assert.rejects(stop(),/状态/)
})
test('failed, unstarted, and interrupted work stay distinct',()=>{
  const items=['completed','failed','incomplete','skipped','queued','interrupted'].map(status=>({dataset:status,status}))
  items.push({status:'skipped',dataset:'ambiguous',runId:'exists'})
  const batch={items,status:'interrupted'}
  assert.deepEqual(reusableDatasets(batch,'failed'),['failed','incomplete'])
  assert.deepEqual(reusableDatasets(batch,'unsubmitted'),['skipped','queued'])
  assert.deepEqual(reusableDatasets(batch,'all'),items.map(i=>i.dataset))
  for(const status of ['running','stopping'])for(const mode of ['failed','unsubmitted','all'])assert.deepEqual(reusableDatasets({...batch,status},mode),[])
})

const accuracy={testType:'accuracy',dataset:'gsm8k'}
const natural={testType:'performance',dataset:'gsm8k',concurrency:2,numPrompts:5}
const fixed={testType:'performance',performanceMode:'fixed_prefix',inputTokens:2048,outputTokens:128,multiPrefixes:2,concurrency:4,numPrompts:8}
function item(load,status,runId){return {load,dataset:load.dataset??'fixed_prefix',status,runId,confirmed:true,planId:'old'}}
const mixed={...scope,mode:'mixed',status:'interrupted',batchId:'old',items:[item(accuracy,'completed','r1'),item(natural,'failed','r2'),item(fixed,'interrupted'),item({...natural,concurrency:4},'skipped'),item(fixed,'queued','uncertain')]}
test('mixed history never feeds legacy retry; workload copies preserve order, same dataset and distinct settings',()=>{
  const all=reusableLoads(mixed,'all')
  assert.deepEqual(all,[accuracy,natural,fixed,{...natural,concurrency:4},fixed]);assert.notEqual(all[0],accuracy)
  assert.deepEqual(reusableLoads(mixed,'failed'),[natural]);assert.deepEqual(reusableLoads(mixed,'unsubmitted'),[{...natural,concurrency:4}])
  for(const mode of ['all','failed','unsubmitted']){
    assert.deepEqual(reusableDatasets(mixed,mode),[])
    assert.deepEqual(reusableDatasets({...mixed,mode:undefined},mode),[])
    assert.deepEqual(reusableLoads({...mixed,mode:undefined},mode),[])
    for(const status of ['running','stopping'])assert.deepEqual(reusableLoads({...mixed,status},mode),[])
  }
})
test('malformed mixed load invalidates the requested sequence instead of dropping or changing a step',()=>{
  for(const load of [undefined,{}, {...accuracy,dataset:'mmlu'}, {...accuracy,confirmed:true},{...natural,concurrency:10},{...natural,dataset:'textvqa',numPrompts:33},{...fixed,planId:'old'},{...fixed,ramp:true},{...fixed,multiPrefixes:8},{...fixed,outputTokens:0},{...fixed,inputTokens:262144,numPrompts:256}]){
    const bad=load?item(load,'skipped'):{dataset:'gsm8k',status:'skipped'}
    assert.deepEqual(reusableLoads({...mixed,items:[item(accuracy,'completed'),bad]},'all'),[])
  }
  assert.deepEqual(reusableLoads({...mixed,items:[{...item(natural,'failed'),dataset:'aime2024'}]},'failed'),[])
})
test('elapsed time uses completion only for finished work; lost tracking cannot imply a stop time',()=>{
  const createdAt='2026-01-01T00:00:00Z',finishedAt='2026-01-01T00:01:03Z'
  assert.equal(batchDuration({createdAt,status:'stopping'},Date.parse(finishedAt)),'1 分 3 秒')
  assert.equal(batchDuration({createdAt,status:'failed',finishedAt}),'1 分 3 秒')
  assert.equal(batchDuration({createdAt,status:'completed'}),'—')
  assert.match(batchDuration({createdAt,status:'interrupted',finishedAt}),/中断/)
})
