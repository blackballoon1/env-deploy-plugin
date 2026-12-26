import {useState} from 'react'
import './resource-trends.css'

type Device={id:number;hbm:number|null;utilization:number;health:string}
export type Point={at:number;devices?:Device[];alerts:string[];cpu?:number;ram?:number;health?:number;
  qps?:number;ttft?:number;tpot?:number;errorRate?:number}
type Line={name:string;values:[number,number|null][]}
const colors=['#1677cd','#008675','#c48112','#8e61ce','#d65d62','#409eb5','#92754c','#525ac4']
const date=(at:number)=>new Date(at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})
const fmt=(n:number)=>Number(n.toFixed(2))
const left=62,right=390,top=38,bottom=166,width=400
const clock=new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})
const day=new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit'})

function tickStep(peak:number){
  if(!peak)return 1
  const base=10**Math.floor(Math.log10(peak/4))
  return ([1,2,2.5,5,10].find(n=>n*base*4>=peak)??10)*base
}

function Plot({title,unit,lines,range,events}:{title:string;unit:string;lines:Line[];range:number[];events:number[]}){
  const [cursor,setCursor]=useState<number>()
  const values=lines.flatMap(l=>l.values.flatMap(([,v])=>v==null?[]:[v]))
  const peak=values.reduce((a,b)=>Math.max(a,b),0)
  const step=unit==='%'?25:tickStep(peak)
  const [start,end]=range
  const span=end-start
  const x=(time:number)=>left+(right-left)*(span?(time-start)/span:.5)
  const y=(n:number)=>bottom-(bottom-top)*n/(step*4)
  const at=cursor==null?end:start+cursor*span
  const crossDay=new Date(start).toDateString()!==new Date(end).toDateString()
  const ticks=span===0?[start]:span<3000?[start,end]:[start,start+span/2,end]
  return <figure><figcaption><b>{title}</b><span>{values.length?'峰值 '+fmt(peak)+' '+unit:'等待采样'}</span></figcaption>
    <svg viewBox={`0 0 ${width} ${crossDay?211:195}`} role="img" aria-label={title+'，横轴时间，纵轴 '+unit} onMouseLeave={()=>setCursor(undefined)}
      onMouseMove={e=>{const box=e.currentTarget.getBoundingClientRect();setCursor(Math.min(1,Math.max(0,((e.clientX-box.left)/box.width*width-left)/(right-left))))}}>
      <g className="rt-axes" fill="currentColor" fontSize="14">
        <text x={left-9} y="15" textAnchor="end">{unit}</text>
        {[0,1,2,3,4].map(i=>{
          const v=i*step,label=Number(v.toPrecision(5))
          return <g key={i} transform={`translate(0 ${y(v)})`}>
            <path d={`M${left-4} 0H${right}`} stroke="currentColor" opacity=".14"/>
            <text x={left-9} dy=".35em" textAnchor="end">{String(label).length>6?v.toExponential(1):label}</text>
          </g>
        })}
        <path d={`M${left} ${top}V${bottom}H${right}`} stroke="currentColor" opacity=".55" fill="none"/>
        {ticks.map(t=><g key={t} transform={`translate(${x(t)} ${bottom})`} textAnchor={span===0?'middle':t===start?'start':t===end?'end':'middle'}>
          <path d="M0 0V5" stroke="currentColor" opacity=".55"/>
          <text y="21">{clock.format(t)}{span>0&&span<1000?'.'+String(t%1000).padStart(3,'0'):''}</text>
          {crossDay&&<text y="38">{day.format(t)}</text>}
        </g>)}
      </g>
      {events.map((t,i)=><path key={i} d={`M${x(t)} ${top}V${bottom}`} stroke="#cf4646" opacity=".25"/>)}
      {lines.map(({values,name},index)=>{
        let move=true
        const path=values.map(([time,v])=>{if(v==null){move=true;return ''}
          const step=(move?'M':'L')+x(time)+' '+y(v);move=false;return step}).join(' ')
        const last=values.filter(([,v])=>v!=null).at(-1)
        return <g key={name} stroke={colors[index%colors.length]}><path fill="none" strokeWidth="1.8" d={path}/>
          {last&&<circle cx={x(last[0])} cy={y(last[1]!)} r="2" fill={colors[index%colors.length]}/>}</g>
      })}
      {cursor!=null&&<path stroke="currentColor" strokeDasharray="3 3" d={`M${x(at)} ${top}V${bottom}`}/>}
    </svg>
    <small><span>时间（本地）</span><span>{cursor==null?'最新':'选中'} {date(at)}</span></small>
    <div className="rt-legend">{lines.map(({name,values},i)=>{
      const value=values.reduce((a,b)=>Math.abs(a[0]-at)<Math.abs(b[0]-at)?a:b)[1]
      return <span key={name}><i style={{background:colors[i%colors.length]}}/>{name} {value==null?'—':fmt(value)+' '+unit}</span>
    })}</div>
  </figure>
}

export function ResourceTrends({history,hours,setHours,labels}:{history:Record<string,Point[]>;hours?:number;setHours?:(n:number)=>void;labels?:ReadonlyMap<string,string>}){
  const [node,select]=useState(''),[card,pick]=useState('')
  const names=Object.keys(history).filter(n=>n!=='服务'&&history[n].length)
  const display=(name:string)=>{
    const label=labels?.get(name)
    if(!label)return name
    const same=names.filter(n=>labels?.get(n)===label)
    return same.length>1?label+' ('+(same.indexOf(name)+1)+')':label
  }
  const nodes=names.filter(n=>!node||n===node||n.startsWith(node+' · '))
  const ids=(name:string)=>Array.from(new Set(history[name].flatMap(row=>row.devices?.map(d=>d.id)??[])))
  const series=(key:'cpu'|'ram'):Line[]=>nodes.map(name=>({name:display(name),values:history[name].map(p=>[p.at,p[key]??null])}))
  const chips=(key:'utilization'|'hbm'):Line[]=>nodes.flatMap(n=>ids(n).filter(id=>!card||String(id)===card).map(id=>({
    name:display(n)+' #'+id,values:history[n].map(p=>[p.at,p.devices?.find(d=>d.id===id)?.[key]??null] as [number,number|null])})))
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
      {names.map(n=><option key={n} value={n}>{display(n)}</option>)}</select>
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
