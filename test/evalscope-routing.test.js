import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createEvaluationService} from '../packages/testing/dsh/evaluation.js'
import {evaluationBindings} from '../packages/testing/dsh/evaluation-api.js'

test('EvalScope: shared HTTP and skill plan, bounded execution, no fallback or coverage',async t=>{
  const rootDir=await mkdtemp(join(tmpdir(),'engine-test-'))
  t.after(()=>rm(rootDir,{recursive:true,force:true}))
  await writeFile(join(rootDir,'allowed-model-configs.json'),'["demo"]')
  let executions=0,done
  const finished=new Promise(resolve=>{done=resolve})
  const service=createEvaluationService({rootDir,platform:'linux',executeRun:async run=>{
    executions++
    assert.equal(run.engine,'evalscope')
    return {failure:'performance-config'}
  },onUpdate:(_,run)=>{if(run.finishedAt)done(run)}})
  t.after(()=>service.dispose())
  const api=evaluationBindings(service,new Map(),{catalogs:{active:async()=>({version:'v1',cases:[]})},projects:{resolve:async()=>({key:'p'}),remember:async()=>{}}})
  const tool=api.tool({tools:{register:x=>x}})
  const call=input=>tool.execute(input,{agent:{session:{id:'one'}}})
  const http=async data=>api.resource(new Request('http://localhost/evaluations',{method:'POST',headers:{origin:'http://localhost','content-type':'application/json'},body:JSON.stringify({...data,sessionId:'one'})}))
  const input={engine:'evalscope',dataset:'evalscope_prompt',modelConfig:'demo',location:'local',testType:'performance',numPrompts:4,concurrency:2,catalogVersion:'v1'}
  assert.ok((await call({action:'options'})).engines.evalscope)
  for(const invalid of [{engine:'acsbench'},{engine:undefined},{dataset:'gsm8k'},{testType:'accuracy'},{concurrency:5},{numPrompts:257},{url:'http://example.com'},{performanceMode:'fixed_prefix'}]){
    await assert.rejects(call({...input,...invalid,action:'plan'}))
  }
  const real={...input,dataset:'evalscope_aime2024'}
  await assert.rejects(call({...real,action:'plan',numPrompts:31}),/30/)
  const preview=await call({...real,action:'plan'})
  assert.match(preview.note,/AIME 2024 前 4/)
  await assert.rejects(call({...input,action:'start',confirmed:true,planId:preview.planId}),/预览/)
  const plan=await (await http({...input,action:'plan'})).json()
  assert.equal(plan.executes,false);assert.deepEqual(plan.cases,[])
  const start={...input,action:'start',confirmed:true,planId:plan.planId}
  await assert.rejects(call({...start,numPrompts:5}),/预览/)
  await assert.rejects(call({...start,confirmed:false}),/明确/)
  assert.equal(executions,0)
  const launched=await call(start)
  assert.equal(launched.engine,'evalscope')
  const run=await finished
  assert.equal(run.caseCoverage,undefined);assert.match(run.error,/EvalScope/)
  assert.equal((await http(start)).status,400)
  assert.equal(executions,1)
})
