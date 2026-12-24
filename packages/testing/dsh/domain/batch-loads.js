import {fixedBudget,fixedPrefixSchema} from './fixed-prefix.js'
import {verifiedSplitCount} from './verified-score.js'
import {bindPerformanceCases} from './performance-cases.js'

const accuracy=['gsm8k','aime2024','aime2026']
const natural=['gsm8k','aime2024','textvqa']
const variant=properties=>({type:'object',additionalProperties:false,properties,required:Object.keys(properties)})
const performance={testType:{type:'string',enum:['performance']},concurrency:{type:'integer',minimum:1,maximum:64},numPrompts:{type:'integer',minimum:1,maximum:1319}}
const {performanceMode,inputTokens,outputTokens,multiPrefixes,ramp,slaTtftMs,slaTpotMs}=fixedPrefixSchema
const variants=[
  variant({testType:{type:'string',enum:['accuracy']},dataset:{type:'string',enum:accuracy}}),
  variant({...performance,dataset:{type:'string',enum:natural}}),
  variant({...performance,performanceMode,inputTokens,outputTokens,multiPrefixes}),
  variant({...performance,performanceMode,inputTokens,outputTokens,multiPrefixes,ramp,slaTtftMs,slaTpotMs}),
]
export const loadsSchema={type:'array',minItems:1,maxItems:16,items:{oneOf:variants}}

// Reconstruct each request from the variant allowlist, never spread a user-supplied
// scope, command, tool override, confirmation or preview grant into a child run.
export function mixedPlan(loads,scope,catalog,validate,accuracyCases){
  if(!Array.isArray(loads)||loads.length<1||loads.length>16)throw Error('混合批次需要 1–16 个负载。')
  const budget={accuracySamples:0,formalRequests:0,warmupRequests:0,targetTokens:0}
  const seen=new Set()
  const items=Array.from(loads,raw=>{
    if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('无效的批次负载。')
    const shape=variants.find(({properties,required})=>required.length===Object.keys(raw).length&&required.every(k=>Object.hasOwn(raw,k)&&(!properties[k].enum||properties[k].enum.includes(raw[k]))))
    if(!shape)throw Error('负载字段不匹配；批次仅支持可核验精度、自然长度性能、定长对照与内置 SLA 摸高。')
    const load=Object.fromEntries(shape.required.map(key=>[key,raw[key]]))
    const request={...scope,...load}
    const {performance:p}=validate(request)
    const key=JSON.stringify(load)
    if(seen.has(key))throw Error('请合并重复的批次负载。')
    seen.add(key)
    if(!p){
      budget.accuracySamples+=verifiedSplitCount(load.dataset)
      return {dataset:load.dataset,load,cases:accuracyCases(load.dataset)}
    }
    if(p.mode==='fixed_prefix'){
      const b=fixedBudget(p)
      budget.formalRequests+=b.formalRequests;budget.warmupRequests+=b.warmupRequests
      budget.targetTokens+=b.formalTargetTokens+b.warmupTargetTokens
    }else budget.formalRequests+=p.numPrompts
    const cases=bindPerformanceCases(catalog,request)?.cases??[]
    return {dataset:load.dataset??'fixed_prefix',load,cases}
  })
  if(budget.targetTokens>32000000||budget.formalRequests+budget.warmupRequests>4096)throw Error('整批性能含预热最多 4096 次请求，定长含预热最多 32,000,000 个目标 token。')
  return {items,budget}
}
