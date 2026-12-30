import {useState} from 'react'
import {SuiteProgress} from './SuiteProgress'
import {batchProgress,batchKind,batchBudget,type BatchRecord} from './accuracy-queue'
import type {Run} from './TestingPanel'
import {batchRows,acceptanceText,suiteItem} from './report-model'
import {suiteBatchTable} from './report-reports'
import {DeliveryPanel} from './DeliveryPanel'
import {taskCode,batchDescription} from './task-label'

export function BatchReport({batch,runs,sessionId,onOpenRun}:{
  batch:BatchRecord;runs:Run[];sessionId:string;onOpenRun:(id:string)=>void
}){
  const [expanded,setExpanded]=useState(false)
  const {current,position}=batchProgress(batch)
  const rows=batchRows(batch,runs,sessionId)
  const evalscope=batchKind(batch).evalscope,table=suiteBatchTable(rows,expanded)
  const suite=evalscope?suiteItem(current??batch.items[0]):undefined
  const done=rows.filter(row=>row.verified).length
  const cases=new Set(rows.flatMap(row=>row.caseResults?.map(c=>c.id)??[]))
  const totals=rows.flatMap(row=>row.caseResults??[]).map(c=>c.status)
  const count=(status:string)=>totals.filter(s=>s===status).length
  return <section className="surface report-center">
    <header className="card-header"><h2>主任务汇总报告 · {taskCode(batch.batchId)}</h2><span>{new Date(batch.createdAt).toLocaleString()}</span></header>
    <div className="rc-body">
      <strong>{batch.modelConfig} · 已核验 {done}/{rows.length} 组 · {batchDescription(batch)}{!evalscope&&` · 关联 ${cases.size} 条用例`}</strong>
      {position&&<div role="status">{position}{current&&suite&&` · 当前并发 ${suite.plan.concurrency}`}</div>}
      {evalscope?<div>{batchBudget(batch)}</div>:<div>验收计次 · 通过 {count('passed')} · 未通过 {count('failed')} · 仅测量 {count('measured')} · 待核验 {count('unverified')}</div>}
      <progress value={done} max={rows.length||1} aria-label="已核验子任务"/>
      {current?.runId&&<SuiteProgress run={runs.find(r=>r.runId===current.runId)}/>}
      {done<rows.length&&<p role="status">本次汇总包含未完成或缺少证据的子任务，仅列出其状态，不计入通过项。</p>}
      {table&&<button className="text-button" aria-pressed={expanded} onClick={()=>setExpanded(!expanded)}>{expanded?'收起详细指标':'显示详细指标'}</button>}
      {table&&<div className="suite-table"><table><caption>正式测量 · E2E 吞吐含输入和输出</caption>
        <thead><tr>{table.headers.map(h=><th key={h}>{h}</th>)}</tr></thead>
        <tbody>{table.rows.map((values,i)=><tr key={i}>{values.map((v,j)=><td key={j}>{v}</td>)}</tr>)}</tbody>
      </table></div>}
      <DeliveryPanel rows={rows} stability={[]} expanded={evalscope?expanded:undefined} batch/>
      {rows.map((row,i)=><article className="rc-item" key={row.taskIndex}>
        <div className="rc-bar"><strong>{row.taskIndex}. {row.mode}{evalscope?(batch.items[i].reused?' · 复用历史运行':''):` · ${row.dataset}`}</strong><span>{row.state}</span></div>
        <div>{row.load} {row.summary}</div>{!evalscope&&<div>{acceptanceText(row.acceptance)}</div>}
        <small>{row.caseResults?.map(c=>[c.id,c.detail].filter(Boolean).join(' · ')+' '+({passed:'通过',failed:'未通过',measured:'仅测量',unverified:'待核验'}[c.status])).join('、')}</small>
        {row.id&&<button className="secondary-button" onClick={()=>onOpenRun(row.id)}>查看子任务</button>}
      </article>)}
    </div>
  </section>
}
