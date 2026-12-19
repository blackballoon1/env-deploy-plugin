import test from 'node:test'
import assert from 'node:assert/strict'
import {estimateStability,reviewStability} from '../packages/testing/src/client/stability-plan.ts'

const scope={sessionId:'test',modelConfig:'demo',catalogVersion:'active',location:'ssh',target:'evaluator'}
const load={durationSeconds:601,intervalSeconds:10,windowSeconds:60,maxConsecutiveErrors:3}
function fixture(start=async()=>({run:{runId:'test-run'}})){
  const calls=[],controller=new AbortController()
  const {sessionId,...remote}=scope
  const preview={...remote,port:2222,testType:'stability',planId:'preview',executes:false,stability:{...load},maxRequests:61}
  const request=async(url,init)=>{
    assert.equal(url,'./evaluations');assert.equal(init.method,'POST');assert.equal(init.signal,controller.signal)
    const body=JSON.parse(init.body);calls.push(body);assert.equal(body.sessionId,sessionId)
    return body.action==='plan'?preview:start()
  }
  return {calls,controller,preview,review:(change={})=>reviewStability(request,{...scope,confirmed:true,runId:'ignored'},{...load,...change},controller.signal)}
}
test('ceil budgets count partial intervals; invalid caps and ordering cannot reach the preview API',async()=>{
  assert.deepEqual(estimateStability(load),{maxRequests:61,windows:11})
  assert.deepEqual(estimateStability({...load,durationSeconds:86400,intervalSeconds:24,windowSeconds:600}),{maxRequests:3600,windows:144})
  const f=fixture()
  for(const bad of [{intervalSeconds:61},{durationSeconds:59},{windowSeconds:9},{durationSeconds:86401},{intervalSeconds:0},{maxConsecutiveErrors:21},{maxConsecutiveErrors:0},{durationSeconds:36001,windowSeconds:600},{durationSeconds:8641},{intervalSeconds:1.5},{durationSeconds:NaN}])await assert.rejects(f.review(bad))
  assert.deepEqual(f.calls,[])
})
test('preview does not transmit confirmation; start binds the exact reviewed scope and consumes approval once',async()=>{
  const f=fixture(),approval=await f.review({planId:'ignored',confirmed:true})
  assert.deepEqual(f.calls,[{...scope,action:'plan',testType:'stability',...load}])
  approval.stability.intervalSeconds=1
  assert.equal(await approval.start(f.controller.signal),'test-run')
  await assert.rejects(approval.start(f.controller.signal))
  assert.deepEqual(f.calls.slice(1),[{...scope,action:'start',testType:'stability',...load,confirmed:true,planId:'preview'}])
})
test('refuse stale, foreign or mismatched previews without launching requests',async()=>{
  for(const patch of [{testType:'accuracy'},{target:'foreign'},{catalogVersion:'new'},{modelConfig:'different'},{sessionId:'other'},{executes:true},{port:99999},{planId:''},{maxRequests:60},{stability:{...load,intervalSeconds:3}},{stability:{...load,additional:1}}]){
    const f=fixture();Object.assign(f.preview,patch)
    await assert.rejects(f.review());assert.equal(f.calls.length,1)
  }
})
test('aborted requests and uncertain replies never replay a submission',async()=>{
  const aborted=fixture();aborted.controller.abort();await assert.rejects(aborted.review());assert.equal(aborted.calls.length,0)
  for(const start of [async()=>{throw Error('lost')},async()=>({run:{runId:'other',modelConfig:'different'}}),async()=>({run:{}})]){
    const f=fixture(start),approval=await f.review()
    await assert.rejects(approval.start(f.controller.signal));await assert.rejects(approval.start(f.controller.signal))
    assert.equal(f.calls.length,2)
  }
})
