// Explicit offline cross-language smoke test: DSH_TEST_PYTHON=/path/to/python node --test test/sla-ramp-worker.integration.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {mkdtemp, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createEvaluationService, readEvaluationWorker} from '../packages/testing/dsh/evaluation.js'

test('real Python ramp summary crosses the host protocol, stops at SLA and survives persistence',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'ramp-adapter-'));t.after(()=>rm(dir,{recursive:true,force:true}))
  await writeFile(join(dir,'allowed-model-configs.json'),'["fixture_chat"]')
  const fixture=fileURLToPath(new URL('./fixtures/sla-ramp-transcript.py',import.meta.url));let done
  const finished=new Promise(resolve=>done=resolve)
  const service=createEvaluationService({rootDir:dir,platform:'linux',executeRun:async(run,progress,signal)=>{
    const child=spawn(process.env.DSH_TEST_PYTHON||'python3',['-I',fixture,run.runId],{stdio:['ignore','pipe','pipe']})
    return readEvaluationWorker(child,progress,signal,15000)
  },onUpdate:(_,r)=>{if(r.finishedAt)done(r)}})
  const request={testType:'performance',performanceMode:'fixed_prefix',location:'local',modelConfig:'fixture_chat',inputTokens:64,outputTokens:8,multiPrefixes:2,numPrompts:4,concurrency:4,ramp:true,slaTtftMs:10,slaTpotMs:10}
  const plan=await service.planFixed('s',request,{});assert.deepEqual(plan.levels,[1,2,4]);assert.equal(plan.formalRequests,36)
  const run=await service.start('s',{...request,confirmed:true,planId:plan.planId});await finished
  const record=await createEvaluationService({rootDir:dir}).get('s',run.runId)
  assert.equal(record.status,'completed',record.error);assert.equal(record.rampResult.stopReason,'sla_exceeded');assert.equal(record.rampResult.highestPassingConcurrency,1)
  assert.deepEqual(record.rampResult.levels.map(x=>[x.concurrency,x.passed,x.groups.length]),[[1,true,3],[2,false,3]])
})
