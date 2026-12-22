// Shared by the HTTP and dialogue adapters. Reject ambiguous load requests rather
// than clamping them or falling back to an accuracy run.
// TextVQA is performance-only and stays deliberately small: the first cut is one
// conservative batch, not the full data set. Keep this cap identical to the
// AISBench perf table in evaluation-worker.py.
import { fixedPrefixLoad, fixedPrefixSchema } from './fixed-prefix.js'
const maxSamples = Object.freeze({gsm8k:1319,aime2024:30,textvqa:32})
export const performanceOptions = Object.freeze({datasets:Object.freeze(Object.keys(maxSamples)),maxConcurrency:64,maxSamples,fixedPrefix:true,fixedPrefixRamp:true})
export function evaluationLoad(input) {
  if (Object.keys(fixedPrefixSchema).some(k=>k in input)) return fixedPrefixLoad(input)
  if (input.testType === undefined || input.testType === 'accuracy') {
    if ('concurrency' in input || 'numPrompts' in input) throw new Error('并发和请求数仅适用于性能测试，请明确选择测试类型。')
    return null
  }
  if (input.testType !== 'performance') throw new Error('不支持的测试类型。')
  if ('caseId' in input || 'caseThreshold' in input) throw new Error('独立性能测试不绑定精度用例或达标阈值。')
  const {dataset,concurrency,numPrompts} = input
  if (!Object.hasOwn(maxSamples,dataset)) throw new Error('性能模式目前仅支持 GSM8K、AIME 2024 和 TextVQA。')
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > performanceOptions.maxConcurrency) throw new Error('请明确指定 1–64 的整数并发上限。')
  if (!Number.isSafeInteger(numPrompts) || numPrompts < concurrency || numPrompts > maxSamples[dataset]) throw new Error(`正式请求数须为整数，不少于并发数且不超过 ${maxSamples[dataset]}。`)
  return {concurrency,numPrompts}
}

const units = new Map(Object.entries({output_throughput:'token/s',request_throughput:'req/s',ttft_p50:'ms',ttft_p95:'ms',e2e_p50:'ms',e2e_p95:'ms'}))
// Do not allow accuracy summaries, paths outside this run, duplicate metrics,
// mismatched units or an exit code alone to masquerade as performance evidence.
export function performanceResult(run,result) {
  const ev=result?.performanceEvidence, {concurrency,numPrompts}=run.performance
  if (!ev || ev.concurrency!==concurrency || ev.numPrompts!==numPrompts || !Number.isSafeInteger(ev.successful) || ev.successful<=0 || !Number.isSafeInteger(ev.failed) || ev.failed<0 || ev.successful+ev.failed!==numPrompts) return null
  if (!Array.isArray(result.metrics) || result.metrics.length!==units.size) return null
  const metrics=[], names=new Set()
  let artifactStem
  for (const m of result.metrics) {
    if (!m || m.dataset!==run.dataset || !units.has(m.metric) || m.unit!==units.get(m.metric) || names.has(m.metric) || !Number.isFinite(m.value) || m.value<0 || typeof m.source!=='string' || !/^outputs\/[\w-]+\/performances\/[\w.-]+\/[\w.-]+\.(?:json|csv)$/u.test(m.source) || m.source.split('/').includes('..')) return null
    const stem=m.source.replace(/\.(?:json|csv)$/u,'')
    if ((artifactStem && artifactStem!==stem) || !m.source.endsWith(m.unit==='ms'?'.csv':'.json')) return null
    artifactStem=stem
    names.add(m.metric); metrics.push({dataset:m.dataset,metric:m.metric,unit:m.unit,value:m.value,source:m.source})
  }
  if (typeof run.runId!=='string' || !artifactStem.endsWith(`/performances/dsh_perf_${run.runId.replaceAll('-','')}/${run.dataset}`)) return null
  const aime=run.dataset==='evalscope_aime2024'
  if(aime&&(run.engine!=='evalscope'||numPrompts>30||ev.matchedPrompts!==numPrompts||ev.splitSha256!=='9caf1c9710b8f7c32fe4718c6d5759ad56fdc77c56ccb055ee4bffe87978f507'))return null
  return {metrics,performanceEvidence:{concurrency,numPrompts,successful:ev.successful,failed:ev.failed,...(aime&&{matchedPrompts:ev.matchedPrompts,splitSha256:ev.splitSha256})}}
}
