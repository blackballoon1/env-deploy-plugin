import test from 'node:test'
import assert from 'node:assert/strict'
import {evaluationBindings} from '../dsh/evaluation-api.js'

const base='http://localhost/model-deployment/evaluations'
test('button and skill use same session service; chat status omits bulk data',async()=>{
  const records=new Map(), run={runId:'one',status:'running',modelConfig:'cfg',dataset:'gsm8k',logs:['large'],metrics:[]}
  const service={async start(id,input,opts){assert.equal(id,'s1');assert.equal(input.confirmed,true);assert.deepEqual(opts.allowedTargets,['eval']);records.set(id,[run]);return run},async list(id){return records.get(id)??[]}}
  const api=evaluationBindings(service,new Map([['s1',['eval']]]));let tool
  api.tool({tools:{register(t){tool=t}}})
  const req=new Request(base,{method:'POST',headers:{origin:'http://localhost','content-type':'application/json'},body:JSON.stringify({sessionId:'s1',confirmed:true})})
  assert.equal((await api.resource(req)).status,202)
  assert.deepEqual((await (await api.resource(new Request(base+'?sessionId=s2'))).json()).runs,[])
  assert.deepEqual((await (await api.resource(new Request(base+'?sessionId=s1'))).json()).runs,[run])
  const status=await tool.execute({action:'status'},{agent:{session:{id:'s1'}}});assert.equal(status.runId,'one');assert.equal(status.logs,undefined)
})
test('disallow cross-origin starts and missing session',async()=>{
  const api=evaluationBindings({},new Map());assert.equal((await api.resource(new Request(base))).status,400)
  const response=await api.resource(new Request(base,{method:'POST',headers:{origin:'https://elsewhere','content-type':'application/json'},body:'{}'}));assert.equal(response.status,403)
})
