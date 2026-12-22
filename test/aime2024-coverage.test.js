import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCaseCatalog } from '../packages/testing/dsh/case-catalog.js'
import { coverageSummary, planCases, verifiedScore } from '../packages/testing/dsh/case-coverage.js'
import { createEvaluationService } from '../packages/testing/dsh/evaluation.js'
import { evaluationBindings } from '../packages/testing/dsh/evaluation-api.js'

test('AIME 2024 verifies a historical run from original outputs without inference', async t => {
  const rootDir = await mkdtemp(join(tmpdir(),'aime-coverage-')); t.after(()=>rm(rootDir,{recursive:true,force:true}))
  const projectKey='project', catalogs=createCaseCatalog(rootDir), catalog=await catalogs.active(projectKey)
  assert.deepEqual(planCases(catalog,'aime2024','chat').map(c=>[c.id,c.scope,c.threshold]),[['ACC-AIME2024','full',null]])
  const legacy={...catalog,cases:catalog.cases.filter(c=>c.id!=='ACC-AIME2024')}
  const source='outputs/stamp/results/chat/aime2024.json'
  const metrics=[{source,dataset:'aime2024',metric:'accuracy',value:90}]
  const evidence={source,expected:30,valid:30,correct:27,splitSha256:'9caf1c9710b8f7c32fe4718c6d5759ad56fdc77c56ccb055ee4bffe87978f507'}
  assert.equal(verifiedScore('aime2024',metrics,{...evidence,valid:29}),null)
  assert.equal(verifiedScore('aime2024',metrics,{...evidence,splitSha256:'wrong'}),null)
  await writeFile(join(rootDir,'allowed-model-configs.json'),'[{"name":"chat","modelId":"demo","modelVersion":"v1.2","quantization":"W8A8","endpoint":"https://private.example"}]')
  let resolve, verification=0, execution=0, output={metrics}
  const finished=new Promise(r=>resolve=r)
  const service=createEvaluationService({rootDir,platform:'linux',executeRun:async(run,progress)=>{
    if(run.verifyExisting){verification++;return output}
    execution++;progress('collecting');return {metrics}
  },onUpdate:(_,run)=>{if(run.finishedAt)resolve(run)}})
  const old=await service.start('owner',{dataset:'aime2024',modelConfig:'chat',location:'local',confirmed:true},{catalog:legacy,projectKey})
  assert.equal(old.modelId,'demo')
  assert.equal(old.modelVersion,'v1.2')
  assert.equal(old.quantization,'W8A8')
  assert.equal(old.endpoint,undefined)
  await writeFile(join(rootDir,'allowed-model-configs.json'),'["chat"]')
  assert.equal((await finished).quantization,'W8A8')
  assert.equal(coverageSummary(catalog,[await finished],'chat').covered,0)
  await assert.rejects(service.verifyExisting('owner',old.runId,{catalog,projectKey:'another'}),/当前项目/)
  await assert.rejects(service.verifyExisting('owner',old.runId,{catalog,projectKey}),/产物不足/)
  output={metrics,evidence}
  const projects={resolve:async()=>({key:projectKey})}
  const api=evaluationBindings(service,new Map(),{catalogs,projects})
  const verify=confirmed=>api.resource(new Request('http://localhost/evaluations',{method:'POST',headers:{origin:'http://localhost','content-type':'application/json'},body:JSON.stringify({sessionId:'owner',action:'verify_existing',catalogVersion:catalog.version,runId:old.runId,confirmed})}))
  assert.equal((await verify(false)).status,400)
  const response=await verify(true);assert.equal(response.status,200)
  const {run:reviewed}=await response.json()
  assert.equal(reviewed.status,'completed')
  assert.deepEqual(reviewed.caseCoverage.cases.map(c=>c.status),['measured'])
  const coverage=coverageSummary(catalog,[reviewed,reviewed],'chat')
  assert.deepEqual(coverage.coveredIds,['ACC-AIME2024']);assert.equal(coverage.total,5)
  assert.deepEqual(coverage.byModule[0],{module:'精度',total:2,covered:1})
  assert.deepEqual(coverage.caseResults[0].samples,{expected:30,valid:30,correct:27})
  assert.equal(coverage.caseResults[0].runId,old.runId)
  assert.deepEqual(await service.verifyExisting('owner',old.runId,{catalog,projectKey}),reviewed)
  assert.equal(execution,1);assert.equal(verification,2)
})
