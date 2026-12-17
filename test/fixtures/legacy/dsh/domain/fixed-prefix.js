// Independent bounded synthetic load; never bind natural-dataset coverage rules.
export const fixedPrefixSchema = Object.freeze({
  performanceMode:{type:'string',enum:['fixed_prefix']},
  inputTokens:{type:'integer',minimum:16,maximum:262144},
  outputTokens:{type:'integer',minimum:1,maximum:4096},
  multiPrefixes:{type:'integer',minimum:2,maximum:32},
  cardCount:{type:'integer',minimum:1,maximum:512},
  cardCountSource:{type:'string',enum:['user_confirmed']},
  ramp:{type:'boolean',enum:[true]},
  slaTtftMs:{type:'number',exclusiveMinimum:0},
  slaTpotMs:{type:'number',exclusiveMinimum:0},
  planId:{type:'string',maxLength:36},
})
const integer = (name,n,min,max) => {
  if (!Number.isSafeInteger(n) || n<min || n>max) throw new Error(`${name} 须为 ${min}–${max} 的整数。`)
  return n
}
export function fixedBudget(p) {
  const levels=[]
  if (p.ramp) for(let c=1;c<p.concurrency;c*=2) levels.push(c)
  levels.push(p.concurrency)
  const formalRequests=levels.length*3*p.numPrompts, warmupRequests=levels.length*(1+p.multiPrefixes)
  return {levels,formalRequests,warmupRequests,formalTargetTokens:formalRequests*(p.inputTokens+p.outputTokens),warmupTargetTokens:warmupRequests*(p.inputTokens+1)}
}
export function fixedPrefixLoad(input) {
  if(input.testType!=='performance' || input.performanceMode!=='fixed_prefix') throw new Error('定长负载需要明确的性能模式 fixed_prefix。')
  for(const key of ['dataset','caseId','caseThreshold','performanceRule']) if(key in input) throw new Error('定长模式为独立测量，不接受数据集、规则或用例编号。')
  const performance = {mode:'fixed_prefix'}
  for(const key of ['inputTokens','outputTokens','multiPrefixes']) {
    const {minimum,maximum}=fixedPrefixSchema[key]
    performance[key]=integer(key,input[key],minimum,maximum)
  }
  performance.concurrency=integer('concurrency',input.concurrency,1,32)
  performance.numPrompts=integer('每组请求数',input.numPrompts,Math.max(performance.concurrency,2*performance.multiPrefixes),256)
  if (3*performance.numPrompts*(performance.inputTokens+performance.outputTokens)>32000000) throw new Error('三组总目标 token 数不能超过 32,000,000。')
  if (['ramp','slaTtftMs','slaTpotMs'].some(k=>k in input)) {
    if(input.ramp!==true || ![input.slaTtftMs,input.slaTpotMs].every(x=>Number.isFinite(x)&&x>0) || performance.outputTokens<2) throw new Error('SLA 摸高需要 ramp:true、两个有限正数均值阈值，且输出至少 2 token。')
    Object.assign(performance,{ramp:true,slaTtftMs:input.slaTtftMs,slaTpotMs:input.slaTpotMs})
    const b=fixedBudget(performance)
    if (b.formalRequests+b.warmupRequests>800 || b.formalTargetTokens+b.warmupTargetTokens>32000000) throw new Error('所有潜在档含预热总量不能超过 800 请求或 32,000,000 token。')
  }
  if ('cardCount' in input || 'cardCountSource' in input) {
    if (input.cardCountSource!=='user_confirmed') throw new Error('单卡吞吐需要明确确认卡数来源。')
    performance.cardCount=integer('cardCount',input.cardCount,1,512)
    performance.cardCountSource='user_confirmed'
  }
  return performance
}

const natural = n => Number.isSafeInteger(n) && n>=0
const nonNegative = n => Number.isFinite(n) && n>=0
const close = (a,b) => nonNegative(a) && nonNegative(b) && Math.abs(a-b)<=1e-9*Math.max(1,Math.abs(b))
const cacheUsage = 'usage.prompt_tokens_details.cached_tokens'

// Recompute all SLA decisions from sanitized, ordered group summaries. No worker
// claim about a limit or a pass is authoritative; an unknown level stays unknown.
export function rampResult(run,result) {
  const p=run.performance, ev=result?.rampEvidence, expected=fixedBudget(p).levels
  if(!p.ramp || !ev || (ev.cardCount??null)!==(p.cardCount??null) || (ev.cardCountSource??null)!==(p.cardCountSource??null) || ev.runId!==run.runId || ev.modelConfig!==run.modelConfig || !Object.entries(p).every(([k,v])=>ev[k]===v) || !Array.isArray(ev.levels) || ev.levels.length>expected.length) return null
  const levels=[], levelMetadata=[], highestPassingByScenario={none:null,single:null,multi:null}
  let highestPassingConcurrency=null, stopReason='incomplete_evidence', digest
  for(const [i,raw] of ev.levels.entries()) {
    const concurrency=expected[i]
    const checked=fixedPrefixResult({...run,performance:{...p,concurrency}},{performanceEvidence:raw})
    if(!checked || (digest && digest!==checked.configSha256) || !natural(checked.maxModelLen) || checked.maxModelLen<p.inputTokens+p.outputTokens) return null
    digest=checked.configSha256
    const {groups,...metadata}=checked
    levelMetadata.push(metadata)
    const complete=g=>!g.failed && g.inputLengthMatches===p.numPrompts && g.outputLengthMatches===p.numPrompts && nonNegative(g.ttftMeanMs) && nonNegative(g.tpotMeanMs)
    const meets=g=>complete(g) && g.ttftMeanMs<=p.slaTtftMs && g.tpotMeanMs<=p.slaTpotMs
    const measured=groups.length===3 && groups.every(complete), passed=measured && groups.every(meets)
    for(const g of groups) if(meets(g)) highestPassingByScenario[g.scenario]=concurrency
    if(passed) highestPassingConcurrency=concurrency
    levels.push({concurrency,groups,passed,source:`level-${concurrency}/summary.json`,details:`level-${concurrency}/requests.jsonl`})
    if(!passed) {
      if(i!==ev.levels.length-1) return null // forbidden continuation after first failure
      if(measured && !result.failure) stopReason='sla_exceeded'
      break
    }
    if(i===expected.length-1 && !result.failure) stopReason='limit_reached'
  }
  return {levels,highestPassingConcurrency,highestPassingByScenario,stopReason,...(digest && {configSha256:digest}),
    evidence:{...p,runId:run.runId,modelConfig:run.modelConfig,levels:levelMetadata}}
}

// Do not persist arbitrary worker stdout fields, request text, untrusted paths,
// or global counters as request-attributed cache hits. A partial comparison is
// useful evidence but never a completed result.
export function fixedPrefixResult(run,result) {
  const p=run.performance, ev=result?.performanceEvidence
  if (!ev || typeof run.runId!=='string' || ev.runId!==run.runId || typeof run.modelConfig!=='string' || ev.modelConfig!==run.modelConfig || !Object.entries(p).every(([k,v])=>ev[k]===v) || (ev.cardCount??null)!==(p.cardCount??null) || (ev.cardCountSource??null)!==(p.cardCountSource??null) || ev.ramp!==p.ramp || ev.slaTtftMs!==p.slaTtftMs || ev.slaTpotMs!==p.slaTpotMs || ev.source!=='summary.json' || ev.details!=='requests.jsonl' || typeof ev.configSha256!=='string' || !/^[a-f0-9]{64}$/.test(ev.configSha256) || !Array.isArray(ev.groups) || ev.groups.length>3) return null
  const groups=[]
  for (const [index,g] of ev.groups.entries()) {
    const count=[0,1,p.multiPrefixes][index], n=p.numPrompts, scenario=['none','single','multi'][index]
    if(!g || g.scenario!==scenario || g.prefixCount!==count || g.prefixTokens!==(count?Math.floor(p.inputTokens*9/10):0) || g.warmupRequests!==count || g.numPrompts!==n) return null
    if(!natural(g.successful) || !natural(g.failed) || g.successful+g.failed!==n || !nonNegative(g.elapsedSeconds) || !g.elapsedSeconds) return null
    const clean={scenario,prefixCount:count,prefixTokens:g.prefixTokens,warmupRequests:count,numPrompts:n,successful:g.successful,failed:g.failed,elapsedSeconds:g.elapsedSeconds}
    for(const [label,target,tokens] of [['Input',p.inputTokens,'promptTokens'],['Output',p.outputTokens,'completionTokens']]) {
      const key=label.toLowerCase(), min=`min${label}Tokens`, max=`max${label}Tokens`, matches=`${key}LengthMatches`, ratio=`${key}MatchRatio`
      if(!natural(g[tokens]) || !natural(g[matches]) || g[matches]>g.successful || !close(g[ratio],g[matches]/n)) return null
      if(g.successful) {
        if(!natural(g[min]) || !natural(g[max]) || g[max]<g[min] || g[tokens]<g[min]*g.successful || g[tokens]>g[max]*g.successful || ((g[min]===target && g[max]===target)!==(g[matches]===g.successful))) return null
      } else if(g[min]!==null || g[max]!==null || g[tokens]!==0) return null
      for(const k of [min,max,matches,ratio,tokens]) clean[k]=g[k]
    }
    for (const key of ['ttftMeanMs','ttftP95Ms','tpotMeanMs','tpotP95Ms']) {
      const available=key.startsWith('ttft')?g.successful>0:g.maxOutputTokens>1
      if(available?!nonNegative(g[key]):g[key]!==null) return null
      clean[key]=g[key]
    }
    const seconds=g.elapsedSeconds, output=g.completionTokens/seconds
    for (const [key,v] of Object.entries({outputTokensPerSecond:output,logicalTokensPerSecond:(g.promptTokens+g.completionTokens)/seconds,requestsPerSecond:g.successful/seconds,outputTokensPerSecondPerCard:p.cardCount?output/p.cardCount:null})) {
      if(v===null?g[key]!==null:!close(g[key],v)) return null
      clean[key]=g[key]
    }
    if (g.cacheHitRate===null ? g.cacheSource!==null : (!nonNegative(g.cacheHitRate) || g.cacheHitRate>1 || g.failed || g.cacheSource!==cacheUsage)) return null
    groups.push({...clean,cacheSource:g.cacheSource,cacheHitRate:g.cacheHitRate})
  }
  return {...p,runId:run.runId,modelConfig:run.modelConfig,...(natural(ev.maxModelLen) && ev.maxModelLen>0 && {maxModelLen:ev.maxModelLen}),cardCount:p.cardCount??null,cardCountSource:p.cardCountSource??null,source:'summary.json',details:'requests.jsonl',configSha256:ev.configSha256,groups}
}
