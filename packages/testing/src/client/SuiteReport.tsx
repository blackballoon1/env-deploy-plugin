import {SuiteProgress} from './SuiteProgress'
import {ExecutionCommand} from './ExecutionCommand'
import {makeXlsx} from './delivery-xlsx'
import type {Run} from './TestingPanel'
import {useState} from 'react'
import {replaySuite,suiteSummary} from '../../dsh/domain/evalscope-suite.js'

import {groups,fmt,suiteTable,suiteCharts,suiteTables,suiteCurves,type SuiteRow} from './suite-tables'
export type {Stage,SuiteRow} from './suite-tables'

function Chart({rows,title,value}:{rows:SuiteRow[];title:string;value:(r:SuiteRow)=>number|null}){
  const points=rows.map(r=>({c:r.c,v:value(r)}))
  const max=Math.max(...points.map(p=>p.v??0))
  if(!max||points.length<2)return null
  const x=(i:number)=>24+210*i/(points.length-1)
  const y=(v:number)=>105-84*v/max
  return <figure><figcaption>{title} · 峰值 {fmt(max)}</figcaption><svg viewBox="0 0 260 130" role="img" aria-label={title+'，横轴为并发档位'}>
    <path d="M20 10 V106 H239" stroke="currentColor" opacity=".3" fill="none"/>
    {points.map(({c,v},i)=><g key={c}>
      {v!=null&&<>{i>0&&points[i-1].v!=null&&<line x1={x(i-1)} y1={y(points[i-1].v!)} x2={x(i)} y2={y(v)} stroke="var(--blue)" strokeWidth="2"/>}
      <circle cx={x(i)} cy={y(v)} r="3" fill="var(--blue)"><title>{c} 并发 · {fmt(v)}</title></circle></>}
      <text x={x(i)} y="121" textAnchor="middle">{c}</text></g>)}
  </svg></figure>
}
export function SuiteReport({run}:{run:Run}){
  const [expanded,setExpanded]=useState(false)
  const [selected,select]=useState('')
  const p=run.performance,s=p?.suite
  if(!s||!run.suiteResult)return <p>等待 EvalScope 预检。</p>
  let rows=run.suiteResult.rows,summary=run.suiteResult.summary
  let highest:number|null=null
  if(run.status==='completed'){
    try{
      const checked=replaySuite(p,rows)
      rows=checked.rows
      summary=suiteSummary(p,rows,checked)
      highest=checked.highest
    }catch{return <p>原始档位证据不完整，暂不导出。</p>}
  }
  const formal=rows.filter(r=>!r.warm),options=Array.from(new Set(formal.map(r=>r.group)))
  const chart=formal.filter(r=>r.round===1&&r.group===(selected||options[0]))
  const table=suiteTable(formal,expanded)
  const stage=run.suiteProgress
  const {config,byLength,variation}=suiteTables(s,formal,highest)
  config.unshift(`模型 ${run.modelConfig} · 任务 ${run.runId}`,`任务时间窗 ${run.createdAt} 至 ${run.finishedAt??'未结束'}`)
  function download(){
    const section=(heading:string,items:SuiteRow[])=>({heading,notes:[],tables:[suiteTable(items,expanded)]})
    const bytes=makeXlsx({title:'EvalScope 性能测试',subtitle:run.status,generated:new Date().toISOString(),summary:[...config,summary??'仅含已核验批次，未完成'],footnotes:['时间单位为毫秒，缺失值以 — 标记。'],
      sections:expanded?[...(variation.tables[0].rows.length?[variation]:[]),{...section('逐档明细',formal.filter(r=>r.round===1)),charts:suiteCurves(s!,formal,true)},section('边界复测',formal.filter(r=>r.round>1)),section('预热记录',rows.filter(r=>r.warm)),
      ...(byLength.rows.length?[{heading:'长度分布',notes:[],tables:[byLength]}]:[]),
      {heading:'证据',notes:['运行配置与数据摘要 '+(rows[0]?.identity??'未知')],tables:[{headers:['阶段','并发','场景','轮次','类型'],rows:rows.map(r=>[String(r.index),String(r.c),groups[r.group],String(r.round),r.warm?'预热':'正式'])}]}]:[{...section('正式测量',formal),charts:suiteCurves(s!,formal)}]})
    const a=document.createElement('a')
    a.href=URL.createObjectURL(new Blob([new Uint8Array(bytes)],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}))
    a.download='EvalScope-'+run.runId+'.xlsx';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),3000)
  }
  return <section>
    <ExecutionCommand key={run.runId} run={run} rows={rows}/>
    <details><summary>测试配置</summary>{config.slice(2).map(line=><p key={line}>{line}</p>)}</details>
    <SuiteProgress run={run}/>
    {stage&&run.status!=='running'&&run.status!=='stopping'&&<p role="status">{run.status==='incomplete'?'中断于 ':''}并发 {stage.c} · {groups[stage.group]} · 第 {stage.round} 轮 · {stage.warm?'预热':'正式'} {stage.count} 条</p>}
    {formal.length>0&&<button className="text-button" aria-pressed={expanded} onClick={()=>setExpanded(!expanded)}>{expanded?'收起详细指标':'显示详细指标'}</button>}
    <strong>{summary??`已核验 ${rows.length} 批`}</strong>
    {expanded&&variation.tables[0].rows.length>0&&<><p>{variation.notes[0]}</p><div className="suite-table"><table><thead><tr>{variation.tables[0].headers.map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>{variation.tables[0].rows.map(row=><tr key={row[0]}>{row.map((v,i)=><td key={i}>{v}</td>)}</tr>)}</tbody></table></div></>}
    {formal.length>0&&<><div className="suite-table"><table><thead><tr>{table.headers.map(h=><th key={h}>{h}</th>)}</tr></thead>
      <tbody>{table.rows.map((row,index)=><tr key={formal[index].index}>{row.map((x,i)=><td key={i}>{x}</td>)}</tr>)}</tbody></table></div>
      {expanded&&byLength.rows.length>0&&<details><summary>输入长度与实际占比</summary><div className="suite-table"><table><thead><tr>{byLength.headers.map(h=><th key={h}>{h}</th>)}</tr></thead>
        <tbody>{byLength.rows.map((row,i)=><tr key={i}>{row.map((v,j)=><td key={j}>{v}</td>)}</tr>)}</tbody></table></div></details>}
      {options.length>1&&<label>曲线场景<select value={selected||options[0]} onChange={e=>select(e.target.value)}>{options.map(o=><option key={o} value={o}>{groups[o]}</option>)}</select></label>}
      <div className="suite-charts">
        {suiteCharts(s,expanded).map(def=><Chart key={def.title} rows={chart} {...def}/>)}
      </div>
      <button className="secondary-button" onClick={download}>导出逐档 Excel</button></>}
  </section>
}
