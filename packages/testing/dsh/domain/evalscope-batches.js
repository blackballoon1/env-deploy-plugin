import {isDeepStrictEqual} from 'node:util'
import {schedule,suiteLimits,suiteSchema,verifyPoint} from './evalscope-suite.js'

const count=suiteSchema.properties.count
const vector=items=>({type:'array',minItems:1,maxItems:suiteLimits.maxLevels,items})
export const suitesSchema={type:'array',minItems:1,maxItems:8,items:{...suiteSchema,properties:{
  ...suiteSchema.properties,strategy:{type:'string',enum:['fixed','curve']},
  countMultiplier:count,counts:vector(count),reuseRunIds:vector({type:'string',minLength:36,maxLength:36}),
}}}

function budgetFor(items){
  const budget={numPrompts:0,preheat:0,total:0,tokens:0}
  for(const item of items)if(!item.reused)for(const key of Object.keys(budget))budget[key]+=item.budget[key]
  return budget
}

// Split before validation: validating the original curve with a synthetic
// default count would apply the wrong request and token limits.
export function evalscopePlan(suites,validate){
  if(!Array.isArray(suites)||!suites.length||suites.length>suitesSchema.maxItems)throw Error('请选择 1–8 个 EvalScope 场景。')
  const seen=new Set(),urls=new Set(),reuse=new Set(),checks=[]
  const batches=Array.from(suites,raw=>{
    if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('EvalScope 场景无效。')
    const {countMultiplier,counts,reuseRunIds=[],...base}=raw
    const {levels,strategy}=base
    if(!Array.isArray(levels)||!levels.length||levels.length>suiteLimits.maxLevels||
      !(strategy==='fixed'?levels.length===1:strategy==='curve'&&levels.length>1)||
      levels.some((c,i)=>i&&c<=levels[i-1]))throw Error('EvalScope 批次只支持固定单档或严格递增的并发曲线。')
    if(['count','countMultiplier','counts'].filter(k=>Object.hasOwn(raw,k)).length>1||
      ('counts' in raw&&(!Array.isArray(counts)||counts.length!==levels.length))||
      ('countMultiplier' in raw&&(!Number.isSafeInteger(countMultiplier)||countMultiplier<1)))throw Error('count、countMultiplier、counts 只能选一项，倍数须为正整数，counts 须逐档对应。')
    if(!Array.isArray(reuseRunIds)||reuseRunIds.length>levels.length||('reuseRunIds' in raw&&!reuseRunIds.length))throw Error('reuseRunIds 须按顺序对应前几档。')
    const items=Array.from(levels,(c,i)=>{
      const suite={...base,strategy:'fixed',levels:[c]}
      if(counts)suite.count=counts[i]
      if(countMultiplier)suite.count=c*countMultiplier
      const load={engine:'evalscope',testType:'performance',dataset:'evalscope_suite',suite}
      const request=validate(load),p=request.performance
      urls.add(p.suite.serviceUrl)
      const key=JSON.stringify(comparable(p))
      if(seen.has(key))throw Error('EvalScope 批次不可重复提交相同负载。')
      seen.add(key)
      const {numPrompts,preheat,total,tokens}=p
      const item={dataset:load.dataset,load,cases:[],budget:{numPrompts,preheat,total,tokens}}
      if(i<reuseRunIds.length){
        const runId=reuseRunIds[i]
        if(typeof runId!=='string'||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(runId)||reuse.has(runId))throw Error('复用运行编号无效或重复。')
        reuse.add(runId)
        checks.push({request,runId})
        Object.assign(item,{reused:true,runId})
      }
      return item
    })
    const budget=budgetFor(items)
    if(budget.tokens>536870912&&!base.largeBudget)throw Error('场景预算超过 536870912 token，请传 largeBudget:true 并确认总预算。')
    return {mode:'evalscope',items,budget}
  })
  if(urls.size!==1)throw Error('同一批次必须使用同一服务地址，不可混用直连和映射。')
  const items=batches.flatMap(b=>b.items),budget=budgetFor(items)
  if(budget.total>suiteLimits.maxRequests)throw Error(`批次请求总数超过 ${suiteLimits.maxRequests}。`)
  if(budget.tokens>536870912&&!suites.some(s=>s.largeBudget))throw Error('批次预算超过 536870912 token，请传 largeBudget:true 并确认总预算。')
  return {items,budget,batches,checks,serviceUrl:[...urls][0]}
}

// A budget acknowledgment is not a measurement parameter.
function comparable(performance){
  const copy=structuredClone(performance)
  delete copy.suite.largeBudget
  return copy
}

export async function verifyReuse(id,checks,getRun){
  for(const {runId,request} of checks){
    const run=await getRun(id,runId)
    if(!run||run.batchId||run.runId!==runId||run.sessionId!==id||run.status!=='completed'||run.testType!=='performance'||
      ['projectKey','catalogVersion','engine','dataset','location','target','port','modelConfig'].some(k=>run[k]!==request[k])||
      !run.performance?.suite||!isDeepStrictEqual(comparable(run.performance),comparable(request.performance)))throw Error('复用运行未完成或与本次项目、模型、评测机、清单或负载不匹配。')
    const rows=run.suiteResult?.rows,iter=schedule(request.performance)
    let next=iter.next()
    if(!Array.isArray(rows))throw Error('复用运行缺少实测证据。')
    for(const row of rows){
      if(next.done||row.identity!==rows[0].identity||Object.keys(next.value).some(k=>row[k]!==next.value[k]))throw Error('复用运行实测档位不匹配。')
      next=iter.next(verifyPoint(request.performance.suite,next.value,row))
    }
    if(!next.done)throw Error('复用运行实测证据不完整。')
  }
}
