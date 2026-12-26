import {ExecutionDetails} from './ExecutionDetails'
import {coreHeaders,fmt} from './suite-tables'
import {PerformanceMapping,readPerformancePlan,type PerformancePlan} from './PerformanceMapping'
import {defaultPrefixLoad, type PrefixDraft, type PrefixLoad} from './dialogue-templates'
import {useEffect, useRef, useState} from 'react'
import {workbenchFetch} from './workbench-fetch'

type Load = PrefixLoad & {cardCount?:number;cardCountSource?:string}
export type RampResult = {levels:{concurrency:number;groups:Group[];passed:boolean}[]; stopReason:string; highestPassingConcurrency:number|null; highestPassingByScenario?:Record<Group['scenario'],number|null>}
const stopReasons:Record<string,string> = {limit_reached:'已测至计划并发上限',sla_exceeded:'首个违约档已测完，停止爬升',incomplete_evidence:'实测证据不完整，停止爬升'}
type Group = {scenario:'none'|'single'|'multi'; prefixCount:number; prefixTokens:number; successful:number; failed:number; minInputTokens?:number;maxInputTokens?:number;minOutputTokens?:number;maxOutputTokens?:number; promptTokens:number; completionTokens:number; inputMatchRatio:number|null; outputMatchRatio:number|null; cacheHitRate:number|null; cacheSource?:string|null; ttftMeanMs:number|null; ttftP95Ms:number|null; tpotMeanMs:number|null; tpotP95Ms:number|null; outputTokensPerSecond:number|null; logicalTokensPerSecond:number|null; requestsPerSecond:number|null; outputTokensPerSecondPerCard:number|null}
export type PrefixEvidence = {groups:Group[];source?:string;cardCount?:number|null;cardCountSource?:string|null}
const labels = {none:'无共享长前缀',single:'单前缀',multi:'多前缀'}
function num(n:number|null|undefined,percent=false){return n==null || !Number.isFinite(n)?'未采集':(percent?n*100:n).toLocaleString('zh-CN',{maximumFractionDigits:3})+(percent?'%':'')}
function GroupTable({result,concurrency}:{result:PrefixEvidence;concurrency:number}){
  return <><div className="suite-table"><table><thead><tr><th>并发 / 场景</th>{coreHeaders.map(h=><th key={h}>{h}</th>)}</tr></thead>
    <tbody>{result.groups.map(g=><tr key={g.scenario}><td>{concurrency} / {labels[g.scenario]}</td>
      {[g.successful,g.successful?g.promptTokens/g.successful:null,g.successful?g.completionTokens/g.successful:null,g.outputTokensPerSecond,g.logicalTokensPerSecond,g.ttftMeanMs,g.tpotMeanMs].map((n,i)=><td key={i}>{fmt(n)}</td>)}</tr>)}</tbody>
  </table></div><details><summary>详细指标</summary><DetailedGroups result={result}/></details></>
}
function DetailedGroups({result}:{result:PrefixEvidence}){
  return <div style={{overflowX:'auto'}}><table><caption>正式测量（不含预热；配置共享比例不是实测命中率）</caption><thead><tr><th>指标</th>{result.groups.map(g=><th key={g.scenario}>{labels[g.scenario]}（{g.prefixCount}）</th>)}</tr></thead><tbody>{([
    ['共享前缀 token',(g:Group)=>num(g.prefixTokens)],['成功 / 失败',(g:Group)=>`${g.successful} / ${g.failed}`],['实际输入范围（token/条）',(g:Group)=>`${num(g.minInputTokens)} – ${num(g.maxInputTokens)}`],['实际输出范围（token/条）',(g:Group)=>`${num(g.minOutputTokens)} – ${num(g.maxOutputTokens)}`],['实际输入 / 输出 token 总数',(g:Group)=>`${num(g.promptTokens)} / ${num(g.completionTokens)}`],['输入长度匹配 / 输出达到目标',(g:Group)=>`${num(g.inputMatchRatio,true)} / ${num(g.outputMatchRatio,true)}`],['实测缓存命中率',(g:Group)=>`${num(g.cacheHitRate,true)}${g.cacheSource ? ' · '+g.cacheSource : ''}`],['TTFT 均值 / P95（ms）',(g:Group)=>`${num(g.ttftMeanMs)} / ${num(g.ttftP95Ms)}`],['TPOT 均值 / P95（ms/token）',(g:Group)=>`${num(g.tpotMeanMs)} / ${num(g.tpotP95Ms)}`],['输出吞吐（token/s）',(g:Group)=>num(g.outputTokensPerSecond)],['逻辑总吞吐（token/s）',(g:Group)=>num(g.logicalTokensPerSecond)],['QPS（req/s）',(g:Group)=>num(g.requestsPerSecond)],['单卡输出吞吐（token/s/卡）',(g:Group)=>num(g.outputTokensPerSecondPerCard)]
  ] as const).map(([name,render])=><tr key={name}><th scope="row">{name}</th>{result.groups.map(g=><td key={g.scenario}>{render(g)}</td>)}</tr>)}</tbody></table></div>
}
function comparison(value:number|null,baseline:number|null){
  if(value==null||baseline==null||baseline<=0||!Number.isFinite(value)||!Number.isFinite(baseline))return '不可比较'
  const change=(value-baseline)/baseline
  return `${change>0?'+':''}${num(change,true)}`
}
function Comparison({groups,count}:{groups:Group[];count:number}){
  const baseline=groups.find(g=>g.scenario==='none')
  if(!baseline||groups.length!==3||groups.some(g=>g.failed!==0||g.successful!==count||g.inputMatchRatio!==1||g.outputMatchRatio!==1)){
    return <p>三组请求或长度匹配证据不足，仅展示实测值，不计算相对变化。</p>
  }
  return <div className="prefix-insight"><strong>相对无共享长前缀的变化</strong>
    {groups.filter(g=>g.scenario!=='none').map(g=><div key={g.scenario}>{labels[g.scenario]} · 平均首 token 延迟 {comparison(g.ttftMeanMs,baseline.ttftMeanMs)} · 输出吞吐 {comparison(g.outputTokensPerSecond,baseline.outputTokensPerSecond)}</div>)}
  </div>
}
function RampInsight({result,load}:{result:RampResult;load:Load}){
  const last=result.levels[result.levels.length-1]
  if(result.stopReason==='limit_reached')return <div className="prefix-insight">三组均已通过计划上限 {load.concurrency} 并发，更高并发尚未验证。</div>
  if(result.stopReason!=='sla_exceeded'||!last)return <div className="prefix-insight">证据不足，不能据此判定 SLA 边界。</div>
  return <div className="prefix-insight"><strong>并发 {last.concurrency} · 超出 SLA 的组别与指标</strong>
    {last.groups.map(g=>{
      const reasons=[]
      if(g.ttftMeanMs!=null&&load.slaTtftMs!=null&&g.ttftMeanMs>load.slaTtftMs)reasons.push(`平均 TTFT ${g.ttftMeanMs} ms`)
      if(g.tpotMeanMs!=null&&load.slaTpotMs!=null&&g.tpotMeanMs>load.slaTpotMs)reasons.push(`平均 TPOT ${g.tpotMeanMs} ms/token`)
      return reasons.length?<div key={g.scenario}>{labels[g.scenario]} · {reasons.join('，')}</div>:null
    })}
  </div>
}
function SlaCriteria({load}:{load:PrefixLoad}){
  return <>每档同测三组，每组均须平均 TTFT ≤ {load.slaTtftMs} ms、平均 TPOT ≤ {load.slaTpotMs} ms/token，且零失败。首个违约档测完即停止；请求失败、长度不符或证据不足时停止，不据此判定 SLA 边界。</>
}
export function PrefixReport({load,result,rampResult}:{load:Load;result?:PrefixEvidence;rampResult?:RampResult}){
  const cards=result?.cardCount??load.cardCount
  return <div className="eval-form prefix-report"><strong>{load.ramp?'SLA 并发爬升':'定长上下文与前缀缓存对照'}</strong><p>输入 {load.inputTokens} token · 目标输出 {load.outputTokens} token · 并发上限 {load.concurrency} · {load.ramp?'每档每组':'每组'} {load.numPrompts} 条正式请求</p>
    {load.ramp ? <><p><SlaCriteria load={load}/></p>{rampResult ? <>
      <p>最高已测档位：{rampResult.levels.length?Math.max(...rampResult.levels.map(l=>l.concurrency)):'暂无'} · 三组均通过的最高已测档位：{rampResult.highestPassingConcurrency??'无'}。停止原因：{stopReasons[rampResult.stopReason]??rampResult.stopReason}。</p>
      <RampInsight result={rampResult} load={load}/>
      {rampResult.highestPassingByScenario && <p>各组满足 SLA 的最高已测档位：{(['none','single','multi'] as const).map(s=>`${labels[s]} ${rampResult.highestPassingByScenario![s]??'无'}`).join(' · ')}。</p>}
      {rampResult.levels.map(l=><details key={l.concurrency}><summary>并发 {l.concurrency} · {l.passed?'通过':rampResult.stopReason==='incomplete_evidence'?'未确认通过':'违约'}</summary><GroupTable result={l} concurrency={l.concurrency}/></details>)}
    </>:<p>暂无经核验的爬升结果。</p>}</> : result?.groups?.length ? <><Comparison groups={result.groups} count={load.numPrompts}/><GroupTable result={result} concurrency={load.concurrency}/></> : <p>暂无经核验的分组结果。</p>}
    {(result||rampResult) && <p>{cards ? `折算物理卡数：${cards}（${result?.cardCountSource??load.cardCountSource}）`:'未提供核实的物理卡数，不折算单卡吞吐。'} 缺缓存证据、无足够输出 token 或无法折算时，对应指标显示「未采集」。{result?.source && `来源：${result.source}`}</p>}</div>
}
const fields = [['inputTokens','每条输入（token）',16,262144],['outputTokens','目标输出（token）',1,4096],['multiPrefixes','多前缀组的前缀数',2,32],['concurrency','每组并发上限',1,32],['numPrompts','每组正式请求数',1,256]] as const
interface Preview {performancePlan?:PerformancePlan;key:string;planId:string;catalogVersion:string;note?:string;levels?:number[];formalRequests:number;warmupRequests:number}
function validBudget(data:Preview,load:PrefixLoad){
  const levels=load.ramp?data.levels:[load.concurrency]
  return Array.isArray(levels) && levels.length>0 && (!load.ramp||levels[0]===1) && levels.every((v,i)=>Number.isSafeInteger(v)&&v>0&&(!i||v>levels[i-1])) && levels[levels.length-1]===load.concurrency
    && data.formalRequests===levels.length*3*load.numPrompts && data.warmupRequests===levels.length*(1+load.multiPrefixes)
}
export function FixedPrefixForm({catalogVersion,requestedCards,sessionId,config,location,target,ready,onSubmitted,refresh,initialLoad,onLoadChange,allowRamp}:{catalogVersion?:string;requestedCards?:number;allowRamp:boolean;initialLoad?:PrefixDraft;onLoadChange?:(load:PrefixDraft)=>void;sessionId:string;config:string;location:'local'|'ssh';target:string;ready:boolean;onSubmitted?:(id:string)=>void;refresh:()=>void}){
  const [load,setLoad]=useState<PrefixLoad>(()=>{const {inputTokens,outputTokens,multiPrefixes,concurrency,numPrompts,ramp,slaTtftMs,slaTpotMs}=initialLoad??defaultPrefixLoad;return {inputTokens,outputTokens,multiPrefixes,concurrency,numPrompts,...(allowRamp&&ramp?{ramp,slaTtftMs,slaTpotMs}:{})}})
  const [cards,setCards]=useState(String(initialLoad?.confirmedCards??requestedCards??'')),[checked,setChecked]=useState(!!initialLoad?.confirmedCards),[busy,setBusy]=useState(false),[error,setError]=useState('')
  useEffect(()=>{onLoadChange?.({...load,...(checked && cards ? {confirmedCards:Number(cards)} : {})})},[load,checked,cards,onLoadChange])
  const [preview,setPreview]=useState<Preview>(), lock=useRef(false)
  const payload={sessionId,testType:'performance',performanceMode:'fixed_prefix',location,...(location==='ssh'?{target}:{}),modelConfig:config,...load,...(checked && cards?{cardCount:Number(cards),cardCountSource:'user_confirmed'}:{})}, key=JSON.stringify(payload)
  const reviewed=preview?.key===key && (!catalogVersion||preview.catalogVersion===catalogVersion) && (!cards || checked)?preview:undefined
  async function submit(start:boolean){
    if(lock.current||!ready||(start&&!reviewed))return
    lock.current=true;setBusy(true);setError('');setPreview(undefined)
    try {const res=await workbenchFetch('./evaluations',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...payload,action:start?'start':'plan',...(start?{planId:reviewed!.planId,catalogVersion:reviewed!.catalogVersion,confirmed:true}:{})})});const data=await res.json();if(!res.ok)throw Error(data.error??`HTTP ${res.status}`)
      if(start){if(!data.run?.runId)throw Error('未收到运行编号。请查看运行记录，不要直接重试。');onSubmitted?.(data.run.runId)}
      else {if(data.executes!==false||!data.planId||!data.catalogVersion||!validBudget(data,load))throw Error('未收到可核对的零流量计划与全程请求预算。');setPreview({key,performancePlan:readPerformancePlan(data.performancePlan),planId:data.planId,catalogVersion:data.catalogVersion,note:data.note,levels:data.levels,formalRequests:data.formalRequests,warmupRequests:data.warmupRequests})}
    }catch(e){setError(e instanceof Error?e.message:'请求失败')}finally{lock.current=false;setBusy(false);if(start)refresh()}
  }
  function toggleRamp(enabled:boolean){
    const next={...load};delete next.ramp;delete next.slaTtftMs;delete next.slaTpotMs
    setLoad(enabled?{...next,ramp:true}:next)
  }
  const validSla=!load.ramp||allowRamp&&(load.slaTtftMs??0)>0&&(load.slaTpotMs??0)>0
  return <form className="eval-form prefix-load-form" onSubmit={e=>{e.preventDefault();if(validSla)void submit(false)}}><fieldset disabled={busy}><legend>定长上下文与前缀缓存测试</legend><ExecutionDetails title="三组对照与覆盖说明"><p>通过受信模型服务的流式 completions 接口发送合成 token。三组依次运行；不修改服务缓存配置。实际覆盖以已匹配规则和本次核验证据为准。</p></ExecutionDetails>
    <div className="prefix-presets" role="group" aria-label="输入与目标输出长度预设">
      <span>输入 / 目标输出</span>
      {[2,8,32,128].map(k=><button key={k} type="button" aria-pressed={load.inputTokens===k*1024&&load.outputTokens===1024} onClick={()=>{setPreview(undefined);setError('');setLoad({...load,inputTokens:k*1024,outputTokens:1024})}}>{k}K / 1K</button>)}
    </div>
    <p>可在下方自定义长度。请核实服务上下文可容纳输入与目标输出之和{load.inputTokens>0&&load.outputTokens>0?`（${num(load.inputTokens+load.outputTokens)} token）`:''}。</p>
    {allowRamp && <label><input type="checkbox" checked={!!load.ramp} onChange={e=>toggleRamp(e.target.checked)}/>SLA 并发爬升</label>}
    {load.ramp&&<p>请填写两项平均延迟上限。逐档对照三组，首个违约档测完即停止。</p>}
    <div className="preparation-fields">{fields.map(([id,label,min,max])=><label key={id}>{load.ramp && id==='concurrency'?'爬升并发上限':load.ramp && id==='numPrompts'?'每档每组正式请求数':label}<input type="number" required min={id==='outputTokens'&&load.ramp?2:id==='numPrompts'?Math.max(load.concurrency,2*load.multiPrefixes):min} max={max} step={1} value={load[id]||''} onChange={e=>setLoad({...load,[id]:Number(e.target.value)})}/></label>)}
    {load.ramp && ([['slaTtftMs','平均 TTFT 上限（ms）'],['slaTpotMs','平均 TPOT 上限（ms/token）']] as const).map(([id,label])=><label key={id}>{label}<input type="number" required min={0} step="any" value={load[id]??''} onChange={e=>setLoad({...load,[id]:e.target.value===''?undefined:Number(e.target.value)})}/></label>)}
    </div><ExecutionDetails title={cards?"物理卡数 · "+cards+(checked?" 张，已核实":" 张，待核实"):"物理卡数（选填）"} initiallyOpen={!!requestedCards}><div className="preparation-fields"><label>已核实的物理卡数（选填）<input type="number" min={1} max={512} step={1} value={cards} onChange={e=>{setCards(e.target.value);setChecked(false)}}/></label>{cards && <label><input required type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/>我已核实这是本次推理服务使用的物理卡数</label>}</div></ExecutionDetails></fieldset>
    <button className="secondary-button" disabled={!ready||busy||!validSla} type="submit">预览测试计划</button>
    {reviewed&&<div role="status"><strong>确认本次真实负载</strong><p>{config} · {location==='ssh'?target:'DSH Host 本地'}。每条输入 {load.inputTokens}、目标输出 {load.outputTokens} token。无共享、单前缀 90%、{load.multiPrefixes} 前缀 90% 三组。</p>
      {load.ramp && <p>计划并发档位：{reviewed.levels!.join(' → ')}。每档每组 {load.numPrompts} 条正式请求。<SlaCriteria load={load}/></p>}
      <p>{load.ramp?'全程预算上限（走完所有档位）':'本次预算'}：{reviewed.formalRequests} 条正式请求，另有 {reviewed.warmupRequests} 条前缀预热请求（每条目标输出 1 token，不计入指标）；并发上限 {load.concurrency}。目标长度与实测值分别记录。</p>{reviewed.note && <p>{reviewed.note}</p>}
      <PerformanceMapping plan={reviewed.performancePlan}/>
      <button type="button" className="secondary-button" onClick={()=>setPreview(undefined)}>取消</button>
      <button type="button" className="primary-button" disabled={!ready||busy||!validSla} onClick={()=>void submit(true)}>确认执行</button></div>}{error&&<p className="eval-error" role="alert">{error}</p>}</form>
}
