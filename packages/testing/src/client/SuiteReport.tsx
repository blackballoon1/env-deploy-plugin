import {makeXlsx} from './delivery-xlsx'
import type {Run} from './TestingPanel'
import {useState} from 'react'
import {replaySuite,boundaryVariation,suiteSummary} from '../../dsh/domain/evalscope-suite.js'

export type Stage={index:number;c:number;group:string;round:number;warm:boolean;count:number}
type Stats=Record<string,number>
export type SuiteRow=Stage&{buckets:{tokens:number;n:number;ttft:Stats;tpot:Stats|null}[];input:number;output:number;ttft:Stats;tpot:Stats|null;e2e:Stats;throughput:number;totalRate:number;rps:number;cache:number|null;perCard:number|null;perDecode:number|null;pass:boolean|null;identity:string}
const groups:Record<string,string>={natural:'自然',none:'无共享',single:'单前缀',multi:'多前缀'}
const fmt=(n?:number|null)=>n==null?'—':String(+n.toFixed(3))
const stats=['avg','p50','p90','p95','p99']
const headers=['并发','场景','轮次','成功/请求','判定','平均输入','平均输出','输出 tok/s','总 tok/s','请求/s','缓存 %','单卡总 tok/s','单卡输出 tok/s',...['TTFT ms','TPOT ms/token','端到端 ms'].flatMap(k=>stats.map(s=>k+' '+s))]
function cells(r:SuiteRow){
  return [String(r.c),groups[r.group],String(r.round),r.count+'/'+r.count,r.warm?'预热':r.pass===null?'测量':r.pass?'达标':'超限',
    ...[r.input,r.output,r.throughput,r.totalRate,r.rps,r.cache,r.perCard,r.perDecode].map(fmt),
    ...[r.ttft,r.tpot,r.e2e].flatMap(x=>stats.map(s=>fmt(x?.[s])))]
}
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
  const [selected,select]=useState('')
  const p=run.performance,s=p?.suite
  if(!s||!run.suiteResult)return <p>等待 EvalScope 预检。</p>
  let rows=run.suiteResult.rows,summary=run.suiteResult.summary
  const variation={heading:'复测波动',notes:['同场景最高达标档与首轮相比的最大绝对偏差，单位 %。'],
    tables:[{headers:['场景','判定','TTFT '+s.ttftStat,'TPOT '+s.tpotStat,'端到端 P95','请求吞吐','输出吞吐','总吞吐'],rows:[] as string[][]}]}
  if(run.status==='completed'){
    try{
      const checked=replaySuite(p,rows)
      rows=checked.rows
      summary=suiteSummary(p,rows,checked)
      for(const v of boundaryVariation(p,rows,checked.highest)){
        variation.tables[0].rows.push([groups[v.group],v.verdict,...v.changes.map(fmt)])
      }
    }catch{return <p>原始档位证据不完整，暂不导出。</p>}
  }
  const formal=rows.filter(r=>!r.warm),options=Array.from(new Set(formal.map(r=>r.group)))
  const chart=formal.filter(r=>r.round===1&&r.group===(selected||options[0]))
  const stage=run.suiteProgress
  const config=[`模型 ${run.modelConfig} · 任务 ${run.runId}`,`任务时间窗 ${run.createdAt} 至 ${run.finishedAt??'未结束'}`, `EvalScope 1.16.0 · ${s.source} · ${s.strategy} · ${s.scenario}`,
    `输入 ${String(s.lengths)||'自然'} · 权重 ${String(s.weights)||'—'} · 输出${s.exact?'目标':'上限'} ${s.output} · 思考请求${s.thinking?'开启':'关闭'}`,
    `TTFT ${s.ttftStat} ≤ ${s.ttft??'不限'} ms · TPOT ${s.tpotStat} ≤ ${s.tpot??'不限'} ms/token`,
    `总卡 ${s.cards??'未知'} · D 卡 ${s.decodeCards??'未单列'} · 预热 ${s.warmup??'随档位调整，覆盖前缀和长度桶'} · 并发 ${s.levels}`]
  if(['single','multi','three'].includes(String(s.scenario)))config.push(`目标共享 ${s.share}% · 前缀数 ${s.scenario==='single'?1:s.prefixes}，实测以服务返回为准。`)
  const byLength={headers:['并发','场景','轮次','输入 token','样本数','实际占比 %','TTFT P95 ms','TPOT P95 ms/token'],
    rows:formal.flatMap(r=>r.buckets.map(b=>[String(r.c),groups[r.group],String(r.round),String(b.tokens),String(b.n),fmt(100*b.n/r.count),fmt(b.ttft.p95),fmt(b.tpot?.p95)]))}
  function download(){
    const section=(heading:string,items:SuiteRow[])=>({heading,notes:[],tables:[{headers,rows:items.map(cells)}]})
    const bytes=makeXlsx({title:'EvalScope 性能测试',subtitle:run.status,generated:new Date().toISOString(),summary:[...config,summary??'仅含已核验批次，未完成'],footnotes:['时间单位为毫秒，缺失值以 — 标记。'],
      sections:[...(variation.tables[0].rows.length?[variation]:[]),section('逐档明细',formal.filter(r=>r.round===1)),section('边界复测',formal.filter(r=>r.round>1)),section('预热记录',rows.filter(r=>r.warm)),
      ...(byLength.rows.length?[{heading:'长度分布',notes:[],tables:[byLength]}]:[]),
      {heading:'证据',notes:['运行配置与数据摘要 '+(rows[0]?.identity??'未知')],tables:[{headers:['阶段','并发','场景','轮次','类型'],rows:rows.map(r=>[String(r.index),String(r.c),groups[r.group],String(r.round),r.warm?'预热':'正式'])}]}]})
    const a=document.createElement('a')
    a.href=URL.createObjectURL(new Blob([new Uint8Array(bytes)],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}))
    a.download='EvalScope-'+run.runId+'.xlsx';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),3000)
  }
  return <section>
    {config.map(line=><p key={line}>{line}</p>)}
    {stage&&<p role="status">{run.status==='incomplete'?'中断于 ':''}并发 {stage.c} · {groups[stage.group]} · 第 {stage.round} 轮 · {stage.warm?'预热':'正式'} {stage.count} 条</p>}
    <strong>{summary??`已核验 ${rows.length} 批`}</strong>
    {variation.tables[0].rows.length>0&&<><p>{variation.notes[0]}</p><div className="suite-table"><table><thead><tr>{variation.tables[0].headers.map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>{variation.tables[0].rows.map(row=><tr key={row[0]}>{row.map((v,i)=><td key={i}>{v}</td>)}</tr>)}</tbody></table></div></>}
    {formal.length>0&&<><div className="suite-table"><table><thead><tr>{headers.map(h=><th key={h}>{h}</th>)}</tr></thead>
      <tbody>{formal.map(r=><tr key={r.index}>{cells(r).map((x,i)=><td key={i}>{x}</td>)}</tr>)}</tbody></table></div>
      {byLength.rows.length>0&&<details><summary>输入长度与实际占比</summary><div className="suite-table"><table><thead><tr>{byLength.headers.map(h=><th key={h}>{h}</th>)}</tr></thead>
        <tbody>{byLength.rows.map((row,i)=><tr key={i}>{row.map((v,j)=><td key={j}>{v}</td>)}</tr>)}</tbody></table></div></details>}
      {options.length>1&&<label>曲线场景<select value={selected||options[0]} onChange={e=>select(e.target.value)}>{options.map(o=><option key={o} value={o}>{groups[o]}</option>)}</select></label>}
      <div className="suite-charts">
        <Chart rows={chart} title={'TTFT '+s.ttftStat+' (ms)'} value={r=>r.ttft[String(s.ttftStat)]}/>
        <Chart rows={chart} title={'TPOT '+s.tpotStat+' (ms/token)'} value={r=>r.tpot?.[String(s.tpotStat)]??null}/>
        <Chart rows={chart} title="输出 tok/s" value={r=>r.throughput}/>
        <Chart rows={chart} title="缓存 %" value={r=>r.cache}/>
      </div>
      <button className="secondary-button" onClick={download}>导出逐档 Excel</button></>}
  </section>
}
