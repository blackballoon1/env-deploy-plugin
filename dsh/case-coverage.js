// Cases represent acceptance requirements, not individual benchmark samples. Model-specific
// requirements are not part of the v1 catalog schema; isolate runs by their model config.
import { accuracyEligibility } from './domain/case-suggestions.js'
import { isDeepStrictEqual } from 'node:util'
import { finishPerformanceCases } from './domain/performance-cases.js'

const labels = new Map([['accuracy','精度'],['performance','性能'],['stability','长稳'],['reliability','可靠性'],['other','其他']])
const kinds = [...labels.keys()]
const moduleOf = row => row.module || labels.get(row.kind) || '其他'
const coveredStatus = status => ['passed','failed','measured'].includes(status)
const verifiedSplits = new Map([
  ['gsm8k', {count:1319, key:'splitBlob', digest:'e4c2ff4942b9a78bd74f04141224c11e28d12dc9', config:'gsm8k_gen_0_shot_cot_chat_prompt', label:'GSM8K test'}],
  ['aime2024', {count:30, key:'splitSha256', digest:'9caf1c9710b8f7c32fe4718c6d5759ad56fdc77c56ccb055ee4bffe87978f507', config:'aime2024_gen_0_shot_chat_prompt', label:'AIME 2024'}],
  ['aime2026', {count:30, key:'splitSha256', digest:'52822957957a3f577d1e9706c36a66a8108a3f99b6aff424cfb72dff0094a9ee', config:'aime2026_gen_0_shot_chat_prompt', label:'AIME 2026'}],
])
export const verifiedSplitLabel = dataset => verifiedSplits.get(dataset)?.label
const fields = ['id','title','kind','dataset','threshold','scope']
const original = ['schema','module','steps','result','preconditions','expectedResult','executedAt']
const isPoc = row => row.schema==='poc-v1' || row.schema==='poc-v2'
// A one-run explicit mapping is separate from the imported human-readable result.
export function planCases(catalog, dataset, _modelConfig, selection={}) {
  const {caseId, caseThreshold}=selection, rows=catalog?.cases??[]
  if(caseThreshold!==undefined && !caseId) throw new Error('指定独立阈值时必须提供精度用例编号。')
  let candidates=rows.filter(c=>c.kind==='accuracy' && c.dataset===dataset && c.scope==='full')
  if(caseId!==undefined){
    const row=rows.find(c=>c.id===caseId)
    if(!row || row.kind!=='accuracy')throw new Error('编号不存在或不是可关联的精度用例。')
    if(isPoc(row) && !row.dataset){
      const {canBindAccuracy,ids}=accuracyEligibility(row,catalog.source)
      if(!canBindAccuracy || (ids.length && ids[0]!=='gsm8k'))throw Error('该用例与 GSM8K 全量要求不符，请先核对能力关联。')
      if(dataset!=='gsm8k' || !Number.isFinite(caseThreshold) || caseThreshold<0 || caseThreshold>100)throw new Error('未配置执行映射：需要确认该编号仅验证 GSM8K 标准全量精度，并明确 0–100 的独立阈值。')
      candidates=[{...row,dataset,scope:'full',threshold:caseThreshold,mapping:'explicit-full-gsm8k'}]
    }else{
      if(caseThreshold!==undefined && caseThreshold!==row.threshold)throw new Error('不能覆盖已配置的阈值。')
      candidates=candidates.filter(c=>c.id===caseId);if(!candidates.length)throw new Error('该用例与所选数据集或全量范围不符。')
    }
  }
  return candidates.map(c=>Object.fromEntries([...fields,...original,'mapping'].filter(k=>Object.hasOwn(c,k)).map(k=>[k,c[k]])))
}
export function bindCases(catalog, dataset, modelConfig, selection) {
  const cases = planCases(catalog, dataset, modelConfig,selection).map(c => ({...c,status:'planned',reason:'等待本次运行证据。'}))
  return {catalogVersion:catalog.version, source:catalog.source, name:catalog.name, modelConfig, planned:cases.length, covered:0, cases}
}
// Only datasets with a pinned split and a per-sample verifier can contribute coverage.
export function verifiedScore(dataset, metrics, ev) {
  const split = verifiedSplits.get(dataset)
  if (!split || ev?.expected !== split.count || ev.valid !== split.count || !Number.isInteger(ev.correct)
    || ev.correct < 0 || ev.correct > split.count || ev[split.key] !== split.digest) return null
  const accuracy = (metrics ?? []).filter(m => m.metric === 'accuracy')
  if (accuracy.length !== 1) return null
  const [m] = accuracy
  if (![dataset,split.config].includes(m.dataset?.toLowerCase()) || m.source !== ev.source
    || typeof m.source !== 'string' || !m.source.startsWith('outputs/') || /(?:^|\/)\.\.(?:\/|$)|\\/.test(m.source)
    || (m.unit !== undefined && m.unit !== '%') || !Number.isFinite(m.value) || m.value < 0 || m.value > 100) return null
  if(dataset==='aime2026' && (ev.datasetConfig!==split.config || ev.configRevision!=='48cd5261f602f0e7975af6b4e3a2f96a17e8fa9d')) return null
  const pct = 100 * ev.correct / split.count
  return Math.abs(m.value - pct) <= 1e-6 ? pct : null
}
export function finishCases(run) {
  const binding = run.caseCoverage
  if (!binding) return run
  if (run.testType === 'performance') return finishPerformanceCases(run)
  const score = run.status === 'completed' ? verifiedScore(run.dataset, run.metrics, run.evidence) : null
  const cases = binding.cases.map(c => {
    if (score === null || c.dataset !== run.dataset || c.scope !== 'full' || c.kind !== 'accuracy') return {...c,status:'unverified',reason:run.error || '缺少目标数据集完整 split 的有效精度证据。'}
    const {expected,valid,correct} = run.evidence
    const samples = {expected,valid,correct}
    const verified = `${verifiedSplitLabel(run.dataset)} 全量样本 ${valid}/${expected} 已核验。`
    if (c.threshold === null) return {...c,score,samples,status:'measured',reason:`${verified} 仅记录准确率，未设通过阈值。`}
    if (!Number.isFinite(c.threshold) || c.threshold < 0 || c.threshold > 100) return {...c,score,status:'unverified',reason:'通过阈值无效。'}
    const pass = score >= c.threshold
    return {...c,score,samples,status:pass ? 'passed' : 'failed',reason:`${verified} 准确率${pass ? '达到' : '低于'} ${c.threshold}% 阈值。`}
  })
  return {...run,caseCoverage:{...binding,cases,covered:cases.filter(c => coveredStatus(c.status)).length}}
}
export function coverageSummary(catalog,runs,modelConfig) {
  const current = new Map(catalog.cases.map(c => [c.id,c]))
  const seen = new Map(), byKind = Object.fromEntries(kinds.map(k => [k,{total:0,covered:0}]))
  for (const c of current.values()) if (kinds.includes(c.kind)) byKind[c.kind].total++
  for (const run of runs) {
    const bound = run.caseCoverage
    if (run.status !== 'completed' || !bound || run.modelConfig !== modelConfig || bound.modelConfig !== modelConfig || bound.catalogVersion !== catalog.version || bound.source !== catalog.source) continue
    const performance=run.testType==='performance'
    if (performance ? (bound.testType!=='performance' || run.catalogVersion!==catalog.version) : (run.testType!=='accuracy' || bound.testType==='performance')) continue
    for (const row of finishCases(run).caseCoverage.cases) {
      const c = current.get(row.id)
      if (!c || !coveredStatus(row.status)) continue
      const explicit=row.mapping==='explicit-full-gsm8k' && isPoc(c) && !c.dataset && row.dataset==='gsm8k' && row.scope==='full'
      const compare=explicit ? ['id','kind','title',...original] : [...fields,...original.filter(k=>Object.hasOwn(row,k))]
      if(performance ? (c.kind==='performance' && [...fields,...original].every(k=>c[k]===row[k]) && isDeepStrictEqual(c.performanceRule,row.performanceRule)) : compare.every(k=>c[k]===row[k])) {
        const at = run.finishedAt ?? run.createdAt ?? ''
        if (!seen.has(c.id) || at > seen.get(c.id).at) seen.set(c.id,{id:c.id,runId:run.runId,status:row.status,...(performance?{metrics:row.metrics}:{score:row.score,samples:row.samples}),at})
      }
    }
  }
  const coveredIds = [...current.keys()].filter(id => seen.has(id))
  const modules=new Map()
  for(const row of current.values()) {
    const module=moduleOf(row), group=modules.get(module)??{module,total:0,covered:0}; group.total++
    if(seen.has(row.id)){group.covered++; (byKind[row.kind]??byKind.other).covered++}
    modules.set(module,group)
  }
  return {catalogVersion:catalog.version,modelConfig,total:current.size,covered:seen.size,byKind,byModule:[...modules.values()],coveredIds,caseResults:coveredIds.map(id=>seen.get(id))}
}
