import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createCaseCatalog,builtinWorkbookPath} from '../packages/testing/dsh/case-catalog.js'
import {coverageSummary,finishCases} from '../packages/testing/dsh/case-coverage.js'
import {createEvaluationService} from '../packages/testing/dsh/evaluation.js'
import {planPerformanceCases,validatePerformanceRule} from '../packages/testing/dsh/domain/performance-cases.js'

const load={performanceMode:'fixed_prefix',inputTokens:100,outputTokens:4,multiPrefixes:2,concurrency:4,numPrompts:4}
const input={...load,testType:'performance',location:'local',modelConfig:'fixture_chat'}
const scenarios=['none','single','multi']
const rule=(scenario,fields={})=>({...load,scenario,metrics:['ttftMeanMs','outputTokensPerSecond'],...fields})
const ramp={ramp:true,slaTtftMs:10,slaTpotMs:5}
const rampRule=(scenario,target)=>rule(scenario,{...ramp,metrics:['highestPassingConcurrency'],thresholds:target?[{metric:'highestPassingConcurrency',op:'>=',value:target}]:[]})
const catalog=rules=>({name:'demo',version:'v1',source:'uploaded',cases:rules.map((performanceRule,i)=>({kind:'performance',title:'test',id:`P${i}`,performanceRule}))})
const ev=(run,c=4)=>({...run.performance,concurrency:c,runId:run.runId,modelConfig:run.modelConfig,maxModelLen:1024,source:'summary.json',details:'requests.jsonl',configSha256:'a'.repeat(64),groups:scenarios.map((scenario,count)=>({scenario,prefixCount:count,prefixTokens:count?90:0,warmupRequests:count,numPrompts:4,successful:4,failed:0,elapsedSeconds:2,promptTokens:400,completionTokens:16,minInputTokens:100,maxInputTokens:100,minOutputTokens:4,maxOutputTokens:4,inputMatchRatio:1,outputMatchRatio:1,inputLengthMatches:4,outputLengthMatches:4,cacheHitRate:count?.8:null,cacheSource:count?'usage.prompt_tokens_details.cached_tokens':null,ttftMeanMs:2+count,ttftP95Ms:4,tpotMeanMs:2,tpotP95Ms:3,requestsPerSecond:2,outputTokensPerSecond:8,logicalTokensPerSecond:208,outputTokensPerSecondPerCard:null}))})
async function temp(t){const dir=await mkdtemp(join(tmpdir(),'poc-fp-'));t.after(()=>rm(dir,{recursive:true,force:true}));return dir}
async function execute(t,config,cat,runner){
  const rootDir=await temp(t);await writeFile(join(rootDir,'allowed-model-configs.json'),'["fixture_chat"]')
  let finish;const done=new Promise(resolve=>finish=resolve)
  const options={catalog:cat,projectKey:'proj'}
  const service=createEvaluationService({rootDir,platform:'linux',executeRun:async run=>runner(run),onUpdate:(_,r)=>{if(r.finishedAt)finish(r)}})
  const plan=service.planFixed('s',config,options);assert.equal(plan.executes,false);assert.equal(plan.performancePlan.matched.length,cat.cases.length)
  const args={...config,planId:plan.planId,catalogVersion:cat.version,confirmed:true}
  const changed=structuredClone(cat);changed.cases[0].title='modified without version'
  await assert.rejects(service.start('s',args,{...options,catalog:changed}),/预览/)
  const run=await service.start('s',args,options);assert.equal(run.caseCoverage.planned,cat.cases.length);await done
  return createEvaluationService({rootDir}).get('s',run.runId)
}
test('fixed rules validate metric scope, budgets, card provenance and cannot masquerade as natural or ramp',()=>{
  const good=rule('multi');assert.equal(validatePerformanceRule(good),good)
  for(const patch of [{scenario:'all'},{prefixRatio:.9},{dataset:'gsm8k'},{metrics:['highestPassingConcurrency']},{metrics:['cacheHitRate'],thresholds:[{metric:'cacheHitRate',op:'>=',value:90}]},{metrics:['tpotMeanMs'],outputTokens:1},{metrics:['outputTokensPerSecondPerCard']},{ramp:true},{...ramp,metrics:['highestPassingConcurrency'],thresholds:[{metric:'highestPassingConcurrency',op:'>=',value:3}]}]) assert.throws(()=>validatePerformanceRule({...good,...patch}))
  const cat=catalog([good,rampRule('multi',4),rule('single',{modelConfig:'other'}),rule('multi',{cardCount:2,metrics:['outputTokensPerSecondPerCard']})]);assert.deepEqual(planPerformanceCases(cat,input).matched.map(x=>x.id),['P0'])
  assert.equal(planPerformanceCases(cat,{...input,cardCount:2,cardCountSource:'user_confirmed'}).matched.length,2)
  assert.equal(planPerformanceCases(cat,{...input,multiPrefixes:4}).matched.length,0)
  assert.equal(planPerformanceCases(cat,{...input,...ramp}).matched[0].id,'P1')
})
test('built-in and uploaded PERF-001 definitions require a compatible, explicitly activated fixed rule; orphaned revisions are rejected',async t=>{
  const dir=await temp(t),service=createCaseCatalog(dir),base=await service.active('a')
  const natural={dataset:'gsm8k',concurrency:4,numPrompts:4,inputLength:'natural',metrics:['ttft_p95']}
  for(const r of [natural,rampRule('single',2),rule('single',{metrics:['ttftMeanMs']})]) await assert.rejects(service.previewPerformanceRule('a',base.version,'PERF-001',r))
  const draft=await service.previewPerformanceRule('a',base.version,'PERF-001',rule('single'));assert.equal((await service.active('a')).version,base.version)
  await service.activate('a',draft.version);assert.equal((await createCaseCatalog(dir).active('a')).version,draft.version)
  assert.equal(planPerformanceCases(await service.active('a'),input).matched[0].id,'PERF-001');assert.equal((await service.active('b')).version,base.version)
  const stale=await service.previewPerformanceRule('a',draft.version,'PERF-001',rule('none'));await service.activate('a','builtin');await assert.rejects(service.activate('a',stale.version))
  const upload=await service.preview('a',await readFile(builtinWorkbookPath),'test.xlsx');await service.activate('a',upload.version)
  const id=upload.cases.find(c=>c.kind==='performance').id
  await assert.rejects(service.previewPerformanceRule('a',upload.version,id,natural));const next=await service.previewPerformanceRule('a',upload.version,id,rule('none'));assert.equal(next.source,'uploaded')
})
test('one run binds multiple fixed scenarios; missing cache data, wrong lengths, foreign runs and edited rules do not count',async t=>{
  const cat=catalog([rule('none'),rule('none',{metrics:['cacheHitRate']}),rule('single',{thresholds:[{metric:'ttftMeanMs',op:'<=',value:2}]}),rule('multi',{metrics:['cacheHitRate'],thresholds:[{metric:'cacheHitRate',op:'>=',value:.7}]})])
  const run=await execute(t,input,cat,r=>({performanceEvidence:ev(r)}));assert.deepEqual(run.caseCoverage.cases.map(x=>x.status),['measured','unverified','failed','passed'])
  const summary=(r,c=cat)=>coverageSummary(c,[r,r],input.modelConfig)
  assert.equal(summary(run).covered,3);assert.equal(summary({...run,modelConfig:'other'}).covered,0);assert.equal(summary({...run,runId:'other'}).covered,0)
  const changed=structuredClone(cat);changed.cases[0].performanceRule.inputTokens=101;assert.equal(summary(run,changed).covered,2)
  const bad=structuredClone(run);bad.fixedPrefixResult.groups[2].outputLengthMatches=0;assert.equal(summary(bad).covered,0)
})
test('ramp compares the selected scenario, not common peak; unseen target stays unverified; tampered maxima do not affect verdict',async t=>{
  const cat=catalog([rampRule('none',2),rampRule('single',2),rampRule('multi',4),rampRule('multi')]);const run=await execute(t,{...input,...ramp},cat,r=>{
    const levels=[ev(r,1),ev(r,2)];levels[1].groups[0].ttftMeanMs=15
    return {rampEvidence:{...r.performance,modelConfig:r.modelConfig,runId:r.runId,levels}}
  });assert.equal(run.status,'completed');run.rampResult.highestPassingByScenario.none=100
  assert.deepEqual(finishCases(run).caseCoverage.cases.map(x=>x.status),['failed','passed','unverified','measured']);assert.equal(coverageSummary(cat,[run],input.modelConfig).covered,3)
  run.rampResult.levels[1].concurrency=4;assert.equal(coverageSummary(cat,[run],input.modelConfig).covered,0)
})
import {createHash} from 'node:crypto'
import {spawn} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {readEvaluationWorker} from '../packages/testing/dsh/evaluation.js'

test('explicit custom-module rule reclassifies a derived revision only; reliability, stability and natural rules remain isolated',async t=>{
  const dir=await temp(t),catalogs=createCaseCatalog(dir),owner='project'
  const uploaded=await catalogs.preview(owner,await readFile(builtinWorkbookPath),'client.xlsx')
  const path=join(dir,'case-catalogs',createHash('sha256').update(owner).digest('hex'),uploaded.version+'.json')
  // Stored project whose workbook supplied an arbitrary module label.
  const custom={...uploaded.cases[2],kind:'other',module:'客户专项',steps:'并发摸高测试'}
  uploaded.cases[2]=custom;await writeFile(path,JSON.stringify(uploaded));await catalogs.activate(owner,uploaded.version)
  for(const c of uploaded.cases.filter(c=>['stability','reliability'].includes(c.kind))) await assert.rejects(catalogs.previewPerformanceRule(owner,uploaded.version,c.id,rule('multi')))
  const draft=await catalogs.previewPerformanceRule(owner,uploaded.version,custom.id,rampRule('multi',2))
  assert.equal((await catalogs.active(owner)).cases[2].kind,'other');await catalogs.activate(owner,draft.version)
  const actual=(await catalogs.active(owner)).cases[2];assert.equal(actual.kind,'performance');assert.equal(actual.module,custom.module);assert.equal(actual.steps,custom.steps)
  assert.deepEqual((await catalogs.activate(owner,uploaded.version)).cases[2],custom)
  const natural={dataset:'gsm8k',concurrency:4,numPrompts:4,inputLength:'natural',metrics:['ttft_p95']}
  const mixed=catalog([natural,rule('none'),rampRule('none',2)])
  assert.deepEqual(planPerformanceCases(mixed,input).matched.map(m=>m.id),['P1'])
  assert.deepEqual(planPerformanceCases(mixed,{...input,...ramp}).matched.map(m=>m.id),['P2'])
  assert.deepEqual(planPerformanceCases(mixed,{testType:'performance',dataset:'gsm8k',concurrency:4,numPrompts:4}).matched.map(m=>m.id),['P0'])
})

test('real Python worker with fake streams → confirmed ramp binding → re-verified coverage', {skip:!process.env.DSH_TEST_PYTHON && process.platform==='win32'?'Set DSH_TEST_PYTHON to Python 3':false},async t=>{
  const config={...input,...ramp,inputTokens:64,outputTokens:8,slaTpotMs:10}
  const cat=catalog(scenarios.map((s,i)=>({...rampRule(s,[1,2,4][i]),inputTokens:64,outputTokens:8,slaTpotMs:10})))
  const run=await execute(t,config,cat,async r=>{
    const fixture=fileURLToPath(new URL('./fixtures/sla-ramp-transcript.py',import.meta.url))
    const child=spawn(process.env.DSH_TEST_PYTHON||'python3',['-I',fixture,r.runId],{stdio:['ignore','pipe','pipe']})
    return readEvaluationWorker(child,()=>{},new AbortController().signal,15000)
  })
  assert.equal(run.status,'completed');assert.deepEqual(run.caseCoverage.cases.map(c=>c.status),['passed','failed','unverified'])
  assert.equal(coverageSummary(cat,[run],input.modelConfig).covered,2)
  assert.equal(coverageSummary({...cat,version:'new'},[run],input.modelConfig).covered,0)
})
