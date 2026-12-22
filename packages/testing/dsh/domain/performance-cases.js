import { evaluationLoad, performanceResult } from './performance-evaluation.js'

import { validateFixedRule, fixedMismatch, verifyFixedRun, fixedVerdict } from './fixed-performance-cases.js'
export { fixedPerformanceMetrics, fixedPerformanceUnits, fixedPerformanceRuleSchema } from './fixed-performance-cases.js'
export const performanceCaseMetrics = Object.freeze(['request_throughput','output_throughput','ttft_p50','ttft_p95','e2e_p50','e2e_p95'])
const required = ['dataset','concurrency','numPrompts','inputLength','metrics']
const optional = ['modelConfig','thresholds']
function exactObject(obj, keys, optionalKeys = []) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj) || ![Object.prototype,null].includes(Object.getPrototypeOf(obj)) || !keys.every(k=>Object.hasOwn(obj,k))) throw new Error('性能规则字段不完整。')
  for (const key of Object.keys(obj)) if (!keys.includes(key) && !optionalKeys.includes(key)) throw new Error(`不支持的性能规则字段：${key}。`)
}
export function validatePerformanceRule(rule) {
  const fixed=rule?.performanceMode==='fixed_prefix'
  if(fixed) {
    if(![Object.prototype,null].includes(Object.getPrototypeOf(rule))) throw Error('定长规则格式无效。')
    validateFixedRule(rule)
  } else {
    exactObject(rule, required, optional)
    const {dataset,concurrency,numPrompts,inputLength} = rule
    evaluationLoad({testType:'performance',dataset,concurrency,numPrompts})
    if (inputLength !== 'natural') throw new Error('仅支持自然输入长度，不能验证固定输入长度。')
  }
  const {metrics}=rule
  if ('modelConfig' in rule && (typeof rule.modelConfig!=='string' || !/^[A-Za-z][A-Za-z0-9_-]{0,119}$/.test(rule.modelConfig))) throw new Error('无效模型配置名。')
  if (!fixed && (!Array.isArray(metrics) || !metrics.length || new Set(metrics).size!==metrics.length || !Array.from(metrics).every(m=>performanceCaseMetrics.includes(m)))) throw new Error('性能指标缺失、重复或不支持。')
  if ('thresholds' in rule) {
    if (!Array.isArray(rule.thresholds)) throw new Error('无效性能阈值列表。')
    for (const threshold of rule.thresholds) {
      exactObject(threshold,['metric','op','value'])
      if (!metrics.includes(threshold.metric) || !['>=','<='].includes(threshold.op) || !Number.isFinite(threshold.value)) throw new Error('阈值必须针对已选指标，使用 >= 或 <= 和有限数值。')
    }
  }
  return rule
}
function mismatch(row,input,source) {
  if (source==='builtin' && row.id==='PERF-001' && input.performanceMode!=='fixed_prefix') return '该用例要求固定输入长度；当前负载使用自然输入长度。'
  if (!row.performanceRule) return '尚无已确认的结构化性能规则。'
  try { validatePerformanceRule(row.performanceRule) } catch (error) { return error.message }
  const r=row.performanceRule, notes=[]
  if(r.performanceMode==='fixed_prefix') return fixedMismatch(r,input)
  if(input.performanceMode==='fixed_prefix') return '该用例要求自然输入，不能使用定长请求替代。'
  for (const [k,label] of [['dataset','数据集'],['concurrency','并发上限'],['numPrompts','请求数'],['modelConfig','模型配置']]) {
    if (Object.hasOwn(r,k) && r[k]!==input[k]) notes.push(`${label}要求 ${r[k]}，本次 ${input[k] ?? '未指定'}`)
  }
  if (input.testType && input.testType!=='performance') notes.push('本次不是性能测量')
  return notes.join('；')
}
export function planPerformanceCases(catalog,input) {
  const matched=[],unmatched=[]
  for (const row of catalog?.cases ?? []) {
    if (row.kind!=='performance') continue
    const {id,title,performanceRule:r}=row, reason=mismatch(row,input,catalog.source)
    if (reason) unmatched.push({id,title,reason})
    else if(r.performanceMode==='fixed_prefix') matched.push({id,title,reason:`${r.ramp?'SLA 摸高':'定长单档'} · ${r.scenario} · ${r.inputTokens}/${r.outputTokens} token · 并发上限 ${r.concurrency}，每组 ${r.numPrompts} 条；待核验 ${r.metrics.join('、')}。`})
    else matched.push({id,title,reason:`${r.dataset} 自然长度、并发上限 ${r.concurrency}、${r.numPrompts} 个请求匹配；待核验 ${r.metrics.join('、')}。`})
  }
  return {matched,unmatched}
}
export function bindPerformanceCases(catalog,input) {
  const {matched}=planPerformanceCases(catalog,input)
  if (!matched.length) return undefined // independent measurement; no retrospective mapping
  const rows=new Map(catalog.cases.map(c=>[c.id,c]))
  const cases=matched.map(({id,reason})=>({...structuredClone(rows.get(id)),status:'planned',reason}))
  return {testType:'performance',catalogVersion:catalog.version,source:catalog.source,name:catalog.name,modelConfig:input.modelConfig,planned:cases.length,covered:0,cases}
}
export function finishPerformanceCases(run) {
  const bound=run.caseCoverage
  const fixed=run.performance?.mode==='fixed_prefix'
  const fixedEvidence=fixed && verifyFixedRun(run)
  const checked=!fixed && run.status==='completed' && run.exitCode===0 && run.performance && performanceResult(run,run)
  const cases=bound.cases.map(row=>{
    // Never trust stored verdicts or measurements in case rows: recompute from run evidence.
    const {metrics:old,score,samples,...base}=row
    if (fixed) {
      if(!fixedEvidence || bound.testType!=='performance'||row.kind!=='performance'||mismatch(row,fixedEvidence.input,bound.source)) return {...base,status:'unverified',reason:'缺少与已绑定规则一致的完整定长证据。'}
      return fixedVerdict(base,fixedEvidence)
    }
    if (bound.testType!=='performance' || row.kind!=='performance' || !checked || checked.performanceEvidence.failed || mismatch(row,{...run.performance,dataset:run.dataset,modelConfig:run.modelConfig},bound.source)) return {...base,status:'unverified',reason:'缺少与已绑定规则一致的完整性能证据。'}
    const rule=row.performanceRule, metrics=checked.metrics.filter(m=>rule.metrics.includes(m.metric))
    const byName=new Map(metrics.map(m=>[m.metric,m.value]))
    const misses=(rule.thresholds ?? []).filter(t=>t.op==='>='?byName.get(t.metric)<t.value:byName.get(t.metric)>t.value)
    const status=misses.length?'failed':rule.thresholds?.length?'passed':'measured'
    return {...base,metrics,status,reason:misses.length?'未达标：'+misses.map(t=>`${t.metric} 实测 ${byName.get(t.metric)}，要求 ${t.op} ${t.value}`).join('；'):status==='passed'?'已核验全部请求与指标，达到全部阈值。':'已核验全部请求与指标，未设阈值。'}
  })
  return {...run,caseCoverage:{...bound,cases,covered:cases.filter(c=>['passed','failed','measured'].includes(c.status)).length}}
}
