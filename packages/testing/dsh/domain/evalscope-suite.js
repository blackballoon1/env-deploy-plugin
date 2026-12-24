const choice=(...values)=>({type:'string',enum:values})
const int=(minimum,maximum)=>({type:'integer',minimum,maximum})
const stat=choice('avg','p50','p90','p95','p99')
// Older journals may omit the batch mode. Never infer ownership from the dataset.
export function isSuiteBatch(batch){
  return batch.mode==='evalscope'||batch.items.some(item=>item.dataset==='evalscope_suite')
}

export const suiteLimits=Object.freeze({
  maxConcurrency:4096,maxCount:32768,maxWarmup:4096,maxRequests:262144,maxTokens:4096,maxLevels:12,
})
const levels={type:'array',minItems:1,maxItems:suiteLimits.maxLevels,items:int(1,suiteLimits.maxConcurrency)}
export const suiteSchema={type:'object',additionalProperties:false,required:['strategy','source','levels'],properties:{
  strategy:choice('fixed','sla','curve'),source:choice('gsm8k','custom','aime','repeat'),levels,
  scenario:choice('natural','none','single','multi','three'),prefixes:int(2,256),share:int(1,99),
  lengths:{...levels,minItems:0,maxItems:6,items:int(64,131072)},weights:{...levels,minItems:0,maxItems:6,items:int(1,100)},
  output:int(1,suiteLimits.maxTokens),exact:{type:'boolean'},thinking:{type:'boolean'},count:int(1,suiteLimits.maxCount),warmup:int(0,suiteLimits.maxWarmup),
  serviceUrl:{type:'string',maxLength:512,description:'OpenAI 兼容服务地址，支持 IP、域名、端口、/v1、完整聊天接口或 ModelArts 地址。'},
  refine:{type:'boolean'},largeBudget:{type:'boolean',description:'允许预览超过 536870912 token 的负载，仍须确认总预算。'},
  rounds:int(1,4),ttftStat:stat,tpotStat:stat,ttft:{type:'number',minimum:0.001,maximum:3600000},
  tpot:{type:'number',minimum:0.001,maximum:3600000},cards:int(1,4096),decodeCards:int(1,4096),
  timeout:int(10,3600),seed:int(0,2147483647),variationPct:int(1,100)
}}
function check(ok,msg='EvalScope 计划参数无效。'){if(!ok)throw Error(msg)}
function valid(value,rule){
  if(rule.enum)return rule.enum.includes(value)
  if(rule.type==='string')return typeof value==='string'&&value.length<=rule.maxLength
  if(rule.type==='boolean')return typeof value==='boolean'
  if(rule.type==='array')return Array.isArray(value)&&value.length>=rule.minItems&&value.length<=rule.maxItems&&value.every(x=>valid(x,rule.items))
  return (rule.type==='integer'?Number.isSafeInteger(value):Number.isFinite(value))&&value>=rule.minimum&&value<=rule.maximum
}
export function validServiceModel(id){
  return typeof id==='string'&&id.length<=120&&/^\/?[A-Za-z0-9_][A-Za-z0-9_.:+-]*(?:\/[A-Za-z0-9_][A-Za-z0-9_.:+-]*)*$/.test(id)
}
export function serviceEndpoint(value){
  check(typeof value==='string'&&value.length<=512,'请填写服务地址。')
  if(value.includes('/v2/infer/'))return modelArtsUrl(value)
  const match=/^(https?):\/\/([a-zA-Z0-9.-]+)(?::([1-9]\d{0,4}))?(?:\/v1(?:\/chat\/completions)?)?\/?$/.exec(value)
  check(match,'请填写 HTTP(S) 服务地址，例如 http://192.168.1.10:8000，不含密钥或参数。')
  const host=match[2].toLowerCase(),port=match[3]
  check(!port||Number(port)<=65535,'服务端口须为 1–65535。')
  if(/^[0-9.]+$/.test(host)){
    const parts=host.split('.').map(Number),[a,b,c]=parts
    check(parts.length===4&&parts.join('.')===host&&parts.every(x=>x<=255)&&a>0&&a<224&&a!==127&&
      !(a===169&&b===254)&&!(a===100&&b>=64&&b<=127)&&!(a===198&&(b===18||b===19||b===51&&c===100))&&
      !(a===192&&(b===0&&[0,2].includes(c)||b===88&&c===99))&&!(a===203&&b===0&&c===113),'请使用可访问的服务 IP。')
  }else{
    check(host.length<=253&&host.includes('.')&&!host.endsWith('.localhost')&&/\.[a-z][a-z0-9-]*$/.test(host)&&
      host.split('.').every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)),'请填写有效的服务域名。')
  }
  return match[1]+'://'+host+(port?':'+port:'')+'/v1/chat/completions'
}
function modelArtsUrl(value){
  const match=/^(https?):\/\/([0-9.]+)(\/v2\/infer\/[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12})(?:\/v1\/chat\/completions)?\/?$/.exec(value)
  check(match,'请提供 ModelArts 公网 IPv4 服务 URL，不能包含密钥、参数或额外路径。')
  const [,protocol,ip,path]=match
  const parts=ip.split('.').map(Number), [a,b,c]=parts
  check(parts.length===4&&parts.join('.')===ip&&parts.every(x=>x<=255)&&a>0&&a<224&&
    ![10,127].includes(a)&&!(a===100&&b>=64&&b<=127)&&!(a===169&&b===254)&&
    !(a===172&&b>=16&&b<=31)&&!(a===192&&(b===168||b===0&&[0,2].includes(c)||b===88&&c===99))&&
    !(a===198&&([18,19].includes(b)||b===51&&c===100))&&!(a===203&&b===0&&c===113),'仅支持公网 IPv4。')
  return protocol+'://'+ip+path+'/v1/chat/completions'
}
function warmupCount(s,c){
  return s.warmup??Math.max(c,['multi','three'].includes(s.scenario)?s.prefixes:0,s.lengths.length)
}
export function suiteLoad(raw,nativeWarmup=true){
  check(raw&&typeof raw==='object'&&!Array.isArray(raw))
  const fields=suiteSchema.properties
  for(const [k,v] of Object.entries(raw))check(Object.hasOwn(fields,k)&&valid(v,fields[k]),'EvalScope 字段无效：'+k)
  check(suiteSchema.required.every(k=>Object.hasOwn(raw,k)))
  const {levels,strategy,source,scenario='natural',lengths=[],weights=[],output=128,exact=false,thinking=false,
    prefixes=8,share=90,rounds=strategy==='sla'?3:1,ttftStat='p95',tpotStat='p95',timeout=300,seed=1234}=raw
  const concurrency=levels.at(-1),multi=['multi','three'].includes(scenario)
  check(levels.every((c,i)=>!i||c>levels[i-1])&&(strategy==='fixed'?levels.length===1:levels.length>1),'固定并发只填一档，摸高和曲线需至少两档严格递增的并发。')
  check(strategy==='sla'?raw.ttft||raw.tpot:rounds===1,'摸高须设置至少一个 SLA 门槛，只有摸高支持复测。')
  check(!raw.tpot||output>=2,'TPOT 需要至少两个输出 token。')
  check(!raw.decodeCards||raw.cards>=raw.decodeCards,'请核实总卡数和 D 卡数。')
  check(lengths.length===weights.length&&(!lengths.length||weights.reduce((a,b)=>a+b,0)===100)&&new Set(lengths).size===lengths.length,'长度须唯一，混长权重合计 100%。')
  check(scenario==='natural'?!lengths.length:lengths.length>0&&['gsm8k','custom'].includes(source),'定长或混长需要 GSM8K 或自定义真实文本。')
  check(!['single','multi','three'].includes(scenario)||lengths.every(n=>n*(100-share)>=1600),'请为每条独立后缀至少留出 16 token。')
  const groups=scenario==='three'?['none','single','multi']:[scenario]
  const warmup=raw.warmup??(nativeWarmup?concurrency:Math.max(concurrency,multi?prefixes:0,lengths.length))
  if(!nativeWarmup||raw.warmup!==undefined){
    if(!nativeWarmup)check(warmup>=lengths.length,'预热样本须覆盖全部长度桶。')
    check(warmup===0?scenario==='natural'&&strategy==='fixed':warmup>=(nativeWarmup?concurrency:Math.max(concurrency,multi?prefixes:0)),'预热须覆盖最高并发，仅自然长度固定并发可关闭预热。')
  }
  const counts=levels.map(c=>raw.count??Math.max(c*4,multi?prefixes:1,lengths.length))
  check(counts.every((n,i)=>n>=Math.max(levels[i],multi?prefixes:1,lengths.length)),'每档正式请求数须覆盖并发、前缀和长度桶。')
  check(!raw.refine||strategy==='sla'&&levels[0]===1,'细化摸高须从并发 1 开始。')
  // Reserve every bisection probe and one refined boundary retest.
  const gap=Math.max(1,...levels.slice(1).map((v,i)=>v-levels[i]))
  const extra=raw.refine&&gap>1?(Math.ceil(Math.log2(gap))+rounds-1)*groups.length:0
  const factor=rounds*groups.length,numPrompts=counts.reduce((a,b)=>a+b,0)*factor+extra*counts.at(-1)
  // Keep explicit counts (including historical plans) fixed. Reserve the largest warmup for refinement.
  const adaptive=(nativeWarmup||raw.serviceUrl!==undefined&&lengths.length>0)&&raw.warmup===undefined
  const warmups=levels.map(c=>adaptive?(nativeWarmup?c:warmupCount({scenario,prefixes,lengths},c)):warmup)
  const preheat=warmups.reduce((a,b)=>a+b,0)*factor+warmup*extra,total=numPrompts+preheat
  const tokens=total*(output+(lengths.length?Math.max(...lengths):0))
  check(total<=suiteLimits.maxRequests,`最坏请求数 ${total} 超过 ${suiteLimits.maxRequests}，请缩小规模。`)
  check(tokens<=536870912||raw.largeBudget===true,'最坏预算超过 536870912 token。大负载须另传 largeBudget:true 预览并确认总预算。')
  check(source!=='aime'||total<=30,'AIME 2024 只有 30 题，预热和所有复测也占用题目，请缩小负载。')
  const suite={strategy,source,levels,scenario,prefixes,share,lengths,weights,output,exact,thinking,rounds,ttftStat,tpotStat,timeout,seed,...(adaptive?{}:{warmup})}
  if(raw.serviceUrl!==undefined)suite.serviceUrl=serviceEndpoint(raw.serviceUrl)
  if(raw.refine)suite.refine=true
  if(raw.largeBudget)suite.largeBudget=true
  for(const k of ['count','ttft','tpot','cards','decodeCards','variationPct'])if(raw[k]!=null)suite[k]=raw[k]
  return {mode:'suite',...(nativeWarmup&&{nativeWarmup:true}),suite,groups,counts,concurrency,numPrompts,preheat,total,tokens}
}
export function suiteNote(p){
  const s=p.suite
  return (s.serviceUrl?s.serviceUrl+' · 仅本次直连，无鉴权。':'')+(s.refine?'首次超限后二分细化到相邻并发，细化档复测失败回退至原计划达标档。':'')+`EvalScope 1.16.0 · ${s.source} · ${p.groups.join('/')} · 并发 ${s.levels.join(' → ')}。输出${s.exact?'目标':'上限'} ${s.output}，思考请求${s.thinking?'开':'关'}。TTFT ${s.ttftStat} ${s.ttft?'≤ '+s.ttft+' ms':'不限'}，TPOT ${s.tpotStat} ${s.tpot?'≤ '+s.tpot+' ms/token':'不限'}。每场景每轮各档预热 ${s.levels.map(c=>p.nativeWarmup?s.warmup??c:warmupCount(s,c)).join('/')}，各档正式 ${p.counts.join('/')}，最多 ${s.rounds} 轮。最坏正式 ${p.numPrompts} + 预热 ${p.preheat} = ${p.total} 次，${s.lengths.length?'输入及输出':'仅输出（自然输入长度未知）'}预算 ${p.tokens} token。成功率须为 100%，${s.strategy==='sla'?`首次超限回退。${s.rounds>1?'复测偏差须小于 '+(s.variationPct??10)+'%，稳定性单独判定。':'单轮不判稳定性。'}`:'请求失败即停。'}仅测性能，不计用例覆盖。`
}
const numeric=x=>Number.isFinite(x)&&x>0
function verifyStats(x){
  check(x&&numeric(x.avg)&&numeric(x.p50)&&x.p50<=x.p90&&numeric(x.p90)&&x.p90<=x.p95&&numeric(x.p95)&&x.p95<=x.p99&&numeric(x.p99))
  return {avg:x.avg,p50:x.p50,p90:x.p90,p95:x.p95,p99:x.p99}
}
export function verifyPoint(s,point,data){
  check(data&&data.count===point.count&&data.concurrency===point.c&&data.success===point.count)
  check(['input','output','rps','throughput','totalRate'].every(k=>numeric(data[k]))&&data.output<=s.output&&(!s.exact||data.output===s.output))
  check(data.cache===null||Number.isFinite(data.cache)&&data.cache>=0&&data.cache<=100)
  check(typeof data.identity==='string'&&/^[0-9a-f]{64}$/.test(data.identity))
  const ttft=verifyStats(data.ttft),e2e=verifyStats(data.e2e),tpot=data.tpot===null?null:verifyStats(data.tpot)
  check(point.warm||!s.tpot||tpot,'TPOT 样本不足，无法核验 SLA。')
  const pass=point.warm?null:s.ttft||s.tpot?(!s.ttft||ttft[s.ttftStat]<=s.ttft)&&(!s.tpot||tpot[s.tpotStat]<=s.tpot):null
  const buckets=(data.buckets??[]).map(b=>{
    check(s.lengths.includes(b.tokens)&&Number.isSafeInteger(b.n)&&b.n>0)
    return {tokens:b.tokens,n:b.n,ttft:verifyStats(b.ttft),tpot:b.tpot===null?null:verifyStats(b.tpot)}
  })
  check(buckets.length===s.lengths.length&&new Set(buckets.map(b=>b.tokens)).size===buckets.length)
  if(buckets.length){
    check(buckets.reduce((n,b)=>n+b.n,0)===point.count)
    check(buckets.reduce((n,b)=>n+b.n*b.tokens,0)/point.count===data.input)
  }
  const {input,output,rps,throughput,totalRate,cache,identity}=data
  return {...point,buckets,concurrency:point.c,success:point.count,input,output,rps,throughput,totalRate,cache,identity,ttft,tpot,e2e,pass,
    perCard:s.cards?totalRate/s.cards:null,perDecode:s.cards?throughput/(s.decodeCards??s.cards):null}
}
// One deterministic schedule for live execution and replay in the report center.
export function* schedule(p){
  const s=p.suite
  let cursor=0,index=0
  function* level(i,round,c=s.levels[i]){
    const measured=i===null?s.count??Math.max(4*c,['multi','three'].includes(s.scenario)?s.prefixes:1,s.lengths.length):p.counts[i]
    let ok=true
    for(const group of p.groups){
      // Existing journals have separate preheat stages. Never repeat those on attach.
      if(p.nativeWarmup){
        const warmupNum=s.warmup??c
        const row=yield {index:index++,c,count:measured,group,round,warm:false,cursor,warmupNum}
        cursor+=warmupNum+measured
        if(row.pass===false)ok=false
        continue
      }
      const preheat=warmupCount(s,c)
      for(const warm of preheat?[true,false]:[false]){
        const count=warm?preheat:measured
        const row=yield {index:index++,c,count,group,round,warm,cursor}
        cursor+=count
        if(!warm&&row.pass===false)ok=false
      }
    }
    return ok
  }
  let best=-1,firstFail=null
  for(let i=0;i<s.levels.length;i++){
    if(yield* level(i,1))best=i
    else {firstFail??=s.levels[i];if(s.strategy==='sla')break}
  }
  if(s.strategy==='sla'){
    if(s.refine&&best>=0&&firstFail!==null){
      let low=s.levels[best],high=firstFail
      while(high-low>1){
        const mid=Math.floor((low+high)/2)
        if(yield* level(null,1,mid))low=mid
        else high=mid
      }
      if(low>s.levels[best]){
        let ok=true
        for(let round=2;round<=s.rounds;round++)if(!(yield* level(null,round,low))){ok=false;break}
        if(ok)return {highest:low,firstFail}
      }
    }
    while(best>=0){
      let ok=true
      for(let round=2;round<=s.rounds;round++)if(!(yield* level(best,round))){ok=false;break}
      if(ok)break
      best--
    }
  }
  return {highest:s.strategy==='sla'&&best>=0?s.levels[best]:null,firstFail}
}
// Compare each scenario with its own first formal round at the selected level.
export function boundaryVariation(load,rows,highest){
  const s=load.suite
  if(highest==null||s.rounds<2)return []
  return load.groups.map(group=>{
    const samples=rows.filter(r=>!r.warm&&r.group===group&&r.c===highest)
    check(samples.length===s.rounds&&samples.every((r,i)=>r.round===i+1&&r.pass))
    function deviation(read){
      const values=samples.map(read)
      if(!values.every(numeric))return null
      return Math.max(...values.map(v=>100*Math.abs(v-values[0])/values[0]))
    }
    const changes=[deviation(r=>r.ttft[s.ttftStat]),deviation(r=>r.tpot?.[s.tpotStat]),
      deviation(r=>r.e2e.p95),deviation(r=>r.rps),deviation(r=>r.throughput),deviation(r=>r.totalRate)]
    const limit=s.variationPct??10
    const verdict=changes.some(v=>v!=null&&v>=limit)?'波动超限':changes.includes(null)?'证据不足':'稳定'
    return {group,changes,verdict}
  })
}
export function suiteSummary(load,rows,{highest,firstFail}){
  const s=load.suite
  const warning=s.source==='repeat'?'重复提示词仅供诊断。':''
  if(s.strategy!=='sla')return warning+'已核验 '+rows.filter(r=>!r.warm).length+' 组正式测量，成功率 100%。'
  const label=s.rounds>1?'最高复核达标并发 ':'最高单轮达标并发 '
  const variation=boundaryVariation(load,rows,highest)
  const stability=variation.length?'复测波动（阈值 < '+(s.variationPct??10)+'%）'+variation.map(v=>v.group+' '+v.verdict).join('、')+'。':'未判定稳定性。'
  return warning+label+(highest??'无')+'，首次升压超限 '+(firstFail??'未出现')+'。'+stability+'未测档位不推断。'
}
// JSON object order can change when the plan is persisted. Array order defines the schedule.
export function sameSuitePlan(a,b){
  if(a===b)return true
  if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false
  const keys=Object.keys(a)
  return keys.length===Object.keys(b).length&&keys.every(k=>Object.hasOwn(b,k)&&sameSuitePlan(a[k],b[k]))
}

export function replaySuite(p,rows){
  const load=suiteLoad(p.suite,p.nativeWarmup===true)
  check(sameSuitePlan(load,p))
  const iter=schedule(load),clean=[]
  let next=iter.next()
  for(const row of rows){
    check(!next.done&&Object.entries(next.value).every(([k,v])=>row[k]===v)&&row.identity===rows[0].identity)
    const verified=verifyPoint(p.suite,next.value,row)
    clean.push(verified)
    next=iter.next(verified)
  }
  if(!next.done)throw Error("档位证据缺失。")
  return {...next.value,rows:clean}
}
