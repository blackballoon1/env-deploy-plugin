import type {BatchRequest,QueueScope} from './accuracy-queue'

import {maxRequests as requestCap,stabilitySchema} from '../../dsh/domain/stability.js'

function field(name:keyof typeof stabilitySchema,label:string){
  return [label,stabilitySchema[name].minimum,stabilitySchema[name].maximum] as const
}
export const limits={
  durationSeconds:field('durationSeconds','运行时长（秒）'),
  intervalSeconds:field('intervalSeconds','请求间隔（秒）'),
  windowSeconds:field('windowSeconds','统计窗口（秒）'),
  maxConsecutiveErrors:field('maxConsecutiveErrors','连续失败停止次数'),
} as const
export type StabilityLoad=Record<keyof typeof limits,number>
export const keys=Object.keys(limits) as (keyof StabilityLoad)[]
export type StabilityResult=StabilityLoad&{
  elapsedMs:number;stopReason:'duration'|'consecutive_errors'|'manual';completed:number;failed:number;errorRate:number;trendPct:number|null
  windows:{index:number;completed:number;failed:number;p95Ms:number|null;meanMs:number|null}[]
  errors:Record<string,number>
}

export function estimateStability(load:StabilityLoad){
  for(const key of keys){
    const [label,min,max]=limits[key]
    if(!Number.isSafeInteger(load[key])||load[key]<min||load[key]>max)throw Error(`${label}须为 ${min}–${max} 的整数。`)
  }
  const {durationSeconds,intervalSeconds,windowSeconds}=load
  if(intervalSeconds>windowSeconds||windowSeconds>durationSeconds)throw Error('请求间隔不能超过统计窗口，统计窗口不能超过运行时长。')
  const maxRequests=requestCap(load),windows=Math.ceil(durationSeconds/windowSeconds)
  if(maxRequests>3600)throw Error(`最多 3600 次请求，请将间隔调至至少 ${Math.ceil(durationSeconds/3600)} 秒或缩短时长。`)
  if(windows>144)throw Error(`最多 144 个窗口，请将窗口调至至少 ${Math.ceil(durationSeconds/144)} 秒或缩短时长。`)
  return {maxRequests,windows}
}

async function post(request:BatchRequest,body:object,signal:AbortSignal){
  signal.throwIfAborted()
  const data=await request('./evaluations',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),signal})
  signal.throwIfAborted()
  return data
}

export async function reviewStability(request:BatchRequest,source:QueueScope,load:StabilityLoad,signal:AbortSignal){
  const {sessionId,modelConfig,catalogVersion,location,target}=source
  if(!sessionId||!modelConfig||!catalogVersion||!(location==='local'||(location==='ssh'&&target)))throw Error('请先选择评测端、模型和清单。')
  const {durationSeconds,intervalSeconds,windowSeconds,maxConsecutiveErrors}=load
  const stability={durationSeconds,intervalSeconds,windowSeconds,maxConsecutiveErrors}
  const {maxRequests,windows}=estimateStability(stability)
  const input={sessionId,modelConfig,catalogVersion,location,...(location==='ssh'&&{target}),testType:'stability',...stability}
  const result=await post(request,{...input,action:'plan'},signal)
  if(result?.executes!==false||typeof result.planId!=='string'||!result.planId.trim()||result.testType!==input.testType||result.modelConfig!==modelConfig||result.catalogVersion!==catalogVersion||result.location!==location||result.target!==input.target||(result.sessionId!==undefined&&result.sessionId!==sessionId))throw Error('预览与当前会话、模型、评测端或清单不符。')
  const {port,planId}=result
  if(port!==undefined&&(location!=='ssh'||!Number.isSafeInteger(port)||port<1||port>65535))throw Error('预览的评测机端口无效。')
  if(result.maxRequests!==maxRequests||keys.some(key=>result.stability?.[key]!==stability[key])||Object.keys(result.stability).length!==keys.length)throw Error('长稳负载或预算与预览不一致，请重新核对。')
  let consumed=false
  return {port,maxRequests,windows,stability,async start(nextSignal:AbortSignal):Promise<string>{
    if(consumed)throw Error('请重新预览。')
    consumed=true
    const {run}=await post(request,{...input,action:'start',planId,confirmed:true},nextSignal)
    if(typeof run?.runId!=='string'||!run.runId.trim()||Object.entries({testType:'stability',sessionId,modelConfig,catalogVersion,location,target:input.target,port}).some(([k,v])=>run[k]!==undefined&&run[k]!==v)||run.stability!==undefined&&keys.some(k=>run.stability?.[k]!==input[k]))throw Error('未收到匹配的长稳运行记录。')
    return run.runId
  }}
}
