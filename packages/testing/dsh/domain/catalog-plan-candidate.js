import {analyzeDefinition} from './case-suggestions.js'
import {performanceOptions} from './performance-evaluation.js'

// Read only labelled values from the definition. A range, a conflict or an
// invalid value is a question for the operator, not a default or a clamp.
function amount(text,label,max,min=1,tokens=false){
  const suffix=tokens?'(?:\\s*(k))?(?:\\s*tokens?)?':''
  const pattern=new RegExp(`(?:${label})\\s*(?:[:=]\\s*)?(\\d+)${suffix}(?![\\w.%~–—/-]|,\\d|\\s*(?:至|到|或|[-~]))`,'g')
  const values=new Set(Array.from(text.matchAll(pattern),m=>Number(m[1])*(m[2]?1024:1)))
  if(tokens){
    const before=new RegExp(`(?:^|[，,、;\\s])(\\d+)\\s*k\\s*(?:${label})(?!\\s*[:=\\d])`,'g')
    for(const match of text.matchAll(before))values.add(Number(match[1])*1024)
  }
  const [value]=values
  if(values.size===1&&Number.isSafeInteger(value)&&value>=min&&value<=max)return value
}

function meanLimit(text,metric){
  const label=`(?:平均\\s*${metric}|${metric}\\s*(?:均值|平均值|mean))`
  const unit=metric==='ttft'?'ms(?![/\\w])':'ms\\s*/\\s*token(?!\\w)'
  const matches=[...text.matchAll(new RegExp(`${label}\\s*(?:<=|≤|不超过)\\s*(\\d+(?:\\.\\d+)?)\\s*${unit}`,'g'))]
  const value=Number(matches[0]?.[1])
  if(matches.length===1&&Number.isFinite(value)&&value>0)return value
}

export function planCandidate(row,datasets,source){
  const {ids,ambiguous,complex,performance,text,typo}=analyzeDefinition(row)
  const image=/text[\s_-]*vqa/.test(text)
  const manual=reason=>({reason,missing:['人工验收或外部证据'],candidate:{engine:'manual'}})
  if(/\bacsbench\b/.test(text))return manual('ACSBench 仅支持外部报告登记')
  const builtin=source==='builtin'&&row.id==='PERF-001'
  if(complex&&!builtin)return manual('含长稳、可靠性或附加步骤，单次评测不足以验收')
  if(ambiguous||typo||image&&ids.length)return manual('需澄清数据集、变体或年份，必要时拆分用例')
  const dataset=image?'textvqa':ids[0]
  const prompt=/evalscope|提示词|\bprompt\b/.test(text)
  const ramp=/摸高|升压|爬升|最大达标并发|\bramp\b/.test(text)
  const fixed=builtin||ramp||/定长|固定输入|固定长度|前缀|缓存|长上下文|prefix|cache|输入(?:长度)?\s*[:=]?\s*\d+\s*k|\d+\s*k\s*输入/.test(text)
  if(fixed&&dataset||prompt&&(dataset||fixed))return manual('负载类型混合，请核对数据来源和工具')
  if(!performance&&!fixed&&!prompt){
    if(!dataset||!datasets.includes(dataset))return manual('需确认唯一且已启用的精度数据集')
    const matches=[...text.matchAll(/(?:准确率|精度|accuracy)\s*(?:>=|≥|不低于|至少)\s*(\d+(?:\.\d+)?)\s*%/g)]
    const threshold=matches.length===1&&Number(matches[0][1])<=100?Number(matches[0][1]):undefined
    return {candidate:{engine:'aisbench',mode:'accuracy',dataset,threshold},reason:'候选全量精度，尚未启用',
      missing:['确认全量范围',threshold===undefined?'阈值或仅测量':'确认准确率阈值','启用关联规则']}
  }
  if(!fixed&&!prompt&&!performanceOptions.datasets.includes(dataset))return manual('需明确自然长度数据集、定长场景或独立提示词负载')
  const engine=fixed?'fixed':prompt?'evalscope':'aisbench'
  const mode=ramp?'ramp':fixed?'fixed_prefix':prompt?'prompt':'natural'
  const candidate={engine,mode,...(dataset&&{dataset})}
  const missing=[]
  function read(key,label,pattern,max,min,tokens){
    const value=amount(text,pattern,max,min,tokens)
    if(value===undefined)missing.push(label)
    else candidate[key]=value
  }
  read('concurrency','并发上限','并发(?:数|上限)?|concurrency',fixed?32:64)
  if(fixed){
    read('inputTokens','输入长度','输入(?:长度)?|input(?: tokens)?',262144,16,true)
    read('outputTokens','输出长度','输出(?:长度)?|output(?: tokens)?',4096,ramp?2:1,true)
    read('multiPrefixes','多前缀数','多前缀数|multi[_ ]?prefixes',32,2)
    read('numPrompts','每组请求数','每组(?:请求数)?',256,Math.max(candidate.concurrency??1,2*(candidate.multiPrefixes??2)))
    if(ramp){
      const ttft=meanLimit(text,'ttft'),tpot=meanLimit(text,'tpot')
      if(ttft)candidate.slaTtftMs=ttft
      else missing.push('TTFT 均值门槛（ms）')
      if(tpot)candidate.slaTpotMs=tpot
      else missing.push('TPOT 均值门槛（ms/token）')
    }
    missing.push('确认前缀场景')
  }else read('numPrompts','请求数','请求数|num[_ ]?prompts',prompt?256:performanceOptions.maxSamples[dataset],candidate.concurrency)
  missing.push(prompt?'独立测量后人工验收':'确认指标、门槛与关联规则')
  return {candidate,missing,reason:prompt?'仅推荐独立提示词测量，不自动关联':'性能负载候选，尚未启用'}
}
