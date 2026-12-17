import test from 'node:test'
import assert from 'node:assert/strict'
import {analyzeDefinition,accuracyEligibility,deriveAccuracyCases,describeCatalog} from '../packages/testing/dsh/domain/case-suggestions.js'
import {planCases,verifiedScore,finishCases,coverageSummary} from '../packages/testing/dsh/case-coverage.js'
import {datasetConfigs} from '../packages/testing/dsh/evaluation.js'

const base={source:'uploaded',version:'xlsx-a',cases:[
 {id:'a',schema:'poc-v2',kind:'accuracy',module:'accuracy',title:'aimi 2024'},
 {id:'b',schema:'poc-v2',kind:'accuracy',module:'accuracy',title:'aime2026'},
 {id:'c',schema:'poc-v2',kind:'accuracy',module:'accuracy',title:'AIME 2024 accuracy',steps:'restart and verify accuracy stability'},
 {id:'d',schema:'poc-v2',kind:'accuracy',module:'accuracy',title:'AIME 2024 / AIME 2026'},
 {id:'e',schema:'poc-v2',kind:'reliability',module:'reliability',title:'restart AIME2026 accuracy check'},
 {id:'f',schema:'poc-v2',kind:'accuracy',module:'accuracy',title:'AIME 2028'},
 {id:'g',schema:'poc-v2',kind:'accuracy',module:'accuracy',title:'AIME 2026 sampled pass@4'},
 {id:'h',schema:'poc-v2',kind:'accuracy',module:'accuracy',title:'C-Eval'}
]}
test('whole-catalog suggestion flags typos, unsupported evaluator, ambiguity and composite cases',()=>{
 const c=describeCatalog(base,Object.keys(datasetConfigs),id=>['aime2024','aime2026','gsm8k'].includes(id))
 const s=new Map(c.recommendations.map(x=>[x.caseId,x]))
 assert.equal(s.get('a').status,'review');assert.equal(s.get('a').lockedDataset,'aime2024')
 assert.equal(s.get('b').status,'suggested');assert.equal(s.get('b').lockedDataset,'aime2026')
 assert.equal(s.get('c').status,'partial');assert.equal(s.get('d').status,'review');assert.equal(s.get('e').status,'manual')
 assert.equal(s.get('f').status,'review');assert.equal(s.get('g').status,'partial')
 assert.equal(s.get('b').canBindAccuracy,true);assert.equal(c.capabilities.find(x=>x.id==='accuracy.aime2026').executable,true);assert.equal(c.capabilities.find(x=>x.id==='accuracy.aime2026').verifiable,true)
})
test('an executable but not verifiable dataset remains an explicit review recommendation',()=>{
 const c=describeCatalog({source:'uploaded',cases:[{id:'b',schema:'poc-v2',kind:'accuracy',module:'accuracy',title:'aime2026'}]},['aime2026'],()=>false)
 assert.equal(c.recommendations[0].status,'review');assert.equal(c.capabilities.find(x=>x.id==='accuracy.aime2026').executable,true);assert.equal(c.capabilities.find(x=>x.id==='accuracy.aime2026').verifiable,false)
})
test('precision proposal only binds one unambiguous full-split requirement, never activates itself',()=>{
 const cases=deriveAccuracyCases(base,[{caseId:'a',dataset:'aime2024',scope:'full',threshold:80},{caseId:'b',dataset:'aime2026',scope:'full',threshold:null}])
 assert.deepEqual(cases.slice(0,2).map(c=>[c.dataset,c.scope,c.threshold]),[['aime2024','full',80],['aime2026','full',null]])
 for(const patch of [[{caseId:'a',dataset:'aime2026',scope:'full',threshold:80}],[{caseId:'c',dataset:'aime2024',scope:'full',threshold:80}],[{caseId:'d',dataset:'aime2024',scope:'full',threshold:80}],[{caseId:'e',dataset:'aime2024',scope:'full',threshold:80}],[{caseId:'f',dataset:'aime2024',scope:'full',threshold:80}],[{caseId:'g',dataset:'aime2026',scope:'full',threshold:80}],[{caseId:'a',dataset:'aime2024',scope:'sample',threshold:80}],[{caseId:'a',dataset:'aime2024',scope:'full',threshold:NaN}]]) assert.throws(()=>deriveAccuracyCases(base,patch))
 const restored=planCases({...base,cases},'aime2024','chat');assert.deepEqual(restored.map(x=>x.id),['a']);assert.equal(planCases({...base,cases},'aime2026','chat')[0].threshold,null)
})
const metric=(dataset,value)=>[{metric:'accuracy',dataset,unit:'%',value,source:'outputs/run/results/aime/accuracy.json'}]
test('AIME 2024 legacy evidence works; AIME 2026 additionally pins exact dataset config and evaluator revision',()=>{
 const d24='9caf1c9710b8f7c32fe4718c6d5759ad56fdc77c56ccb055ee4bffe87978f507',d26='52822957957a3f577d1e9706c36a66a8108a3f99b6aff424cfb72dff0094a9ee'
 assert.equal(verifiedScore('aime2024',metric('aime2024',80),{expected:30,valid:30,correct:24,splitSha256:d24,source:'outputs/run/results/aime/accuracy.json'}),80)
 const ev={expected:30,valid:30,correct:24,source:'outputs/run/results/aime/accuracy.json',splitSha256:d26,datasetConfig:'aime2026_gen_0_shot_chat_prompt',configRevision:'48cd5261f602f0e7975af6b4e3a2f96a17e8fa9d'}
 assert.equal(verifiedScore('aime2026',metric('aime2026',80),ev),80)
 for(const patch of [{datasetConfig:'aime2024_gen_0_shot_chat_prompt'},{configRevision:'wrong'},{expected:29},{splitSha256:d24}]) assert.equal(verifiedScore('aime2026',metric('aime2026',80),{...ev,...patch}),null)
 const run={dataset:'aime2026',testType:'accuracy',status:'completed',metrics:metric('aime2026',80),evidence:{...ev,configRevision:'wrong'},caseCoverage:{cases:[{id:'b',dataset:'aime2026',scope:'full',kind:'accuracy',threshold:null}],planned:1}}
 assert.equal(finishCases(run).caseCoverage.cases[0].status,'unverified')
})
