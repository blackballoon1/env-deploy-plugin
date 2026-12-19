const integer=(minimum,maximum)=>({type:'integer',minimum,maximum})
export const stabilitySchema=Object.freeze({durationSeconds:integer(10,86400),intervalSeconds:integer(1,600),windowSeconds:integer(10,3600),maxConsecutiveErrors:integer(1,20)})
const allowed=new Set(['engine','testType','modelConfig','location','target','catalogVersion','planId','confirmed','action','runId',...Object.keys(stabilitySchema)])
export const maxRequests=p=>Math.ceil(p.durationSeconds/p.intervalSeconds)
export function stabilityLoad(input){
  if(input.testType!=='stability'||Object.keys(input).some(key=>!allowed.has(key)))throw Error('长稳测试不接受自定义提示词、地址、数据集或其他模式参数。')
  const load={}
  for(const [key,{minimum,maximum}] of Object.entries(stabilitySchema)){
    const value=input[key]
    if(!Number.isSafeInteger(value)||value<minimum||value>maximum)throw Error(`${key} 应为 ${minimum}–${maximum} 的整数。`)
    load[key]=value
  }
  const {durationSeconds:d,intervalSeconds:i,windowSeconds:w}=load
  if(i>w||w>d||maxRequests(load)>3600||Math.ceil(d/w)>144)throw Error('长稳间隔不能超过窗口，窗口不能超过时长。最多 3600 次请求、144 个窗口。')
  return load
}
const count=n=>Number.isSafeInteger(n)&&n>=0
const round=n=>Math.round(n*100)/100
export function stabilityProgress(p,next,prev){
  if(!next||![next.completed,next.failed,next.elapsedMs].every(count)||next.completed<1||next.completed>maxRequests(p)||next.failed>next.completed||next.elapsedMs>p.durationSeconds*1000+60000||next.elapsedMs<(next.completed-1)*p.intervalSeconds*1000)return
  if(prev&&(prev.completed>=next.completed||prev.elapsedMs>next.elapsedMs||prev.failed>next.failed||next.failed-prev.failed>next.completed-prev.completed))return
  return {completed:next.completed,failed:next.failed,elapsedMs:next.elapsedMs}
}
// Recompute every count and stopping condition. Neither prompt nor output text
// belongs in the Host journal. Empty windows are not zero-latency samples.
export function stabilityResult(run,result){
  const p=run.stability,ev=result?.stabilityEvidence
  if(!ev||result.failure||ev.runId!==run.runId||ev.modelConfig!==run.modelConfig||Object.entries(p).some(([k,v])=>ev[k]!==v))return null
  const {elapsedMs,stopReason,samples}=ev,duration=p.durationSeconds*1000,width=p.windowSeconds*1000,interval=p.intervalSeconds*1000
  if(!count(elapsedMs)||elapsedMs>duration+17000||!Array.isArray(samples)||samples.length>maxRequests(p))return null
  const errors={http:0,invalid:0,timeout:0,network:0}
  const bins=Array.from({length:Math.ceil(Math.min(elapsedMs+1,duration)/width)},()=>({failed:0,latencies:[]}))
  let prev=-interval,end=0,failed=0,streak=0
  for(const sample of samples){
    if(!sample||streak>=p.maxConsecutiveErrors)return null
    const {atMs,latencyMs,ok,code}=sample
    if(!count(atMs)||!count(latencyMs)||atMs>=duration||atMs<end||atMs<prev+interval||atMs+latencyMs>elapsedMs)return null
    // Do not certify silent gaps or timeouts far outside the 15s worker limit.
    if(atMs>Math.max(end,prev+interval)+2000||latencyMs>17000)return null
    if(typeof ok!=='boolean'||typeof code!=='string'||(ok?code!=='ok':!Object.hasOwn(errors,code)))return null
    const bin=bins[Math.floor(atMs/width)]
    if(!bin)return null
    if(ok){bin.latencies.push(latencyMs);streak=0}
    else{errors[code]++;bin.failed++;streak++;failed++}
    prev=atMs;end=atMs+latencyMs
  }
  const stopped=streak>=p.maxConsecutiveErrors
  const manual=run.stopRequestedAt!=null&&stopReason==='manual'
  if(!manual&&!samples.length)return null
  if(!manual&&stopReason!==(stopped?'consecutive_errors':'duration')||(!stopped&&stopReason==='duration'&&elapsedMs<duration))return null
  if(stopReason==='manual'&&!manual)return null
  if(manual){if(elapsedMs<end||elapsedMs>end+17000)return null}
  else if(stopped?elapsedMs>end+2000:Math.max(end,prev+interval)+17000<duration||elapsedMs>Math.max(duration,end)+2000)return null
  if(run.progress&&(run.progress.completed>samples.length||run.progress.failed>failed||run.progress.elapsedMs>elapsedMs))return null
  const windows=bins.map(({latencies,failed},index)=>{
    latencies.sort((a,b)=>a-b)
    const n=latencies.length
    return {index,completed:n+failed,failed,p95Ms:n?latencies[Math.ceil(n*.95)-1]:null,meanMs:n?round(latencies.reduce((a,b)=>a+b,0)/n):null}
  })
  const full=Math.floor(Math.min(elapsedMs,duration)/width),first=windows[0]?.meanMs,last=windows[full-1]?.meanMs
  const trendPct=full>=2&&first>0&&last!=null?round((last-first)/first*100):null
  return {...p,elapsedMs,stopReason,completed:samples.length,failed,errorRate:samples.length?round(100*failed/samples.length):0,trendPct,windows,errors}
}
