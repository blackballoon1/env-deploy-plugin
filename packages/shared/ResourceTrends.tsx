import {useState} from 'react'
import './resource-trends.css'

type Device={id:number;hbm:number|null;utilization:number;health:string}
export type Point={at:number;devices?:Device[];alerts:string[];cpu?:number;ram?:number;health?:number;
  qps?:number;ttft?:number;tpot?:number;errorRate?:number}
type Line={name:string;values:[number,number|null][]}
const colors=['#1677cd','#008675','#c48112','#8e61ce','#d65d62','#409eb5','#92754c','#525ac4']
const date=(at:number)=>new Date(at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})
const fmt=(n:number)=>Number(n.toFixed(2))

function Plot({title,unit,lines,range,events}:{title:string;unit:string;lines:Line[];range:number[];events:number[]}){
  const [cursor,setCursor]=useState<number>()
  const values=lines.flatMap(l=>l.values.flatMap(([,v])=>v==null?[]:[v]))
  const max=unit==='%'?100:values.reduce((a,b)=>Math.max(a,b),.01)
  const [start,end]=range
  const x=(at:number)=>12+376*(at-start)/Math.max(1,end-start)
  const y=(n:number)=>111-96*n/max
  const at=cursor==null?end:start+cursor*(end-start)
  return <figure><figcaption><b>{title}</b><span>{values.length?'峰值 '+fmt(values.reduce((a,b)=>Math.max(a,b)))+' '+unit:'等待采样'}</span></figcaption>
    <svg viewBox="0 0 400 125" role="img" aria-label={title} onMouseLeave={()=>setCursor(undefined)}
      onMouseMove={e=>{const box=e.currentTarget.getBoundingClientRect();setCursor(Math.min(1,Math.max(0,((e.clientX-box.left)/box.width*400-12)/376)))}}>
      {[15,63,111].map(v=><path key={v} d={'M12 '+v+'H388'} stroke="currentColor" opacity=".12"/>)}
      {events.map((t,i)=><path key={i} d={'M'+x(t)+' 10V115'} stroke="#cf4646" opacity=".25"/>)}
      {lines.map(({values,name},index)=>{
        let move=true
        const path=values.map(([time,v])=>{if(v==null){move=true;return ''}
          const step=(move?'M':'L')+x(time)+' '+y(v);move=false;return step}).join(' ')
        const last=values.filter(([,v])=>v!=null).at(-1)
        return <g key={name} stroke={colors[index%colors.length]}><path fill="none" strokeWidth="1.8" d={path}/>
          {last&&<circle cx={x(last[0])} cy={y(last[1]!)} r="2" fill={colors[index%colors.length]}/>}</g>
      })}
      {cursor!=null&&<path stroke="currentColor" strokeDasharray="3 3" d={'M'+x(at)+' 8V115'}/>}
    </svg>
    <small><span>{date(start)}</span><span>{date(at)}</span></small>
    <div className="rt-legend">{lines.map(({name,values},i)=>{
      const value=values.reduce((a,b)=>Math.abs(a[0]-at)<Math.abs(b[0]-at)?a:b)[1]
      return <span key={name}><i style={{background:colors[i%colors.length]}}/>{name} {value==null?'—':fmt(value)+' '+unit}</span>
    })}</div>
  </figure>
}

export function ResourceTrends({history,hours,setHours}:{history:Record<string,Point[]>;hours?:number;setHours?:(n:number)=>void}){
  const [node,select]=useState(''),[card,pick]=useState('')
  const names=Object.keys(history).filter(n=>n!=='服务'&&history[n].length)
  const nodes=names.filter(n=>!node||n===node||n.startsWith(node+' · '))
  const ids=(name:string)=>Array.from(new Set(history[name].flatMap(row=>row.devices?.map(d=>d.id)??[])))
  const series=(key:'cpu'|'ram'):Line[]=>nodes.map(name=>({name,values:history[name].map(p=>[p.at,p[key]??null])}))
  const chips=(key:'utilization'|'hbm'):Line[]=>nodes.flatMap(n=>ids(n).filter(id=>!card||String(id)===card).map(id=>({
    name:n+' #'+id,values:history[n].map(p=>[p.at,p.devices?.find(d=>d.id===id)?.[key]??null] as [number,number|null])})))
  const service=history['服务']??[]
  const load=(key:'qps'|'ttft'|'tpot'|'health'|'errorRate',name:string):Line=>({name,values:service.map(p=>[p.at,p[key]??null])})
  const points=[...nodes.flatMap(n=>history[n]),...service]
  if(!Object.values(history).some(rows=>rows.length))return null
  const range=[points.reduce((a,b)=>Math.min(a,b.at),Infinity),points.reduce((a,b)=>Math.max(a,b.at),0)]
  const events=points.filter(p=>p.alerts?.length).map(p=>p.at)
  function chart(title:string,lines:Line[],unit='%'){
    return lines.length>0&&<Plot {...{title,lines,unit,range,events}}/>
  }
  return <section className="resource-trends"><header><b>资源趋势</b>
    <select aria-label="节点" value={node} onChange={e=>{select(e.target.value);pick('')}}>
      <option value="">全部节点</option>{['P','D'].filter(r=>names.some(n=>n.startsWith(r+' · '))).map(r=><option key={r} value={r}>{r} 节点</option>)}
      {names.map(n=><option key={n}>{n}</option>)}</select>
    <select aria-label="设备" value={card} onChange={e=>pick(e.target.value)}><option value="">全部设备</option>
      {Array.from(new Set(nodes.flatMap(ids))).map(id=><option key={id} value={id}>设备 {id}</option>)}</select>
    {setHours&&<select aria-label="时间范围" value={hours} onChange={e=>setHours(Number(e.target.value))}>
      {[0,1,6,24].map(h=><option key={h} value={h}>{h?'末尾 '+h+' 小时':'全程'}</option>)}</select>}
    <small>红线标记异常采样 · 移动鼠标查看数值</small></header>
    <div className="rt-grid">
      {service.length>0&&chart('服务可用性',[load('health','健康探测'),load('errorRate','请求失败率')])}
      {service.length>0&&chart('请求吞吐',[load('qps','完成速率')],'req/s')}
      {chart('CPU 使用率',series('cpu'))}{chart('内存使用率',series('ram'))}
      {chart('HBM 显存使用率',chips('hbm'))}{chart('AICore 利用率',chips('utilization'))}
      {service.length>0&&chart('首 Token 延迟',[load('ttft','TTFT P50')],'ms')}
      {service.length>0&&chart('每 Token 延迟',[load('tpot','TPOT P50')],'ms')}
    </div></section>
}
