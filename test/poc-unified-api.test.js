import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createCaseCatalog} from '../packages/testing/dsh/case-catalog.js'
import {createCaseRecords} from '../packages/testing/dsh/case-management.js'
import {createEvaluationService} from '../packages/testing/dsh/evaluation.js'
import {evaluationBindings} from '../packages/testing/dsh/evaluation-api.js'

test('current built-in baseline: manual reliability, new fixed rule via HTTP, chat activation, no retroactive credit or inference',async t=>{
  const root=await mkdtemp(join(tmpdir(),'poc-unified-'));t.after(()=>rm(root,{recursive:true,force:true}))
  const catalogs=createCaseCatalog(root),records=createCaseRecords(root),projects={resolve:async()=>({key:'proj'}),members:async()=>[]}
  await writeFile(join(root,'allowed-model-configs.json'),'["fixture_chat"]')
  let executions=0
  const service=createEvaluationService({rootDir:root,platform:'linux',executeRun:async()=>{executions++;throw Error('unexpected inference')}});t.after(()=>service.dispose())
  const api=evaluationBindings(service,new Map(),{catalogs,records,projects})
  const tool=api.tool({tools:{register:x=>x}}),chat=args=>tool.execute(args,{agent:{session:{id:'s'}}})
  const post=args=>api.resource(new Request('http://localhost/evaluations',{method:'POST',headers:{origin:'http://localhost','content-type':'application/json'},body:JSON.stringify({sessionId:'s',...args})}))
  const original=(await chat({action:'catalog'})).active
  const cfg={catalogVersion:original.version,modelConfig:'fixture_chat'}
  const entry={...cfg,caseId:'REL-001',action:'record_case',confirmed:true,record:{state:'completed',verdict:'measured',operator:'test',method:'external',evidence:'report #12',note:'observed',executedAt:'2024-01-01T00:00:00Z'}}
  assert.equal((await post(entry)).status,200)
  const rule={performanceMode:'fixed_prefix',inputTokens:1024,outputTokens:16,scenario:'single',multiPrefixes:2,concurrency:2,numPrompts:4,metrics:['ttftMeanMs','requestsPerSecond']}
  const draft=await (await post({action:'rule_preview',catalogVersion:cfg.catalogVersion,caseId:'PERF-001',performanceRule:rule})).json()
  assert.match(draft.version,/^rules-/);assert.equal((await chat({action:'coverage',...cfg})).covered,1)
  await chat({action:'activate',catalogVersion:draft.version,confirmed:true})
  const current=await chat({action:'coverage',modelConfig:cfg.modelConfig});assert.equal(current.covered,0);assert.equal(current.automaticSupported,3)
  const {scenario,metrics,...load}=rule
  const plan=await chat({action:'plan',modelConfig:cfg.modelConfig,testType:'performance',location:'local',...load})
  assert.deepEqual(plan.performancePlan.matched.map(x=>x.id),['PERF-001']);assert.equal(plan.executes,false)
  assert.equal((await post(entry)).status,400)
  const past=await chat({...cfg,caseId:'REL-001',action:'case_history'});assert.equal(past.history[0].evidence,'report #12')
  await chat({action:'activate',catalogVersion:'builtin',confirmed:true})
  const restored=await chat({action:'coverage',modelConfig:'fixture_chat'});assert.equal(restored.covered,1);assert.equal(restored.passRate,null);assert.equal(executions,0)
})
