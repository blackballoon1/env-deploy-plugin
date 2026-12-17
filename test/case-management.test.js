import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createCaseRecords,normalizeRecord,managedCoverage,projectScope} from '../packages/testing/dsh/case-management.js'
import {evaluationBindings} from '../packages/testing/dsh/evaluation-api.js'
import {bindCases} from '../packages/testing/dsh/case-coverage.js'

const catalog={source:'uploaded',version:'abc',cases:[{id:'R',module:'故障恢复',kind:'reliability',title:'应用恢复'},{id:'X',module:'客户侧',kind:'other',title:'客户确认'},{id:'G',module:'精度',kind:'accuracy',scope:'full',dataset:'gsm8k',threshold:90,title:'全量'}]}
const record={method:'manual',state:'completed',operator:'tester',executedAt:'2024-01-01T00:00:00Z',note:'实测 35 秒恢复',verdict:'passed'}
const args={caseId:'R',catalogVersion:'abc',modelConfig:'modelA'}
const make=async t=>{
  const dir=await mkdtemp(join(tmpdir(),'poc-manual-'));t.after(()=>rm(dir,{recursive:true,force:true}))
  let current=catalog
  const bind=()=>evaluationBindings({configs:()=>['modelA','modelB'],list:async()=>[],start:()=>{throw Error('should not execute')}},new Map(),{records:createCaseRecords(dir),catalogs:{active:async()=>current},projects:{resolve:async id=>({key:id==='third'?'other':'shared'}),members:async()=>[]}})
  const api=bind(), tool=bind().tool({tools:{register:x=>x}})
  const chat=(input,id='another')=>tool.execute(input,{agent:{session:{id}}})
  const post=input=>api.resource(new Request('http://localhost/evaluations',{method:'POST',headers:{'content-type':'application/json',origin:'http://localhost'},body:JSON.stringify({...input,sessionId:'first'})}))
  return {chat,post,change:v=>current={...catalog,version:v}}
}
test('arbitrary module manual results persist across sessions; model/project/version isolation, append-only history and statistics',async t=>{
  const {chat,post,change}=await make(t)
  const submit={...args,action:'record_case',record,confirmed:true}
  for(const patch of [{confirmed:false},{catalogVersion:'wrong'},{modelConfig:'unknown'},{caseId:'unknown'},{record:{...record,method:'automatic'}}])assert.equal((await post({...submit,...patch})).status,400)
  assert.equal((await post(submit)).status,200)
  const query={action:'coverage',modelConfig:'modelA'}
  let stats=await chat(query);assert.equal(stats.covered,1);assert.equal(stats.automaticCovered,0);assert.equal(stats.automaticSupported,1);assert.equal(stats.passRate,100);assert.equal(stats.rows[0].capability,'unsupported');assert.equal(stats.rows[0].method,'manual')
  assert.equal((await chat(query,'third')).covered,0);assert.equal((await chat({...query,modelConfig:'modelB'})).covered,0)
  change('new');assert.equal((await chat(query)).covered,0);change('abc')
  await chat({...submit,record:{...record,method:'external',evidence:'客户报告第 10 页',verdict:'failed'}})
  stats=await chat(query);assert.equal(stats.covered,1);assert.equal(stats.passRate,0);assert.equal(stats.rows[0].method,'external')
  const exclude={method:'manual',operator:'tester',note:'客户确认本期不适用',state:'excluded'}
  await chat({...submit,caseId:'X',record:exclude});stats=await chat(query);assert.equal(stats.applicable,2);assert.equal(stats.coverageRate,50);assert.equal(stats.excluded,1)
  await chat({...submit,caseId:'X',record:{...exclude,state:'pending'}});assert.equal((await chat(query)).applicable,3)
  const history=await (await post({...args,action:'case_history'})).json();assert.deepEqual(history.history.map(x=>x.verdict),['failed','passed'])
  await chat({...submit,modelConfig:projectScope,record:{...exclude,state:'blocked'}});assert.equal((await chat({...query,modelConfig:projectScope})).rows[0].state,'blocked')
})
test('manual verification requires explicit provenance and distinguishes blocked from failed',()=>{
  for(const bad of [{method:'automatic'},{operator:''},{note:' '},{state:'excluded'},{method:'external'},{method:'assisted'},{executedAt:'bad'},{executedAt:'2099-12-01T00:00:00Z'},{verdict:'unknown'},{command:'run'}])assert.throws(()=>normalizeRecord({...record,...bad}))
  assert.equal(normalizeRecord({...record,method:'assisted',evidence:'日志记录 #12'}).method,'assisted')
})
test('automatic and human evidence deduplicate; latest interrupted attempt does not erase a verified result',()=>{
  const source='outputs/demo/score.json', run={modelConfig:'modelA',runId:'r',testType:'accuracy',dataset:'gsm8k',status:'completed',finishedAt:'2025-01-01T01:00:00Z',caseCoverage:bindCases(catalog,'gsm8k','modelA'),metrics:[{dataset:'gsm8k',metric:'accuracy',value:100,source}],evidence:{expected:1319,valid:1319,correct:1319,source,splitBlob:'e4c2ff4942b9a78bd74f04141224c11e28d12dc9'}}
  const later={...run,status:'failed',runId:'r2',finishedAt:'2025-02-01T01:00:00Z'}
  const s=managedCoverage(catalog,[run,later],'modelA',[]);assert.equal(s.covered,1);assert.equal(s.rows[2].state,'error');assert.equal(s.rows[2].verdict,'passed')
  const combined=managedCoverage(catalog,[run,later],'modelA',[{...record,caseId:'G',at:'2025-03-01T00:00:00Z',verdict:'failed'}]);assert.equal(combined.covered,1);assert.equal(combined.failed,1);assert.equal(combined.automaticCovered,1)
})
