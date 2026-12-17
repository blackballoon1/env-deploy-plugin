import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { validatePerformanceRule, planPerformanceCases, bindPerformanceCases, performanceCaseMetrics } from '../packages/testing/dsh/domain/performance-cases.js'
import { finishCases,coverageSummary } from '../packages/testing/dsh/case-coverage.js'
import { createEvaluationService } from '../packages/testing/dsh/evaluation.js'

const rule={dataset:'gsm8k',concurrency:4,numPrompts:32,inputLength:'natural',metrics:['ttft_p95']}
const input={testType:'performance',modelConfig:'models_a',dataset:'gsm8k',concurrency:4,numPrompts:32}
const row=(id,rule)=>({id,title:id,kind:'performance',performanceRule:rule})
const catalog={source:'uploaded',version:'v1',name:'test',cases:[row('P-1',rule),row('P-2',{...rule,thresholds:[{metric:'ttft_p95',op:'<=',value:25}]}),row('P-3',{...rule,thresholds:[{metric:'ttft_p95',op:'>=',value:25}]})]}
function results(run){
  const metrics=performanceCaseMetrics.map(metric=>{const unit=metric==='output_throughput'?'token/s':metric==='request_throughput'?'req/s':'ms';return {metric,dataset:run.dataset,source:`outputs/run/performances/dsh_perf_${run.runId.replaceAll('-','')}/${run.dataset}.${unit==='ms'?'csv':'json'}`,value:20,unit}})
  return {metrics,performanceEvidence:{concurrency:4,numPrompts:32,successful:32,failed:0}}
}
test('strict rules: every unsupported or malformed requirement prevents a match',()=>{
  for(const bad of [null,{}, {...rule,rps:10},{...rule,inputLength:'fixed'},{...rule,concurrency:0},{...rule,numPrompts:1},{...rule,dataset:'mmlu'},{...rule,metrics:[]},{...rule,metrics:['ttft_p99']},{...rule,metrics:['ttft_p95','ttft_p95']},{...rule,modelConfig:null},...[[{metric:'ttft_p95',op:'>',value:1}],[{metric:'ttft_p95',op:'>=',value:NaN}],[{metric:'ttft_p50',op:'>=',value:1}],[{metric:'ttft_p95',op:'>=',value:1,round:0}],null].map(thresholds=>({...rule,thresholds}))]) {
    assert.throws(()=>validatePerformanceRule(bad));const p=planPerformanceCases({...catalog,cases:[row('bad',bad)]},input);assert.equal(p.matched.length,0);assert.ok(p.unmatched[0].reason)
  }
  assert.equal(validatePerformanceRule(rule),rule)
  const p=planPerformanceCases({...catalog,source:'builtin',cases:[...catalog.cases,row('PERF-001',rule),row('model',{...rule,modelConfig:'other'}),row('unmapped',undefined),{id:'acc',kind:'accuracy'}]},input)
  assert.deepEqual(p.matched.map(r=>r.id),['P-1','P-2','P-3']);assert.deepEqual(p.unmatched.map(r=>r.id),['PERF-001','model','unmapped']);assert.match(p.unmatched[0].reason,/固定/)
  for(const patch of [{concurrency:2},{numPrompts:30},{dataset:'textvqa'}]) assert.equal(planPerformanceCases(catalog,{...input,...patch}).matched.length,0)
})
test('persisted coverage re-verifies binding, source, rule, counts, units and run-local artifacts; legacy runs remain independent',()=>{
  const run={...input,performance:{concurrency:4,numPrompts:32},catalogVersion:'v1',caseCoverage:bindPerformanceCases(catalog,input),status:'completed',exitCode:0,runId:'run-id'};Object.assign(run,results(run))
  const coverage=(...runs)=>coverageSummary(catalog,runs,input.modelConfig)
  assert.deepEqual(coverage(run,run).caseResults.map(c=>c.status),['measured','passed','failed'])
  const evaluated=finishCases(run);assert.deepEqual(evaluated.caseCoverage.cases.map(c=>c.metrics[0].unit),['ms','ms','ms'])
  for(const patch of [{testType:'accuracy'}, {exitCode:1},{caseCoverage:undefined},{performance:null},{caseCoverage:{...run.caseCoverage,testType:undefined}},{catalogVersion:'other'},{status:'incomplete'},{modelConfig:'other'},{performanceEvidence:{...run.performanceEvidence,failed:1,successful:31}},{metrics:run.metrics.slice(1)},{metrics:run.metrics.map(m=>({...m,unit:'other'}))},{runId:'other-id'}]) assert.equal(coverage({...evaluated,...patch}).covered,0)
  const changed=structuredClone(catalog);changed.cases[0].performanceRule.inputLength='fixed';assert.deepEqual(coverageSummary(changed,[evaluated],input.modelConfig).coveredIds,['P-2','P-3'])
})
test('evaluation service binds and stores cases before execution, then stores verified verdicts',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'perf-case-'));t.after(()=>rm(dir,{recursive:true,force:true}));await writeFile(join(dir,'allowed-model-configs.json'),'["models_a"]')
  let finish,release;const done=new Promise(r=>finish=r),gate=new Promise(r=>release=r)
  const service=createEvaluationService({rootDir:dir,platform:'linux',executeRun:async r=>{await gate;return results(r)},onUpdate:(_,r)=>{if(r.finishedAt)finish(r)}})
  const run=await service.start('s',{...input,confirmed:true,location:'local',catalogVersion:'v1'},{catalog,projectKey:'p'});assert.equal(run.caseCoverage.covered,0);assert.equal(run.caseCoverage.planned,3);assert.equal(run.caseCoverage.cases[0].status,'planned');release();await done
  const persisted=await service.get('s',run.runId);assert.equal(persisted.caseCoverage.covered,3);assert.equal(coverageSummary(catalog,[persisted],input.modelConfig).byKind.accuracy.covered,0)
})
