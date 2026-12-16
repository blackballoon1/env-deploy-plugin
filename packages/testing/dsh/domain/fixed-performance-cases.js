import { fixedBudget, fixedPrefixLoad, fixedPrefixResult, fixedPrefixSchema, rampResult } from './fixed-prefix.js'

export const fixedPerformanceUnits = Object.freeze({
  ttftMeanMs:'ms',ttftP95Ms:'ms',tpotMeanMs:'ms/token',tpotP95Ms:'ms/token',
  outputTokensPerSecond:'token/s',logicalTokensPerSecond:'token/s',requestsPerSecond:'req/s',
  outputTokensPerSecondPerCard:'token/s/card',cacheHitRate:'ratio',highestPassingConcurrency:'concurrency',
})
export const fixedPerformanceMetrics = Object.freeze(Object.keys(fixedPerformanceUnits).filter(k=>k!=='highestPassingConcurrency'))
const required = ['performanceMode','scenario','inputTokens','outputTokens','multiPrefixes','concurrency','numPrompts','metrics']
const metric = {type:'string',enum:Object.keys(fixedPerformanceUnits)}
const {cardCountSource,planId,...fields}=fixedPrefixSchema
export const fixedPerformanceRuleSchema = {
  type:'object',additionalProperties:false,required,properties:{...fields,
    scenario:{type:'string',enum:['none','single','multi']},concurrency:{type:'integer',minimum:1,maximum:32},numPrompts:{type:'integer',minimum:1,maximum:256},
    modelConfig:{type:'string',maxLength:120},metrics:{type:'array',items:metric,minItems:1,maxItems:fixedPerformanceMetrics.length,uniqueItems:true},
    thresholds:{type:'array',maxItems:18,items:{type:'object',additionalProperties:false,required:['metric','op','value'],properties:{metric,op:{type:'string',enum:['>=','<=']},value:{type:'number',minimum:0}}}},
  },
}
export function validateFixedRule(rule){
  if(!required.every(k=>Object.hasOwn(rule,k))||Object.keys(rule).some(k=>!Object.hasOwn(fixedPerformanceRuleSchema.properties,k))) throw Error('定长规则字段缺失或不支持；固定负载为无共享或共享 90%。')
  if(!['none','single','multi'].includes(rule.scenario)) throw Error('定长规则须选择 none、single 或 multi 场景。')
  const load=fixedPrefixLoad({...rule,testType:'performance',...('cardCount' in rule?{cardCountSource:'user_confirmed'}:{})})
  if(!Array.isArray(rule.metrics)||!rule.metrics.length||new Set(rule.metrics).size!==rule.metrics.length||!Array.from(rule.metrics).every(k=>load.ramp?k==='highestPassingConcurrency':fixedPerformanceMetrics.includes(k))) throw Error('摸高仅核验目标场景的最高已测达标并发，单档须选择受支持的实测指标。')
  if(rule.metrics.includes('outputTokensPerSecondPerCard')&&!load.cardCount) throw Error('单卡吞吐规则须声明物理卡数；执行时还须独立核实。')
  if(rule.metrics.some(k=>k.startsWith('tpot')) && load.outputTokens<2) throw Error('TPOT 测量至少需要 2 个输出 token。')
  if('thresholds' in rule){
    if(!Array.isArray(rule.thresholds)||rule.thresholds.length>(load.ramp?1:18)) throw Error('定长阈值数量不正确。')
    for(const t of rule.thresholds){
      if(!t || !Number.isFinite(t.value)||t.value<0 || (t.metric==='cacheHitRate'&&t.value>1)) throw Error('指标阈值须非负，缓存命中率按 0–1 输入。')
      if(load.ramp && (t.op!=='>='||!fixedBudget(load).levels.includes(t.value))) throw Error('摸高验收目标必须为计划档位之一，比较符为 >=。')
    }
  }
}
export function fixedMismatch(rule,input){
  if(input.performanceMode!=='fixed_prefix') return '用例要求定长合成输入；本次使用自然长度。'
  if(!!rule.ramp!==!!input.ramp) return '固定并发与 SLA 摸高不能互相替代。'
  const checks={inputTokens:'输入长度',outputTokens:'目标输出',multiPrefixes:'多前缀数',concurrency:'并发上限',numPrompts:'每组请求数',slaTtftMs:'TTFT 均值门槛',slaTpotMs:'TPOT 均值门槛',modelConfig:'模型配置',cardCount:'物理卡数'}
  const mismatches=[]
  for(const [k,label] of Object.entries(checks)) if(Object.hasOwn(rule,k)&&input[k]!==rule[k]) mismatches.push(`${label}要求 ${rule[k]}，本次 ${input[k]??'未指定'}`)
  if(rule.cardCount && input.cardCountSource!=='user_confirmed') mismatches.push('卡数未经用户核实')
  if(input.testType!=='performance'||'dataset' in input) mismatches.push('不是独立的定长负载')
  return mismatches.join('；')
}

// Revalidate the stored, sanitized groups rather than trusting a previously saved verdict.
// Unbound legacy runs are deliberately not retroactively associated with any catalog.
export function verifyFixedRun(run){
  if(run.performanceMode!=='fixed_prefix'||run.status!=='completed'||run.exitCode!==0||'dataset' in run) return null
  const p=run.performance
  const input={...p,performanceMode:p.mode,testType:run.testType,modelConfig:run.modelConfig}
  try{fixedPrefixLoad(input)}catch{return null}
  if(!p.ramp){
    const ev=fixedPrefixResult(run,{performanceEvidence:run.fixedPrefixResult})
    if(!ev||ev.groups.length!==3||ev.groups.some(g=>g.failed||g.inputLengthMatches!==p.numPrompts||g.outputLengthMatches!==p.numPrompts)) return null
    return {input,groups:ev.groups}
  }
  const evidence=run.rampResult?.evidence
  const measured=run.rampResult?.levels
  if(!Array.isArray(evidence?.levels)||!Array.isArray(measured)||measured.length!==evidence.levels.length) return null
  const levels=evidence.levels.map((e,i)=>e&&e.concurrency===measured[i]?.concurrency?{...e,groups:measured[i].groups}:null)
  const checked=rampResult(run,{rampEvidence:{...evidence,levels}})
  if(!checked||checked.stopReason==='incomplete_evidence')return null
  return {input,ramp:checked}
}
export function fixedVerdict(base,checked){
  const rule=base.performanceRule
  const invalid=reason=>({...base,status:'unverified',reason})
  let metrics
  if(rule.ramp){
    const r=checked.ramp, peak=r.highestPassingByScenario[rule.scenario], target=rule.thresholds?.[0]?.value
    const last=r.levels.at(-1)
    if(target!==undefined && last.concurrency<target) return invalid(`在并发 ${last.concurrency} 停止，目标场景尚未测到 ${target}，不推断是否达标。`)
    if(peak===null){
      const g=last.groups.find(g=>g.scenario===rule.scenario)
      return {...base,status:target===undefined?'measured':'failed',reason:`${rule.scenario} 场景首档 SLA 未达标，无已测达标并发。`,metrics:['ttftMeanMs','tpotMeanMs'].map(metric=>({metric,value:g[metric],unit:fixedPerformanceUnits[metric]}))}
    }
    metrics=[{metric:'highestPassingConcurrency',value:peak,unit:fixedPerformanceUnits.highestPassingConcurrency}]
  } else {
    const g=checked.groups.find(g=>g.scenario===rule.scenario)
    const missing=rule.metrics.filter(k=>!Number.isFinite(g[k]))
    if(missing.length) return invalid(`${rule.scenario} 缺少实测指标：${missing.join('、')}。`)
    metrics=rule.metrics.map(metric=>({metric,value:g[metric],unit:fixedPerformanceUnits[metric]}))
  }
  const values=new Map(metrics.map(m=>[m.metric,m.value]))
  const missed=(rule.thresholds??[]).filter(t=>t.op==='>='?values.get(t.metric)<t.value:values.get(t.metric)>t.value)
  const status=missed.length?'failed':rule.thresholds?.length?'passed':'measured'
  const reason=missed.length?missed.map(t=>`${t.metric} 实测 ${values.get(t.metric)}，要求 ${t.op} ${t.value}`).join('；'):status==='passed'?'满足所有验收阈值':'仅记录实测结果，未设验收阈值'
  return {...base,status,metrics,reason:`${rule.scenario} 场景：${reason}。`}
}
