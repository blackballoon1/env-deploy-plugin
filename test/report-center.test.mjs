import test from 'node:test'
import assert from 'node:assert/strict'
import {batchRows,reportRows,sanitizedReport,analysisDraft,sameConditions,differences,acceptanceRates,comparisonAxis,cacheComparison,scaling,concurrencyCurve,firstPlateau,insightDraft} from '../packages/testing/src/client/report-model.ts'
import {rampResult} from '../packages/testing/dsh/domain/fixed-prefix.js'
import {plateauEvidence,errorChanges} from '../packages/testing/src/client/report-model.ts'
test('accuracy changes require complete distinct question IDs and never export individual IDs',()=>{
  const a=accuracy(),b=accuracy()
  a.evidence.incorrectIds=Array.from({length:15},(_,i)=>i)
  b.evidence.incorrectIds=a.evidence.incorrectIds.map(i=>i+1)
  const before=row(a),after=row(b),changes=errorChanges(before,after)
  assert.deepEqual(changes.新增错题,[15])
  assert.deepEqual(changes.转为答对,[0])
  assert.equal(changes.两轮均错.length,14)
  assert.equal(errorChanges(before,row(accuracy())),null)
  assert.doesNotMatch(JSON.stringify(sanitizedReport([before,after])),/incorrectIds/)
  b.evidence.incorrectIds[14]=14
  assert.equal(row(b).verified,false)
})
test('accuracy snapshots isolate versions and compare quantization without exposing labels',()=>{
  const run={...accuracy(),modelId:'PRIVATE_MODEL',modelVersion:'PRIVATE_VERSION',quantization:'BF16'}
  run.evidence.incorrectIds=Array.from({length:15},(_,i)=>i)
  const base=row(run),current=row({...run,runId:'new',quantization:'W8A8',evidence:{...run.evidence,incorrectIds:run.evidence.incorrectIds.map(i=>i+1)}})
  assert.equal(comparisonAxis(base,current),'量化方式')
  assert.deepEqual(sameConditions([base,current],base),[base])
  assert.equal(comparisonAxis(base,row({...run,modelVersion:'v2'})),'模型版本')
  assert.equal(comparisonAxis(current,row({...run,modelConfig:'other'})),'配置与量化方式')
  assert.equal(comparisonAxis(current,row({...run,modelVersion:'v2'})),null)
  assert.equal(comparisonAxis(current,row(accuracy())),null)
  const draft=insightDraft([base,current],current,'none',base)
  assert.deepEqual(JSON.parse(draft.split('\n').at(-1)).横比.选中轮相对对照错题数,{新增错题:1,转为答对:1,两轮均错:14})
  assert.doesNotMatch(draft+JSON.stringify(sanitizedReport([base,current])),/PRIVATE_|BF16|W8A8|incorrectIds/)
})
test('EvalScope real dataset requires pinned split and prompt counts',()=>{
  const r=perf('evalscope')
  r.dataset='evalscope_aime2024'
  for(const m of r.metrics){m.dataset=r.dataset;m.source=m.source.replace('evalscope_prompt',r.dataset)}
  assert.equal(row(r).verified,false)
  Object.assign(r.performanceEvidence,{matchedPrompts:4,splitSha256:accuracy().evidence.splitSha256})
  assert.equal(row(r).verified,true)
  r.performanceEvidence.matchedPrompts=3
  assert.equal(row(r).verified,false)
})
import {loadChecks} from '../packages/testing/src/client/plan-environment.ts'

test('planning checks only relevant engine and split, keeping unverified inputs visible',()=>{
  const gsm={id:'gsm8k',accuracy:true,performance:true,template:true,accuracyData:'verified',data:'mismatch',train:'missing',revision:'verified'}
  const common={version:'1.2',model:true,cwd:true}
  const snapshot={engines:[{...common,engine:'aisbench',cli:true,datasets:[gsm]},{...common,engine:'fixed',tokenizer:false}]}
  const accuracy={engine:'aisbench',dataset:'gsm8k',testType:'accuracy'}
  assert.deepEqual(loadChecks(snapshot,accuracy),[])
  assert.deepEqual(loadChecks(snapshot,{...accuracy,testType:'performance'}),['测试集版本或大小不符','训练集缺失或不可读'])
  assert.deepEqual(loadChecks(snapshot,{engine:'fixed'}),['tokenizer.json缺失或不符'])
  assert.deepEqual(loadChecks({engines:[{...common,engine:'fixed',version:null,tokenizer:true}]},{engine:'fixed'}),[])
  assert.deepEqual(loadChecks({engines:[]},accuracy),['工具环境未核验'])
})

test('adjacent plateau evidence keeps real zero, excludes incompatible units and does not jump a gap',()=>{
  const point=(concurrency,value,unit='ms')=>({concurrency,metrics:[{label:'输出吞吐',unit:'token/s',value},{label:'平均 TTFT',unit,value:concurrency}]})
  const a=point(1,10),b=point(2,0)
  const signal=plateauEvidence([a,b])
  assert.equal(signal.吞吐.后档,0)
  assert.equal(signal.时延[0].后档,2)
  assert.deepEqual(plateauEvidence([a,point(2,0,'s')]).时延,[])
  assert.equal(plateauEvidence([a,point(2,null),point(4,0)]),null)
  assert.equal(plateauEvidence([a,point(2,11)]),null)
})

test('draft cites the chosen same-condition reference even outside the last six observations',()=>{
  const group=Array.from({length:9},(_,i)=>({...row(accuracy()),id:'SENSITIVE'+i,time:i}))
  const draft=insightDraft([...group].reverse(),group[8],'none',undefined,group[1])
  const data=JSON.parse(draft.split('\n').at(-1))
  assert.equal(data.基准编号,'R2')
  assert.equal(data.选中编号,'R9')
  assert.deepEqual(data.基准指标,[['准确率','%',50]])
  assert.deepEqual(data.轮次编号,['R4','R5','R6','R7','R8','R9'])
  assert.doesNotMatch(draft,/SENSITIVE|outputs\//)
  const wrong=row(perf())
  assert.throws(()=>insightDraft([...group,wrong],group[8],'none',undefined,wrong),/基准轮/)
})

const secret='SENSITIVE'
const base={runId:secret,sessionId:'current',status:'completed',exitCode:0,createdAt:'2026-01-10T01:00:00Z',modelConfig:secret,location:'ssh',target:secret,logs:[secret],error:secret}
function accuracy(){
  const source=`outputs/${secret}/score.json`
  return {...base,testType:'accuracy',dataset:'aime2024',engine:'aisbench',
    metrics:[{metric:'accuracy',unit:'%',value:50,dataset:'aime2024',source}],
    evidence:{expected:30,valid:30,correct:15,source,splitSha256:'9caf1c9710b8f7c32fe4718c6d5759ad56fdc77c56ccb055ee4bffe87978f507'},
    caseCoverage:{planned:1,modelConfig:secret,catalogVersion:secret,cases:[{kind:'accuracy',dataset:'aime2024',scope:'full',id:secret,threshold:60,status:'passed'}]}}
}
function perf(engine='aisbench'){
  const dataset=engine==='aisbench'?'gsm8k':'evalscope_prompt'
  const performance={concurrency:2,numPrompts:4}
  const metrics=['output_throughput','request_throughput','ttft_p50','ttft_p95','e2e_p50','e2e_p95'].map((metric,i)=>({metric,value:i+1,unit:i===0?'token/s':i===1?'req/s':'ms',dataset,source:`outputs/${secret}/performances/dsh_perf_${secret}/${dataset}.${i<=1?'json':'csv'}`}))
  return {...base,engine,dataset,testType:'performance',performance,metrics,performanceEvidence:{...performance,successful:4,failed:0}}
}
function fixed(ramp=false){
  const p={mode:'fixed_prefix',inputTokens:100,outputTokens:8,multiPrefixes:2,concurrency:2,numPrompts:4,...(ramp?{ramp:true,slaTtftMs:2,slaTpotMs:4}:{})}
  const run={...base,engine:'fixed',testType:'performance',performanceMode:'fixed_prefix',performance:p}
  const shared={...p,runId:run.runId,modelConfig:run.modelConfig}
  const result={...shared,maxModelLen:256,source:'summary.json',details:'requests.jsonl',configSha256:'0'.repeat(64),groups:['none','single','multi'].map((scenario,count)=>({
    scenario,prefixCount:count,warmupRequests:count,prefixTokens:count?90:0,numPrompts:4,successful:4,failed:0,elapsedSeconds:2,promptTokens:400,completionTokens:32,
    inputLengthMatches:4,outputLengthMatches:4,inputMatchRatio:1,outputMatchRatio:1,minInputTokens:100,maxInputTokens:100,minOutputTokens:8,maxOutputTokens:8,
    cacheHitRate:null,cacheSource:null,ttftMeanMs:1,ttftP95Ms:2,tpotMeanMs:3,tpotP95Ms:4,outputTokensPerSecond:16,logicalTokensPerSecond:216,requestsPerSecond:2,outputTokensPerSecondPerCard:null,
  }))}
  return ramp?{...run,rampResult:rampResult(run,{rampEvidence:{...shared,levels:[{...result,concurrency:1},result]}})}:{...run,fixedPrefixResult:result}
}
const row=r=>reportRows([r],'current')[0]

test('only the current session is used; accuracy and acceptance are recomputed from split evidence',()=>{
  const a=accuracy(),verified=row(a)
  assert.deepEqual(verified.acceptance,{passed:0,failed:1,measured:0,unverified:0})
  assert.equal(verified.metrics[0].value,50)
  assert.equal(reportRows([a,a,{...a,runId:'other',sessionId:'other'}],'current').length,1)
  for(const edit of [{status:'incomplete'},{status:'failed'},{exitCode:1},{evidence:{...a.evidence,correct:16}},{evidence:{...a.evidence,splitSha256:'wrong'}},{metrics:[...a.metrics,...a.metrics]}]){
    const rejected=row({...a,...edit});assert.equal(rejected.verified,false);assert.deepEqual(rejected.metrics,[]);assert.equal(rejected.acceptance.unverified,1)
  }
})

test('natural perf and EvalScope retain the correct units; partial, relabelled or mixed evidence is refused',()=>{
  const a=perf(),b=perf('evalscope')
  assert.equal(row(a).metrics.length,6);assert.equal(row(b).metrics[0].unit,'token/s')
  assert.ok(differences(row(a),row(b)).includes('工具与模式'))
  for(const edit of [{engine:'evalscope'},{engine:'other'},{performanceEvidence:{...a.performanceEvidence,successful:3,failed:1}},{runId:'different'}])assert.equal(row({...a,...edit}).verified,false)
  b.metrics[2].unit='s';assert.equal(row(b).verified,false)
})

test('fixed groups and ramps use verified measurements and recompute peaks, rejecting partial evidence',()=>{
  const a=fixed(),b=fixed(true)
  b.rampResult.highestPassingConcurrency=999
  assert.equal(row(b).metrics[0].value,2)
  assert.equal(row(a).metrics.filter(m=>m.label.endsWith('· 输出吞吐')).length,3)
  assert.ok(!row(a).metrics.some(m=>m.label.endsWith('缓存命中率')))
  assert.deepEqual(sameConditions([row(a)],row(b)),[])
  a.fixedPrefixResult.groups[0].outputTokensPerSecond=99
  b.rampResult.levels[0].groups.pop()
  assert.equal(row(a).verified,false);assert.equal(row(b).verified,false)
})

test('grouping isolates changes in rule, target, model, load and version and orders peers chronologically',()=>{
  const a=accuracy(),b={...a,createdAt:'2026-01-09T01:00:00Z',runId:'earlier'}
  const rows=reportRows([a,b],'current')
  assert.deepEqual(sameConditions(rows,rows[0]).map(r=>r.id),['earlier',secret])
  for(const edit of [{target:'other'},{port:2200},{modelConfig:'different'},{caseCoverage:{...a.caseCoverage,catalogVersion:'new'}},{caseCoverage:{...a.caseCoverage,cases:[{...a.caseCoverage.cases[0],threshold:50}]}}])assert.ok(differences(row(a),row({...a,...edit})).length)
  const c=perf(),d=structuredClone(c);d.performance.concurrency=d.performanceEvidence.concurrency=1
  assert.deepEqual(differences(row(c),row(d)),['并发'])
})

test('only allowlisted summaries reach export or draft; no session, raw identifiers, or free text',()=>{
  const rows=[accuracy(),perf(),perf('evalscope'),fixed(),fixed(true)].map(row)
  const output=sanitizedReport(rows)
  assert.equal(new Set(output.map(r=>r.可比组)).size,5)
  assert.doesNotMatch(JSON.stringify(output),/SENSITIVE|current|outputs\//)
  for(const r of rows){
    const draft=analysisDraft([r],r.metrics[0].label)
    assert.doesNotMatch(draft,/SENSITIVE|current|outputs\//)
    assert.match(draft,/不调用工具/)
  }
  assert.throws(()=>analysisDraft(rows,'准确率'))
})

test('ramp charts never use stored peaks or unobserved levels; SLA and cache evidence are scenario-specific',()=>{
  const run=fixed(true)
  run.performance.concurrency=run.rampResult.evidence.concurrency=4
  const grp=run.rampResult.levels[1].groups[1]
  grp.ttftMeanMs=3
  grp.cacheHitRate=0
  grp.cacheSource='usage.prompt_tokens_details.cached_tokens'
  const a=row(run),points=concurrencyCurve([row(fixed()),a],a,'single')
  assert.deepEqual(points.map(p=>p.concurrency),[1,2])
  assert.equal(points[0].metrics.some(m=>m.label==='缓存命中率'),false)
  assert.equal(points[1].metrics.find(m=>m.label==='缓存命中率').value,0)
  assert.deepEqual(a.samples.filter(s=>s.exceeded.length).map(s=>[s.concurrency,s.scenario,s.exceeded]),[[2,'single',['ttftMeanMs']]])
  assert.equal(cacheComparison(a,a.samples[4]).平均TTFT变化百分比,200)
  assert.deepEqual(firstPlateau(points),[1,2])
  const comparison=JSON.parse(insightDraft([a],a,'single').split('\n').at(-1)).曲线.相邻档证据
  assert.deepEqual(comparison.并发,[1,2])
  assert.equal(comparison.时延.find(p=>p.指标==='平均 TTFT').后档,3)
  assert.equal(a.metrics[0].value,1)
  assert.doesNotMatch(insightDraft([a],a,'single'),/SENSITIVE|outputs\/|current|requests.jsonl/)
})

test('independent concurrency curves vary only concurrency, not request count, endpoint, configuration or engine',()=>{
  const a=perf(),b=perf(),bad=perf()
  b.performanceEvidence.concurrency=b.performance.concurrency=1
  bad.performanceEvidence.concurrency=bad.performance.concurrency=3
  bad.target='other'
  const anchor=row(a)
  const points=concurrencyCurve([anchor,row(b),row(b),row(bad),row(perf('evalscope'))],anchor,'none')
  assert.deepEqual(points.map(p=>p.concurrency),[1,2])
  assert.deepEqual(concurrencyCurve([anchor],row({...a,status:'failed'}),'none'),[])
})

test('scaling requires confirmed physical counts, the same configuration, measured level and scenario',()=>{
  const withCards=count=>{
    const run=fixed()
    for(const obj of [run.performance,run.fixedPrefixResult])Object.assign(obj,{cardCount:count,cardCountSource:'user_confirmed'})
    for(const g of run.fixedPrefixResult.groups)g.outputTokensPerSecondPerCard=16/count
    return run
  }
  const a=row(withCards(2)),b=row(withCards(4)),c=withCards(4)
  c.fixedPrefixResult.configSha256='a'.repeat(64)
  assert.deepEqual(scaling(b,a,'single',2),{基准卡数:2,对照卡数:4,加速比:1,扩展效率百分比:50})
  assert.equal(scaling(a,b,'multi',1),null)
  assert.equal(scaling(a,row(c),'multi',2),null)
  assert.equal(scaling(a,row(fixed()),'multi',2),null)
  assert.doesNotMatch(insightDraft([a,b],a,'multi',b),/SENSITIVE|outputs\/|current/)
})

test('accuracy thresholds and cross-model comparisons require matching rules and independently verified scores',()=>{
  const a=row(accuracy()),run=accuracy()
  run.modelConfig=run.caseCoverage.modelConfig='OTHER_SECRET'
  run.metrics[0].value=60;run.evidence.correct=18
  const b=row(run)
  assert.deepEqual(b.thresholds,[60]);assert.equal(comparisonAxis(a,b),'模型配置')
  assert.equal(acceptanceRates(a.acceptance).passed,0)
  assert.equal(acceptanceRates(b.acceptance).passed,100)
  assert.deepEqual(acceptanceRates({passed:0,failed:0,measured:1,unverified:1}),{judged:0,covered:1,total:2,passed:null,coverage:50})
  assert.doesNotMatch(insightDraft([a,b],a,'none',b),/SENSITIVE|OTHER_SECRET|outputs\/|current/)
  run.caseCoverage.cases[0].threshold=70
  const changed=row(run)
  assert.equal(comparisonAxis(a,changed),null)
  assert.throws(()=>insightDraft([a,changed],a,'none',changed))
})

test('large draft respects the bridge budget without cutting a measurement or shifting a missing column',()=>{
  const anchor=row(fixed())
  const rows=Array.from({length:32},(_,i)=>{
    const run=fixed()
    run.performance.concurrency=run.fixedPrefixResult.concurrency=i%4+1
    if(i%4===0)Object.assign(run.fixedPrefixResult.groups[0],{cacheHitRate:0.5,cacheSource:'usage.prompt_tokens_details.cached_tokens'})
    return row(run)
  })
  const draft=insightDraft([anchor,...rows],anchor,'none')
  assert.ok(draft.length<=8192)
  const data=JSON.parse(draft.split('\n').at(-1))
  assert.equal(data.曲线.按并发档[0].at(-1),50)
  assert.equal(data.曲线.按并发档[1].at(-1),null)
  assert.equal(data.由早到晚.length,6)
})

test('built-in ramp delivery keeps per-scenario SLA breaches and request evidence',async()=>{
  const {build}=await import('esbuild')
  const built=await build({entryPoints:['packages/testing/src/client/report-reports.ts'],format:'esm',bundle:true,write:false})
  const {reportDocument}=await import('data:text/javascript;base64,'+Buffer.from(built.outputFiles[0].contents).toString('base64'))
  const run=fixed(true)
  run.performance.concurrency=run.rampResult.evidence.concurrency=4
  run.rampResult.levels[1].groups[1].ttftMeanMs=3
  const compact=reportDocument([row(run)]).sections.find(s=>s.heading.startsWith('性能测试'))
  assert.equal(compact.tables[0].headers.length,8)
  assert.equal(compact.tables[0].rows[4][6],'3')
  const section=reportDocument([row(run)],[],new Date(),true).sections.find(s=>s.heading.startsWith('性能测试'))
  assert.ok(section.notes.join(' ').includes('TTFT ≤ 2 ms'))
  assert.deepEqual(section.tables[0].rows[4].slice(0,4),['2 / 单前缀','TTFT 超限','3','2'])
  assert.equal(section.tables[2].rows[4][2],'4 / 0')
  assert.equal(section.charts.length,9)
  assert.deepEqual(section.charts.find(c=>c.title.startsWith('单前缀 · 平均 TTFT')).points,[{c:1,v:1},{c:2,v:3}])
})

test('performance case details use the measured metric and its own rule, never the stored verdict',()=>{
  const run=perf()
  run.catalogVersion=secret
  const cases=[1,2].map(value=>({
    id:'PRIVATE_'+value,kind:'performance',status:'passed',reason:secret,metrics:[{metric:'output_throughput',value:999}],
    performanceRule:{...run.performance,dataset:run.dataset,inputLength:'natural',metrics:['output_throughput'],
      thresholds:[{metric:'output_throughput',op:'>=',value}]},
  }))
  run.caseCoverage={testType:'performance',planned:2,catalogVersion:secret,modelConfig:secret,cases}
  const [report]=sanitizedReport([row(run)])
  assert.deepEqual(report.用例明细.map(c=>c.结论),['通过','未通过'])
  assert.match(report.用例明细[1].核验详情,/输出吞吐 1 token\/s，要求 输出吞吐 ≥ 2/)
  assert.doesNotMatch(JSON.stringify(report.用例明细),/PRIVATE|SENSITIVE|999/)
})

test('JSON keeps each case verdict and threshold across retries without leaking case IDs',()=>{
  const run=accuracy()
  const binding=run.caseCoverage
  binding.cases.push({...binding.cases[0],id:'PRIVATE_CASE',threshold:50})
  binding.planned=2
  const rows=sanitizedReport([row(run),row({...run,runId:'retry'})])
  assert.deepEqual(rows[0].用例明细,[
    {用例:'C1',结论:'未通过',核验详情:'准确率 50%，要求 ≥ 60%'},
    {用例:'C2',结论:'通过',核验详情:'准确率 50%，要求 ≥ 50%'},
  ])
  assert.deepEqual(rows[1].用例明细,rows[0].用例明细)
  assert.doesNotMatch(JSON.stringify(rows),/SENSITIVE|PRIVATE_CASE|retry/)
})

test('one batch report preserves order, deduplicates cases and excludes unrelated evidence',async()=>{
  const good={...accuracy(),batchId:'b'}
  const batch={batchId:'b',modelConfig:secret,catalogVersion:secret,location:'ssh',target:secret,items:[
    {dataset:'gsm8k',status:'skipped',caseIds:['not-submitted']},
    {dataset:'aime2024',status:'completed',runId:good.runId},
    {dataset:'aime2024',status:'completed',runId:'foreign'},
    {dataset:'aime2024',status:'completed',runId:'missing'},
  ]}
  const rows=batchRows(batch,[good,{...good,runId:'foreign',batchId:'another'}],'current')
  assert.deepEqual(rows.map(r=>r.verified),[false,true,false,false])
  assert.equal(rows[0].acceptance.unverified,1)
  assert.equal(rows[1].caseResults[0].status,'failed')
  assert.equal(rows[2].id,'')
  const {build}=await import('esbuild')
  const result=await build({entryPoints:['packages/testing/src/client/report-reports.ts'],format:'esm',bundle:true,write:false})
  const {reportDocument}=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'))
  const doc=reportDocument(rows)
  assert.match(doc.title,/主任务/)
  assert.match(JSON.stringify(doc),/未提交.*缺少匹配记录.*用例验收明细.*未通过/)
  assert.doesNotMatch(JSON.stringify(doc),/SENSITIVE|not-submitted|foreign/)
})
