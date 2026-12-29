import type {BatchRecord} from './accuracy-queue'
import {evaluationCommand,commandInputs} from '../../dsh/domain/evaluation-command.js'
import type {SuiteRow} from './suite-tables'
import {isSuiteBatch,sameSuitePlan,replaySuite,suiteSummary,suiteLoad} from '../../dsh/domain/evalscope-suite.js'
import { verifiedScore } from '../../dsh/domain/verified-score.js'
import { verifyFixedRun, fixedPerformanceUnits } from '../../dsh/domain/fixed-performance-cases.js'
import { finishPerformanceCases } from '../../dsh/domain/performance-cases.js'
import { evaluationLoad, performanceResult } from '../../dsh/domain/performance-evaluation.js'

// All text sent to a draft or exported comes from this vocabulary, not logs,
// source paths, errors, original case wording, model names or machine labels.
const datasets = new Map(Object.entries({evalscope_suite:'EvalScope 多场景',gsm8k:'GSM8K',aime2024:'AIME 2024',aime2026:'AIME 2026',ceval:'C-Eval',mmlu:'MMLU',livecodebench:'LiveCodeBench',gpqa:'GPQA',math500:'MATH-500',textvqa:'TextVQA',evalscope_prompt:'重复提示词',evalscope_aime2024:'AIME 2024 真实题面'}))
const naturalNames = new Map(Object.entries({output_throughput:'输出吞吐',request_throughput:'请求吞吐',ttft_p50:'首 token 延迟 P50',ttft_p95:'首 token 延迟 P95',e2e_p50:'端到端延迟 P50',e2e_p95:'端到端延迟 P95'}))
export const groupNames = {none:'无共享',single:'单前缀',multi:'多前缀'}
export const fixedNames = {outputTokensPerSecond:'输出吞吐',ttftMeanMs:'平均 TTFT',ttftP95Ms:'TTFT P95',tpotMeanMs:'平均 TPOT',tpotP95Ms:'TPOT P95',requestsPerSecond:'请求吞吐',logicalTokensPerSecond:'逻辑吞吐',outputTokensPerSecondPerCard:'单卡输出吞吐',cacheHitRate:'缓存命中率'}
export type Scenario=keyof typeof groupNames
export type FixedMetric=keyof typeof fixedNames
export type Sample={success:number;input:number;output:number;scenario:Scenario;concurrency:number;values:Record<FixedMetric,number|null>;exceeded:FixedMetric[]}
const states = new Map(Object.entries({completed:'已完成',running:'执行中',incomplete:'证据不完整',failed:'执行失败',cancelled:'已取消',queued:'等待中',stopping:'停止中'}))
export const reportState=(status:string)=>states.get(status)??'未确认'
type Metric = {label:string;unit:string;value:number}
type Acceptance = {passed:number;failed:number;measured:number;unverified:number}
export interface ReportRow {
  id:string;model:string;serviceModel?:string;time:number;mode:string;dataset:string;state:string;load:string;summary:string
  criteria:Record<string,unknown>;verified:boolean;metrics:Metric[];acceptance:Acceptance
  taskIndex?:number;reused?:boolean
  commands?:string[];serviceKey?:string
  caseResults?:{id:string;status:keyof Acceptance;detail?:string}[]
  rampDetails?:{concurrency:number;scenario:Scenario;prefix:number[];requests:number[];input:number[];output:number[];tokens:number[];matches:number[]}[]
  suite?:{separateWarmup?:number;config:Record<string,unknown>;rows:SuiteRow[];highest:number|null}
  incorrectIds?:number[]
  samples?:Sample[];cards?:number;limits?:Partial<Record<FixedMetric,number>>;thresholds?:number[];evaluator:string
}
// Runtime records include evidence fields beyond the compact TestingPanel UI type.
type Raw = Record<string,any>
const blank=():Acceptance=>({passed:0,failed:0,measured:0,unverified:0})
const positive=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n)&&n>0
// Only use metrics recomputed by finishPerformanceCases, never stored reasons or logs.
function performanceDetail(c:Raw){
  const rule=c.performanceRule
  const label=(key:string)=>naturalNames.get(key)??(key==='highestPassingConcurrency'?'最高达标并发':fixedNames[key as FixedMetric])
  const parts:string[]=[]
  if(rule.performanceMode==='fixed_prefix')parts.push(groupNames[rule.scenario as Scenario])
  if(rule.ramp&&!c.metrics.some((m:Raw)=>m.metric==='highestPassingConcurrency'))parts.push('无已测达标并发')
  for(const m of c.metrics)parts.push(`${label(m.metric)} ${m.value} ${m.unit}`)
  for(const t of rule.thresholds??[])parts.push(`要求 ${label(t.metric)} ${t.op==='>='?'≥':'≤'} ${t.value}`)
  return parts.join('，')
}
function summarize(run:Raw,score:number|null,results:NonNullable<ReportRow['caseResults']>):Acceptance {
  const binding=run.caseCoverage
  const counts=blank()
  if(!Array.isArray(binding?.cases))return counts
  counts.unverified=binding.cases.length
  if(!binding.catalogVersion||binding.modelConfig!==run.modelConfig||binding.planned!==binding.cases.length||run.engine==='evalscope'||(run.catalogVersion!=null&&binding.catalogVersion!==run.catalogVersion))return counts
  try {
    const performance=run.testType==='performance'
    if(performance&&run.catalogVersion!==binding.catalogVersion)return counts
    const cases=performance?finishPerformanceCases(run).caseCoverage.cases:binding.cases
    for(const c of cases){
      let status=performance?c.status:'unverified'
      if(!performance&&score!=null&&c.kind==='accuracy'&&c.scope==='full'&&c.dataset===run.dataset){
        if(c.threshold===null)status='measured'
        else if(Number.isFinite(c.threshold)&&c.threshold>=0&&c.threshold<=100)status=score>=c.threshold?'passed':'failed'
      }
      if(typeof c.id==='string'){
        const verdict=['passed','failed','measured'].includes(status)?status:'unverified'
        const detail=verdict==='unverified'?undefined:performance?performanceDetail(c):
          `准确率 ${score}%${c.threshold===null?'':`，要求 ≥ ${c.threshold}%`}`
        results.push({id:c.id,detail,status:verdict})
      }
      if(status==='passed'||status==='failed'||status==='measured'){
        counts[status as keyof Acceptance]++;counts.unverified--
      }
    }
    return counts
  }catch{results.length=0;return {...blank(),unverified:binding.cases.length}}
}

function normalize(r:Raw):ReportRow {
  const p=r.performance,accuracy=r.testType==='accuracy',fixed=!accuracy&&p?.mode==='fixed_prefix',prompt=r.engine==='evalscope'
  const dataset=fixed?'合成 token':datasets.get(r.dataset)??'未知数据集'
  const mode=accuracy?'AISBench 精度':fixed?p.ramp?'内置并发摸高':'内置定长对照':prompt?'EvalScope 性能':'AISBench 性能'
  const state=reportState(r.status)
  const base:ReportRow={id:r.runId,model:typeof r.modelConfig==='string'?r.modelConfig:'',time:Date.parse(r.createdAt),mode,dataset,state,
    evaluator:r.location==='local'?'本地':r.location==='ssh'?`SSH · ${r.target}${r.port?`:${r.port}`:''}`:'未知',
    load:'',summary:r.status==='completed'?'未通过证据核对':state,criteria:{},verified:false,metrics:[],acceptance:blank()}
  if(Array.isArray(r.caseCoverage?.cases)){
    base.acceptance.unverified=r.caseCoverage.cases.length
    base.caseResults=r.caseCoverage.cases.filter((c:Raw)=>typeof c?.id==='string').map((c:Raw)=>({id:c.id,status:'unverified'}))
  }
  if(r.status!=='completed'||r.exitCode!==0||!base.model||!Number.isFinite(base.time))return base
  if(!['local','ssh'].includes(r.location)||(r.location==='ssh'&&(!r.target||typeof r.target!=='string')))return base
  const criteria:Record<string,unknown>={工具与模式:mode,模型配置:base.model,数据集:dataset,评测端:JSON.stringify([r.location,r.target,r.port]),清单版本:r.catalogVersion??r.caseCoverage?.catalogVersion,
    项目:r.projectKey,用例与规则:JSON.stringify(r.caseCoverage?.cases?.map((c:Raw)=>[c.id,c.kind,c.dataset,c.scope,c.threshold,c.performanceRule]))}
  const metrics:Metric[]=[]
  let load='',summary='',score:number|null=null
  try {
    if(prompt&&r.dataset==='evalscope_suite'&&p?.mode==='suite'){
      const checked=replaySuite(p,r.suiteResult.rows)
      const rows=checked.rows.filter(row=>!row.warm)
      load=`${p.suite.source} · ${p.suite.scenario} · 并发 ${p.suite.levels.join('/')}`
      const separateWarmup=checked.rows.filter(row=>row.warm).reduce((n,row)=>n+row.count,0)
      base.suite={config:p.suite,rows,highest:checked.highest,separateWarmup}
      summary=suiteSummary(p,checked.rows,checked)
      if(rows.length===1)summary+=' E2E 吞吐 '+Number(rows[0].totalRate.toFixed(3))+' token/s'
      Object.assign(criteria,{计划:JSON.stringify(suiteLoad(p.suite,p.nativeWarmup===true).suite),原生预热:p.nativeWarmup===true,配置摘要:rows[0].identity})
      for(const row of rows){
        const label=`${row.group} C${row.c} R${row.round}`
        metrics.push({label:label+' E2E 吞吐',value:row.totalRate,unit:'token/s'},{label:label+' E2E P95',value:row.e2e.p95,unit:'ms'},{label:label+' 输出吞吐',value:row.throughput,unit:'token/s'},{label:label+' TTFT '+p.suite.ttftStat,value:row.ttft[p.suite.ttftStat],unit:'ms'})
        if(row.tpot)metrics.push({label:label+' TPOT '+p.suite.tpotStat,value:row.tpot[p.suite.tpotStat],unit:'ms/token'})
      }
    }else if(fixed){
      if(r.engine!==undefined&&r.engine!=='fixed')return base
      const result=verifyFixedRun(r)
      if(!result)return base
      load=`${p.inputTokens} → ${p.outputTokens} token · ${p.multiPrefixes} 前缀 · ${p.ramp?'最高':''}并发 ${p.concurrency} · 每组 ${p.numPrompts} 条${p.cardCount?` · ${p.cardCount} 卡`:''}`
      Object.assign(criteria,{输入:p.inputTokens,输出:p.outputTokens,多前缀数:p.multiPrefixes,并发:p.concurrency,每组请求数:p.numPrompts,物理卡数:p.cardCount,TTFT门槛:p.slaTtftMs,TPOT门槛:p.slaTpotMs,配置摘要:result.ramp?.configSha256??r.fixedPrefixResult?.configSha256})
      const lengths=new Set(result.ramp?.evidence.levels.map((l:Raw)=>l.maxModelLen)??[r.fixedPrefixResult?.maxModelLen])
      if(lengths.size!==1)return base
      criteria.最大上下文=[...lengths][0]
      base.cards=p.cardCount
      if(result.ramp)base.limits={ttftMeanMs:p.slaTtftMs,tpotMeanMs:p.slaTpotMs}
      const levels=result.ramp?.levels??[{concurrency:p.concurrency,groups:result.groups}]
      base.samples=levels.flatMap(({concurrency,groups}:Raw)=>groups.map((g:Raw)=>{
        const values={} as Sample['values'],exceeded:FixedMetric[]=[]
        for(const k of Object.keys(fixedNames) as FixedMetric[]){
          values[k]=g[k]===null?null:k==='cacheHitRate'?g[k]*100:g[k]
          const limit=base.limits?.[k]
          if(limit!==undefined&&g[k]>limit)exceeded.push(k)
        }
        return {scenario:g.scenario,concurrency,values,exceeded,success:g.successful,input:g.promptTokens/g.successful,output:g.completionTokens/g.successful}
      }))
      if(result.ramp){
        base.rampDetails=levels.flatMap(({groups,concurrency}:Raw)=>groups.map((g:Raw)=>({
          concurrency,scenario:g.scenario,prefix:[g.prefixCount,g.prefixTokens],requests:[g.successful,g.failed],
          input:[g.minInputTokens,g.maxInputTokens],output:[g.minOutputTokens,g.maxOutputTokens],
          tokens:[g.promptTokens,g.completionTokens],matches:[g.inputMatchRatio,g.outputMatchRatio],
        })))
        const ramp=result.ramp
        load+=` · TTFT ≤ ${p.slaTtftMs} ms / TPOT ≤ ${p.slaTpotMs} ms/token`
        summary=`共同达标最高档：${ramp.highestPassingConcurrency??'无'} · ${ramp.stopReason==='limit_reached'?'达到计划上限':'首个违约档 '+ramp.levels.at(-1)?.concurrency}`
        if(ramp.highestPassingConcurrency!=null)metrics.push({label:'三组共同最高达标并发',value:ramp.highestPassingConcurrency,unit:'并发'})
        for(const key of Object.keys(groupNames) as (keyof typeof groupNames)[]){
          const peak=ramp.highestPassingByScenario[key]
          if(peak!=null)metrics.push({label:`${groupNames[key]} · 最高达标并发`,value:peak,unit:'并发'})
        }
      }else for(const g of result.groups??[]){
        for(const key of Object.keys(fixedNames) as (keyof typeof fixedNames)[]){
          const value=g[key],ratio=key==='cacheHitRate'
          if(Number.isFinite(value))metrics.push({label:`${groupNames[g.scenario as keyof typeof groupNames]} · ${fixedNames[key]}`,unit:ratio?'%':fixedPerformanceUnits[key],value:ratio?value*100:value})
        }
        summary='三组请求与长度已核对'
      }
    }else if(accuracy){
      if(p||(r.engine!==undefined&&r.engine!=='aisbench'))return base
      score=verifiedScore(r.dataset,r.metrics,r.evidence)
      if(score==null)return base
      base.incorrectIds=r.evidence.incorrectIds
      for(const [field,label] of [['modelId','模型标识'],['modelVersion','模型版本'],['quantization','量化方式']]){
        if(typeof r[field]==='string'&&r[field])criteria[label]=r[field]
      }
      metrics.push({label:'准确率',value:score,unit:'%'})
      load=`全量 ${r.evidence.valid} 题`;summary=`答对 ${r.evidence.correct} / ${r.evidence.valid}`
      Object.assign(criteria,{样本版本:r.dataset==='gsm8k'?r.evidence.splitBlob:r.evidence.splitSha256,模板修订:r.evidence.configRevision,模板:r.evidence.datasetConfig})
    }else{
      if(!p||Object.keys(p).some(k=>!['concurrency','numPrompts'].includes(k)))return base
      if(prompt){
        if(!['evalscope_prompt','evalscope_aime2024'].includes(r.dataset)||![p.concurrency,p.numPrompts].every(v=>positive(v)&&Number.isSafeInteger(v))||p.concurrency>64||p.numPrompts>256||p.concurrency>p.numPrompts)return base
      }else{
        if(r.engine!==undefined&&r.engine!=='aisbench')return base
        evaluationLoad({testType:'performance',dataset:r.dataset,...p})
      }
      const verified=performanceResult(r,r)
      if(!verified||verified.performanceEvidence.failed)return base
      load=`并发 ${p.concurrency} · ${p.numPrompts} 条${prompt?' · 最多输出 128 token':''}`
      summary=`${p.numPrompts} 条请求全部成功`
      Object.assign(criteria,{并发:p.concurrency,请求数:p.numPrompts})
      for(const [name,label] of naturalNames){
        const m=verified.metrics.find(item=>item.metric===name)
        if(m)metrics.push({label,value:m.value,unit:m.unit})
      }
    }
  }catch{return base}
  const caseResults:NonNullable<ReportRow['caseResults']>=[]
  const acceptance=summarize(r,score,caseResults)
  if(accuracy&&acceptance.passed+acceptance.failed)base.thresholds=Array.from(new Set<number>(r.caseCoverage.cases
    .filter((c:Raw)=>c.kind==='accuracy'&&c.dataset===r.dataset&&c.scope==='full'&&Number.isFinite(c.threshold)&&c.threshold>=0&&c.threshold<=100)
    .map((c:Raw)=>c.threshold)))
  const driver={...r,engine:r.engine??'aisbench'}
  const stages=base.suite?.rows??[undefined]
  const commands=fixed?['python3 fixed-prefix-worker.py "${WORKER_PAYLOAD_BASE64:?}"']:stages.flatMap(point=>{
    const command=evaluationCommand(driver,point,true)
    return command?[(point?`并发 ${point.c} · ${groupNames[point.group as Scenario]??'自然'} · 第 ${point.round} 轮 · `:'')+command.text]:[]
  })
  const endpoint=commandInputs(r.commandInputs?.[stages[0]?.index??0])
  const serviceKey=JSON.stringify([endpoint.model,endpoint.url,r.modelId,r.modelVersion,r.quantization])
  return {...base,serviceModel:p?.suite?.serviceUrl?base.model:endpoint.model??r.modelId,caseResults,verified:true,criteria,load,metrics,summary,acceptance,commands,serviceKey}
}

export function reportRows(runs:readonly unknown[],sessionId:string):ReportRow[]{
  const rows:ReportRow[]=[]
  const ids=new Set<string>()
  for(const value of runs){
    const r=value as Raw
    if(!r||!sessionId||r.sessionId!==sessionId||!['accuracy','performance','stability'].includes(r.testType)||typeof r.runId!=='string'||!r.runId||ids.has(r.runId))continue
    ids.add(r.runId)
    try{
      if(r.testType==='stability'){
        const result=r.stabilityResult
        rows.push({id:r.runId,model:typeof r.modelConfig==='string'?r.modelConfig:'',time:Date.parse(r.createdAt),mode:'长稳观测',dataset:'连续服务',state:reportState(r.status),evaluator:r.location==='local'?'本地':r.location==='ssh'?`SSH · ${r.target}${r.port?`:${r.port}`:''}`:'未知',load:result?`${result.durationSeconds} 秒 · 每 ${result.intervalSeconds} 秒 · 窗口 ${result.windowSeconds} 秒`:'运行证据待完成',summary:result?`已测 ${result.completed} 次 · 失败 ${result.failed} · ${result.stopReason==='duration'?'到时':result.stopReason==='manual'?'手动停止':'提前停止'}`:'长稳运行记录',criteria:{},verified:false,metrics:[],acceptance:blank()})
      }else rows.push(normalize(r))
    }catch{ /* malformed legacy record; never use as evidence */ }
  }
  return rows.sort((a,b)=>b.time-a.time)
}
export function differences(a:ReportRow,b:ReportRow){
  if(!a.verified||!b.verified)return ['缺少完整核验证据']
  return Array.from(new Set([...Object.keys(a.criteria),...Object.keys(b.criteria)])).filter(k=>a.criteria[k]!==b.criteria[k])
}
export function sameConditions(rows:ReportRow[],anchor:ReportRow){
  return rows.filter(r=>!differences(anchor,r).length).sort((a,b)=>a.time-b.time)
}
export function reportModelLabel(r:ReportRow){
  return [r.model,r.criteria.模型标识,r.criteria.模型版本,r.criteria.量化方式].filter(Boolean).join(' · ')
}
export function errorChanges(base:ReportRow,current:ReportRow){
  if(base===current||!base.incorrectIds||!current.incorrectIds)return null
  if(differences(base,current).length&&!['模型配置','模型版本','量化方式','配置与量化方式'].includes(comparisonAxis(base,current)??''))return null
  const before=new Set(base.incorrectIds),after=new Set(current.incorrectIds)
  return {新增错题:current.incorrectIds.filter(id=>!before.has(id)),转为答对:base.incorrectIds.filter(id=>!after.has(id)),
    两轮均错:current.incorrectIds.filter(id=>before.has(id))}
}
export function acceptanceRates(a:Acceptance){
  const judged=a.passed+a.failed, covered=judged+a.measured,total=covered+a.unverified
  return {judged,covered,total,passed:judged?a.passed*100/judged:null,coverage:total?covered*100/total:null}
}
// Change only the indicated dimension. Never collapse repeats, or use an
// evaluator address as a proxy for a deployment or physical card count.
export function comparisonAxis(anchor:ReportRow,row:ReportRow){
  const delta=differences(anchor,row)
  const a=anchor.criteria,b=row.criteria
  if(delta.includes('量化方式')&&delta.every(k=>k==='模型配置'||k==='量化方式')&&
    a.模型标识&&a.模型版本&&a.量化方式&&b.量化方式)return delta.length===1?'量化方式':'配置与量化方式'
  if(delta.length===1&&delta[0]==='模型版本'&&a.模型标识&&a.模型版本&&b.模型版本&&a.量化方式)return '模型版本'
  if(delta.includes('模型配置')&&delta.every(k=>['模型配置','模型标识','模型版本','量化方式'].includes(k)))return '模型配置'
  if(delta.length!==1)return null
  if(delta[0]==='物理卡数')return anchor.cards&&row.cards?delta[0]:null
  return ['模型配置','评测端','配置摘要'].includes(delta[0])?delta[0]:null
}
export function change(value:number|null,base:number|null){
  if(value===null||base===null||base<=0)return null
  const pct=(value/base-1)*100
  return Number.isFinite(pct)?pct:null
}
export function cacheComparison(row:ReportRow,point:Sample){
  const base=row.samples?.find(s=>s.concurrency===point.concurrency&&s.scenario==='none')?.values
  if(!base||point.scenario==='none')return null
  const v=point.values
  return {输出吞吐变化百分比:change(v.outputTokensPerSecond,base.outputTokensPerSecond),平均TTFT变化百分比:change(v.ttftMeanMs,base.ttftMeanMs),平均TPOT变化百分比:change(v.tpotMeanMs,base.tpotMeanMs)}
}
export function scaling(a:ReportRow,b:ReportRow,scenario:Scenario,concurrency:number){
  if(comparisonAxis(a,b)!=='物理卡数'||!a.cards||!b.cards)return null
  const [small,large]=a.cards<b.cards?[a,b]:[b,a]
  const throughput=(r:ReportRow)=>r.samples?.find(s=>s.scenario===scenario&&s.concurrency===concurrency)?.values.outputTokensPerSecond
  const x=throughput(small),y=throughput(large)
  if(!x||y==null)return null
  const speedup=y/x,efficiency=speedup*100*small.cards!/large.cards!
  return Number.isFinite(efficiency)?{基准卡数:small.cards,对照卡数:large.cards,加速比:speedup,扩展效率百分比:efficiency}:null
}
export type CurvePoint={concurrency:number;metrics:Metric[];selected:boolean}
export function concurrencyCurve(rows:ReportRow[],anchor:ReportRow,scenario:Scenario):CurvePoint[]{
  if(!anchor.verified||typeof anchor.criteria.并发!=='number')return []
  // Each ramp is its own experiment. For independent runs use the selected
  // observation at its level and the latest matching observation elsewhere.
  const candidates=anchor.limits?[anchor]:[...rows.filter(r=>differences(anchor,r).join()==='并发').sort((a,b)=>a.time-b.time),anchor]
  const points=new Map<number,CurvePoint>()
  for(const r of candidates){
    if(!r.samples)points.set(r.criteria.并发 as number,{concurrency:r.criteria.并发 as number,metrics:r.metrics,selected:r===anchor})
    else for(const s of r.samples.filter(v=>v.scenario===scenario)){
      const metrics=(Object.keys(fixedNames) as FixedMetric[]).flatMap(k=>{
        const value=s.values[k]
        return value===null?[]:[{label:fixedNames[k],unit:k==='cacheHitRate'?'%':fixedPerformanceUnits[k],value}]
      })
      points.set(s.concurrency,{concurrency:s.concurrency,metrics,selected:r===anchor})
    }
  }
  return [...points.values()].sort((a,b)=>a.concurrency-b.concurrency)
}
export function plateauEvidence(points:CurvePoint[]){
  for(let i=1;i<points.length;i++){
    const left=points[i-1],right=points[i]
    if(left.concurrency>=right.concurrency)continue
    const pairs=left.metrics.flatMap(m=>{
      const next=right.metrics.find(v=>v.label===m.label&&v.unit===m.unit)
      return next&&Number.isFinite(m.value)&&Number.isFinite(next.value)
        ?[{指标:m.label,单位:m.unit,前档:m.value,后档:next.value}]:[]
    })
    const output=pairs.find(p=>p.指标==='输出吞吐')
    if(!output||output.后档>output.前档)continue
    const latency=pairs.filter(p=>['平均 TTFT','平均 TPOT','首 token 延迟 P95','端到端延迟 P95'].includes(p.指标))
    return {并发:[left.concurrency,right.concurrency],吞吐:output,时延:latency}
  }
  return null
}
export function firstPlateau(points:CurvePoint[]){
  return plateauEvidence(points)?.并发??null
}
export function acceptanceText({passed,failed,measured,unverified}:Acceptance){
  return [passed&&`通过 ${passed}`,failed&&`未通过 ${failed}`,measured&&`仅测量 ${measured}`,unverified&&`待核验 ${unverified}`].filter(Boolean).join(' · ')||'按实测指标报告'
}
export function sanitizedReport(rows:ReportRow[]){
  const groups:ReportRow[]=[]
  const cases=new Map<string,string>()
  return rows.map((r,i)=>{
    let index=groups.findIndex(a=>!differences(a,r).length)
    if(r.verified&&index===-1)index=groups.push(r)-1
    const details=r.caseResults?.map(c=>{
      if(!cases.has(c.id))cases.set(c.id,'C'+(cases.size+1))
      return {用例:cases.get(c.id),结论:({passed:'通过',failed:'未通过',measured:'仅测量',unverified:'待核验'})[c.status],核验详情:c.detail}
    })
    return {序号:i+1,可比组:r.verified?index+1:null,场景:r.mode,数据集:r.dataset,状态:r.state,条件:r.load,摘要:r.summary,本次验收:acceptanceText(r.acceptance),用例明细:details,已核对指标:r.metrics,实测档位:r.verified?r.samples:undefined,精度门槛:r.thresholds}
  })
}
export function insightDraft(rows:ReportRow[],anchor:ReportRow,scenario:Scenario,peer?:ReportRow,baseline?:ReportRow){
  if(!anchor.verified||!rows.includes(anchor)||peer&&(!rows.includes(peer)||!comparisonAxis(anchor,peer)))throw Error('不支持的对比条件')
  const curve=concurrencyCurve(rows,anchor,scenario)
  const plateau=plateauEvidence(curve)
  // The bridge accepts 8192 characters. Keep whole observations, never cut JSON.
  const describe=(r:ReportRow)=>({条件:r.load,摘要:r.summary,验收:acceptanceText(r.acceptance),精度门槛:r.thresholds,
    指标:r.samples?undefined:r.metrics,档位:r.samples?.map(s=>[s.concurrency,groupNames[s.scenario],s.values.outputTokensPerSecond,s.values.ttftMeanMs,s.values.tpotMeanMs,s.values.cacheHitRate,s.values.outputTokensPerSecondPerCard,s.exceeded.map(k=>fixedNames[k])])})
  const group=sameConditions(rows,anchor)
  if(baseline&&!group.includes(baseline))throw Error('基准轮不在同条件组内')
  const reference=baseline??group[0]
  function errorCounts(base:ReportRow){
    const errors=errorChanges(base,anchor)
    return errors?Object.fromEntries(Object.entries(errors).map(([k,v])=>[k,v.length])):undefined
  }
  const code=(r:ReportRow)=>'R'+(group.indexOf(r)+1)
  const history=group.slice(-6)
  const trend=anchor.metrics.map(m=>`${m.label} (${m.unit})`)
  const columns=[...new Set(curve.flatMap(p=>p.metrics.map(m=>`${m.label} (${m.unit})`)))]
  const levels=curve.map(p=>[p.concurrency,...columns.map(k=>p.metrics.find(m=>`${m.label} (${m.unit})`===k)?.value??null)])
  const data={模式:anchor.mode,数据集:anchor.dataset,选中编号:code(anchor),选中轮:describe(anchor),
    选中轮相对基准错题数:errorCounts(reference),
    基准编号:code(reference),基准指标:reference.metrics.map(m=>[m.label,m.unit,m.value]),
    档位列:anchor.samples?'并发,场景,输出token/s,平均TTFT(ms),平均TPOT(ms/token),缓存命中率%,单卡token/s,超限项':undefined,
    横比:peer?{对比维度:comparisonAxis(anchor,peer),对照轮:describe(peer),选中轮相对对照错题数:errorCounts(peer)}:undefined,
    曲线:curve.length?{场景:anchor.samples?groupNames[scenario]:anchor.mode,首次吞吐不增区间:plateau?.并发??null,相邻档证据:plateau,
      列:anchor.limits?undefined:['并发',...columns],按并发档:anchor.limits?undefined:levels}:undefined,
    同条件趋势列:trend,轮次编号:history.map(code),由早到晚:history.map(r=>anchor.metrics.map(m=>r.metrics.find(o=>o.label===m.label&&o.unit===m.unit)?.value??null))}
  const prompt='仅分析下列脱敏实测证据，不调用工具、不执行测试。给出验收结论、差距和可复验的调优建议。精度差距用百分点。按实测档分析吞吐、时延、SLA 和潜在瓶颈，前缀收益对比同档无共享；扩展效率仅在只改变卡数时按同档同场景吞吐倍数除以卡数倍数。分开讨论不同配置和场景；缺测不是零，不外推、不把相关性当因果，标明还需哪些证据。\n'
  const instruction=prompt+'每条结论和建议请引用轮次编号、横比对照轮或场景与并发档，并列出实测数值。按基准编号计算变化。横比用选中轮减对照轮，管理员标签不能证明量化导致精度变化。\n'
  const draft=instruction+JSON.stringify(data)
  if(draft.length<=8192)return draft
  const compact=instruction+'未附完整曲线与历史。\n'+JSON.stringify({...data,曲线:undefined,同条件趋势列:undefined,轮次编号:undefined,由早到晚:undefined})
  if(compact.length>8192)throw Error('证据超过草稿容量')
  return compact
}
export function analysisDraft(rows:ReportRow[],label:string){
  const anchor=rows.at(-1)
  if(!anchor?.verified||rows.some(r=>differences(anchor,r).length))throw Error('仅支持已核对的同条件记录。')
  const series=rows.slice(-6).map((r,i)=>({轮次:i+1,摘要:r.summary,本次验收:acceptanceText(r.acceptance),指标:r.metrics.find(m=>m.label===label)??null}))
  return `请只分析以下已脱敏的 POC 实测结果，不调用工具或启动测试。按时间从早到晚，结合验收结论解释变化和下一步排查建议。缺测不作零值；不推断未测并发、模型版本或瓶颈原因。\n${anchor.mode} · ${anchor.dataset} · ${anchor.load}\n${JSON.stringify(series)}`
}

export function suiteItem(item?:BatchRecord['items'][number],nativeWarmup=true){
  const load=item?.load
  if(item?.dataset!=='evalscope_suite'||!load||!('engine' in load)||load.engine!=='evalscope'||load.dataset!==item.dataset||load.testType!=='performance'||load.suite?.strategy!=='fixed')return
  try{
    const plan=suiteLoad(load.suite,nativeWarmup),s=plan.suite
    const scenario=({natural:'自然长度',none:'无共享',single:'单前缀',multi:`${s.prefixes} 前缀`,three:'三组对照'} as Record<string,string>)[s.scenario]
    const share=['single','multi','three'].includes(s.scenario)?` · 目标共享 ${s.share}%`:''
    const title=`${s.lengths.join('/')||'自然'} → ${s.output} token · ${scenario}${share}`
    return {plan,title,label:`${title} · 并发 ${plan.concurrency} · 正式 ${plan.numPrompts} · 预热 ${plan.preheat}`}
  }catch{return}
}

// A budget acknowledgment is not a measurement parameter for reused runs.
function measurementPlan(plan:Raw){
  const suite={...plan?.suite}
  delete suite.largeBudget
  return {...plan,suite}
}
// The journal defines order and scope. Only a matching verified run supplies metrics.
export function batchRows(batch:BatchRecord,runs:readonly unknown[],sessionId:string):ReportRow[]{
  if(!sessionId||batch.sessionId&&batch.sessionId!==sessionId)return []
  const members=new Map<string,Raw>()
  for(const value of runs){
    const r=value as Raw
    if(r?.sessionId===sessionId&&r.modelConfig===batch.modelConfig&&
       r.location===batch.location&&r.target===batch.target&&r.port===batch.port&&
       (r.catalogVersion??r.caseCoverage?.catalogVersion??batch.catalogVersion)===batch.catalogVersion)members.set(r.runId,r)
  }
  const states={queued:'等待中',running:'执行中',completed:'缺少匹配记录',failed:'执行失败',incomplete:'证据不完整',skipped:'未提交',interrupted:'执行中断'}
  const used=new Set<string>()
  return batch.items.map((item,index)=>{
    const r=item.runId&&!used.has(item.runId)?members.get(item.runId):undefined
    if(item.runId)used.add(item.runId)
    const load=item.load,performance=load?.testType==='performance'
    const fixed=performance&&'performanceMode' in load
    const evalscope=isSuiteBatch(batch),suite=evalscope?suiteItem(item,r?.performance?.nativeWarmup===true):undefined
    const matches=r&&r.testType===(load?.testType??'accuracy')&&(evalscope?
      suite&&r.dataset===item.dataset&&r.engine==='evalscope'&&r.catalogVersion===batch.catalogVersion&&
        (item.reused===true?r.batchId==null:r.batchId===batch.batchId)&&
        sameSuitePlan(measurementPlan(suite.plan),measurementPlan(r.performance)):
      r.batchId===batch.batchId&&(!fixed||!!load.ramp===!!r.performance?.ramp)&&(r.performanceMode??r.dataset)===item.dataset&&
      (!load||Object.entries(load).every(([key,value])=>['testType','dataset','performanceMode'].includes(key)||r.performance?.[key]===value)))
    const row=matches?reportRows([r],sessionId)[0]:undefined
    const ids=new Set<string>(item.caseIds??(matches?r?.caseCoverage?.cases?.map((c:Raw)=>c.id):[])??[])
    const results=new Map(row?.caseResults?.map(c=>[c.id,c]))
    const complete=item.status==='completed'&&row?.verified
    const caseResults=[...ids].map(id=>(complete&&results.get(id))||{id,status:'unverified' as const})
    if(complete){
      const acceptance=blank()
      for(const c of caseResults)acceptance[c.status]++
      return {...row,taskIndex:index+1,caseResults,acceptance,...(suite&&{load:suite.label,reused:item.reused===true})}
    }
    const state=item.status==='completed'&&row?'证据未通过核验':states[item.status]
    return {id:matches?r!.runId:'',model:batch.modelConfig,time:Date.parse(batch.createdAt),taskIndex:index+1,
      mode:evalscope?'EvalScope 性能':fixed?load.ramp?'内置并发摸高':'内置定长对照':performance?'AISBench 性能':'AISBench 精度',
      dataset:fixed?'合成 token':datasets.get(item.dataset)??'未知数据集',state,load:suite?.label??'',summary:item.status==='completed'&&!row?(r?'运行与计划不一致，已排除指标':'未读取到对应运行'):'',
      verified:false,criteria:{},metrics:[],evaluator:'',acceptance:{...blank(),unverified:ids.size},caseResults}
  })
}
