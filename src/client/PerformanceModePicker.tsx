import {Check, Database, Layers3} from 'lucide-react'
import './performance-modes.css'

const modes = [
  {fixed:false, title:'真实数据集', tag:'自然长度', description:'用真实题目或图文，测用户等待时间与服务吞吐。', icon:Database},
  {fixed:true, title:'定长上下文与前缀缓存', tag:'合成负载', description:'指定输入和输出长度，对照无共享、单前缀和多前缀。', icon:Layers3},
] as const

export function PerformanceModePicker({fixed,onChange}:{fixed:boolean;onChange:(next:boolean)=>void}) {
  return <div className="perf-mode-picker" role="group" aria-label="性能负载模式">
    {modes.map(({fixed:value,title,tag,description,icon:Icon})=><button type="button" key={tag} className={'perf-mode-card '+(value?'prefix':'dataset')} aria-label={title} aria-pressed={value===fixed} onClick={()=>onChange(value)}>
      <span className="perf-mode-top"><span className="perf-mode-icon"><Icon size={17} aria-hidden="true"/></span><span>{tag}</span><span className="perf-mode-state" aria-hidden="true">{value===fixed?<><Check size={12}/> 已选</>:null}</span></span>
      <strong>{title}</strong><span className="perf-mode-desc">{description}</span>
    </button>)}
  </div>
}
