import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp,writeFile,rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bindCases,finishCases,coverageSummary,planCases,verifiedScore } from '../packages/testing/dsh/case-coverage.js'
import { createEvaluationService } from '../packages/testing/dsh/evaluation.js'
const c = {id:'a',title:'门槛',kind:'accuracy',dataset:'gsm8k',scope:'full',threshold:85}
const catalog = {version:'v1',source:'builtin',name:'test',cases:[c,{...c,id:'b',threshold:0},{...c,id:'c',threshold:null},{...c,id:'p',kind:'performance'}]}
const source = 'outputs/stamp/results/chat/gsm8k.json'
const evidence = {source,expected:1319,valid:1319,correct:0,splitBlob:'e4c2ff4942b9a78bd74f04141224c11e28d12dc9'}
const metric = {source,dataset:'gsm8k',metric:'accuracy',value:0}
const base = {testType:'accuracy',modelConfig:'chat',dataset:'gsm8k',status:'completed',evidence,metrics:[metric],caseCoverage:bindCases(catalog,'gsm8k','chat')}
test('threshold failures and threshold-free measurements count; repeats, other models, other versions and legacy unbound runs do not inflate coverage',()=>{
  const run = finishCases(base)
  assert.deepEqual(run.caseCoverage.cases.map(c=>c.status), ['failed','passed','measured'])
  assert.equal(run.caseCoverage.covered,3)
  assert.deepEqual(planCases(catalog,'mmlu','chat'),[])
  const result = coverageSummary(catalog,[run,run,{...run,caseCoverage:undefined}], 'chat')
  assert.deepEqual(result.coveredIds,['a','b','c']); assert.equal(result.total,4)
  assert.deepEqual(result.byKind.accuracy,{total:3,covered:3}); assert.equal(result.byKind.performance.covered,0)
  assert.equal(coverageSummary({...catalog,version:'v2'},[run],'chat').covered,0)
  assert.equal(coverageSummary({...catalog,source:'project'},[run],'chat').covered,0)
  assert.equal(coverageSummary(catalog,[run],'other').covered,0)
  assert.equal(coverageSummary(catalog,[{...run,evidence:null}],'chat').covered,0)
})
test('requires pinned split, target dataset and unambiguous complete percentage evidence',()=>{
  for(const [dataset,metrics,ev] of [['math500',[metric],evidence],['gsm8k',[{...metric,dataset:'gsm8k_train'}],evidence],['gsm8k',[metric,metric],evidence],['gsm8k',[{...metric,unit:'tokens'}],evidence],['gsm8k',[{...metric,metric:'f1'}],evidence],['gsm8k',[metric],{...evidence,splitBlob:'wrong'}],['gsm8k',[metric],{...evidence,valid:1}],['gsm8k',[metric],{...evidence,source:'another'}],['gsm8k',[metric],{...evidence,correct:2}]]) assert.equal(verifiedScore(dataset,metrics,ev),null)
})
test('service start freezes plan before execution, rejects stale version, persists historical conclusion', async t=>{
  const rootDir=await mkdtemp(join(tmpdir(),'case-coverage-')); t.after(()=>rm(rootDir,{recursive:true,force:true}))
  await writeFile(join(rootDir,'allowed-model-configs.json'),'["chat"]')
  let resolve, release; const done=new Promise(r=>resolve=r), gate=new Promise(r=>release=r)
  const service=createEvaluationService({rootDir,platform:'linux',async executeRun(){await gate;return {metrics:[metric],evidence}},onUpdate:(_,r)=>{if(r.status!=='running')resolve(r)}})
  const input={dataset:'gsm8k',modelConfig:'chat',location:'local',confirmed:true,catalogVersion:'v1'}
  const settings={catalog:structuredClone(catalog),projectKey:'trusted-project'}
  await assert.rejects(service.start('owner',{...input,projectKey:'forged-project'},settings),/未声明/)
  await assert.rejects(service.start('owner',{...input,catalogVersion:'old'},settings),/清单版本/)
  assert.deepEqual(await service.list('owner'),[])
  const start=await service.start('owner',input,settings)
  assert.equal(start.caseCoverage.planned,3);assert.equal(start.caseCoverage.covered,0)
  settings.catalog.cases[0].threshold=0;settings.catalog.version='v2'
  assert.equal((await createEvaluationService({rootDir}).get('owner',start.runId)).caseCoverage.cases[0].status,'unverified')
  release(); const finished=await done
  const [stored]=await service.list('owner');assert.deepEqual(stored,finished);assert.equal(stored.projectKey,'trusted-project')
  assert.equal(stored.caseCoverage.catalogVersion,'v1');assert.equal(stored.caseCoverage.cases[0].status,'failed');assert.equal(stored.caseCoverage.cases[0].threshold,85)
})

test('POC result text never covers a row; explicit one-run mapping preserves the source fields and counts all modules',()=>{
  const a={schema:'poc-v1',id:'01',module:'精度',kind:'accuracy',title:'全量 GSM8K',steps:'核对标准全量准确率',result:'通过',dataset:'',scope:'unspecified',threshold:null}
  const table={version:'poc',source:'uploaded',cases:[a,{...a,id:'02',module:'可靠性',kind:'reliability'},{...a,id:'03',module:'客户自定义',kind:'other'}]}
  assert.deepEqual(planCases(table,'gsm8k','chat'),[])
  for(const selection of [{caseId:'02',caseThreshold:0},{caseId:'01'},{caseThreshold:0}]) assert.throws(()=>planCases(table,'gsm8k','chat',selection))
  const binding=bindCases(table,'gsm8k','chat',{caseId:'01',caseThreshold:80});const run=finishCases({...base,caseCoverage:binding})
  assert.equal(run.caseCoverage.cases[0].result,'通过');assert.equal(run.caseCoverage.cases[0].status,'failed');assert.equal(a.threshold,null)
  const counts=coverageSummary(table,[run,run],'chat');assert.equal(counts.total,3);assert.equal(counts.covered,1);assert.deepEqual(counts.byModule,[{module:'精度',total:1,covered:1},{module:'可靠性',total:1,covered:0},{module:'客户自定义',total:1,covered:0}])
})