import {ExecutionDetails} from './ExecutionDetails'
import {Check, Database, Layers3, TrendingUp, MessageSquare} from 'lucide-react'
import {defaultPrefixLoad, type PrefixDraft} from './dialogue-templates'
import './performance-modes.css'

const modes = [
  {fixed:false, ramp:false, title:'真实数据集', tag:'自然长度', description:'用真实题目或图文，测用户等待时间与服务吞吐。', icon:Database},
  {fixed:true, ramp:false, title:'定长上下文与前缀缓存', tag:'定长三组对照', description:'固定并发上限，对照无共享、单前缀和多前缀的延迟与吞吐。', icon:Layers3},
  {fixed:true, ramp:true, title:'并发摸高', tag:'多档 SLA', description:'逐档增加并发，找出三组均满足延迟要求的最高已测档位。', icon:TrendingUp},
] as const

export function selectPrefixMode(draft:PrefixDraft=defaultPrefixLoad,ramp=false):PrefixDraft {
  const {ramp:wasRamp,slaTtftMs,slaTpotMs,...base}=draft
  return ramp ? {...base,ramp:true,...(wasRamp?{slaTtftMs,slaTpotMs}:{})} : base
}

export function PerformanceModePicker({suite=false,fixed,ramp=false,allowFixed=true,allowRamp=false,onChange,prompt=false,onPrompt }:{suite?:boolean;fixed:boolean;ramp?:boolean;allowFixed?:boolean;allowRamp?:boolean;onChange:(next:boolean,ramp:boolean)=>void;prompt?:boolean;onPrompt?:()=>void}) {
  const available=modes.filter(mode=>(allowFixed||!mode.fixed)&&(allowRamp||!mode.ramp))
  return <><div className="perf-mode-picker" role="group" aria-label="性能负载模式">
    {suite&&onPrompt&&<button type="button" className="perf-mode-card" aria-pressed={prompt} onClick={onPrompt}>
      <span className="perf-mode-top"><MessageSquare size={17}/>EvalScope · 推荐{prompt&&<Check size={14}/>}</span>
      <strong>文本性能测试</strong></button>}
    {available.map(({fixed:value,ramp:climb,title,tag,icon:Icon})=>{
      const selected=!prompt&&value===fixed&&(!fixed||climb===(allowRamp&&ramp))
      return <button type="button" key={tag} className={'perf-mode-card '+(climb?'ramp':value?'prefix':'dataset')} aria-label={title} aria-pressed={selected} onClick={()=>onChange(value,climb)}>
      <span className="perf-mode-top"><span className="perf-mode-icon"><Icon size={17} aria-hidden="true"/></span><span>{value?suite?'内置 · '+tag:tag:'AISBench'}</span><span className="perf-mode-state" aria-hidden="true">{selected?<><Check size={12}/> 已选</>:null}</span></span>
      <strong>{title}</strong>
    </button>})}
    {!suite&&onPrompt&&<button type="button" className="perf-mode-card" aria-pressed={prompt} onClick={onPrompt}>
      <span className="perf-mode-top"><span className="perf-mode-icon"><MessageSquare size={17} aria-hidden="true"/></span> EvalScope {prompt&&<span className="perf-mode-state"><Check size={12}/> 已选</span>}</span>
      <strong>重复提示词或 AIME 2024</strong>
    </button>}
  </div>
  <ExecutionDetails title="如何选择性能模式">
    {onPrompt&&<p><strong>EvalScope</strong> · {suite?"固定并发、SLA 摸高与多档曲线。":"对固定消息或真实题面做流式压测，观察首字延迟和吞吐。"}</p>}
    {available.map(m=><p key={m.title}><strong>{m.title}</strong> · {m.description}</p>)}
  </ExecutionDetails></>
}
