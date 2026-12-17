import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawn} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {readEvaluationWorker} from '../packages/testing/dsh/evaluation.js'
import {verifiedScore,planCases,finishCases,coverageSummary} from '../packages/testing/dsh/case-coverage.js'
import {accuracyEligibility,describeCatalog,deriveAccuracyCases} from '../packages/testing/dsh/domain/case-suggestions.js'
import {datasetConfigs} from '../packages/testing/dsh/evaluation.js'

test('recommendations distinguish AIME 2024 / AIME 2026, spelling typo, ambiguous and composite cases',()=>{
 const rows=[['24','精度','aimi 2024',''],['26','精度','aime2026',''],['amb','精度','AIME 2024 / AIME 2026',''],['rel','可靠性','重启后 AIME2026 精度验证','重启后验证精度仍一致'],['sample','精度','AIME 2026 抽样 pass@4','抽取部分题目，多次采样'],['bad','精度','AIME 2028','']].map(([id,module,title,steps])=>({id,module,kind:module==='可靠性'?'reliability':'accuracy',schema:'poc-v2',title,steps}))
 const c=describeCatalog({source:'uploaded',cases:rows},Object.keys(datasetConfigs),d=>d==='aime2024'||d==='aime2026')
 const map=new Map(c.recommendations.map(x=>[x.caseId,x]));assert.equal(map.get('24').capabilityId,'accuracy.aime2024');assert.equal(map.get('24').status,'review');assert.equal(map.get('26').capabilityId,'accuracy.aime2026');assert.equal(map.get('amb').status,'review');assert.equal(map.get('rel').canBindAccuracy,false);assert.equal(map.get('sample').canBindAccuracy,false);assert.equal(map.get('bad').status,'review')
 assert.equal(c.capabilities.find(x=>x.id==='accuracy.aime2026').executable,true);assert.equal(c.capabilities.find(x=>x.id==='accuracy.aime2026').verifiable,true)
})

test('AIME 2026 full split is bound and cannot substitute for 2024 evidence; preserve ordinary manual human records',()=>{
 const cases=deriveAccuracyCases({source:'uploaded',cases:[{id:'24',kind:'accuracy',schema:'poc-v2',module:'精度',title:'AIME 2024',steps:''},{id:'26',kind:'accuracy',schema:'poc-v2',module:'精度',title:'AIME 2026',steps:''}]},[{caseId:'24',dataset:'aime2024',scope:'full',threshold:null},{caseId:'26',dataset:'aime2026',scope:'full',threshold:70}])
 assert.equal(planCases({cases},'aime2026','m').length,1);assert.equal(planCases({cases},'aime2024','m').length,1)
 const e={expected:30,valid:30,correct:24,source:'outputs/a/results/aime/accuracy.json',splitSha256:'52822957957a3f577d1e9706c36a66a8108a3f99b6aff424cfb72dff0094a9ee',datasetConfig:'aime2026_gen_0_shot_chat_prompt',configRevision:'48cd5261f602f0e7975af6b4e3a2f96a17e8fa9d'}
 const metric=[{metric:'accuracy',dataset:'aime2026_gen_0_shot_chat_prompt',unit:'%',value:80,source:e.source}]
 assert.equal(verifiedScore('aime2026',metric,e),80);assert.equal(verifiedScore('aime2024',metric,e),null)
 for(const patch of [{configRevision:'wrong'},{datasetConfig:'aime2024_gen_0_shot_chat_prompt'},{valid:29},{splitSha256:'bad'}])assert.equal(verifiedScore('aime2026',metric,{...e,...patch}),null)
 const run={status:'completed',testType:'accuracy',dataset:'aime2026',metrics:metric,evidence:e,caseCoverage:{cases:[{...cases[1],status:'planned'}]}}
 assert.equal(finishCases(run).caseCoverage.cases[0].status,'passed')
 const old={...run,evidence:{...e,configRevision:'wrong'}};assert.equal(finishCases(old).caseCoverage.cases[0].status,'unverified');assert.equal(coverageSummary({version:'v',source:'uploaded',cases},[old],'m').covered,0)
})

test('AIME 2026 worker authenticates only pinned evaluator template and never grants coverage on wrong pin', {skip:!process.env.DSH_TEST_PYTHON&&process.platform==='win32'?'Set DSH_TEST_PYTHON':false},async t=>{
 const py=process.env.DSH_TEST_PYTHON||'python3',fixture=fileURLToPath(new URL('./fixtures/aime2026-evidence.py',import.meta.url)),dir=await mkdtemp(join(tmpdir(),'aime2026-evidence-'));t.after(()=>rm(dir,{recursive:true,force:true}))
 const child=spawn(py,['-I',fixture,dir],{stdio:['ignore','pipe','pipe']})
 const result=await readEvaluationWorker(child,()=>{},new AbortController().signal,15000)
 assert.deepEqual(result,{knownTemplate:true,badTemplate:false,splitCount:30,wrongDataset:null})
})
