import type {BatchRecord} from './accuracy-queue'
import type {Run} from './TestingPanel'
import {batchRows,acceptanceText} from './report-model'
import {DeliveryPanel} from './DeliveryPanel'

export function BatchReport({batch,runs,sessionId,onOpenRun}:{
  batch:BatchRecord;runs:Run[];sessionId:string;onOpenRun:(id:string)=>void
}){
  const rows=batchRows(batch,runs,sessionId)
  const done=rows.filter(row=>row.verified).length
  const cases=new Set(rows.flatMap(row=>row.caseResults?.map(c=>c.id)??[]))
  const totals=rows.flatMap(row=>row.caseResults??[]).map(c=>c.status)
  const count=(status:string)=>totals.filter(s=>s===status).length
  return <section className="surface report-center">
    <header className="card-header"><h2>主任务汇总报告</h2><span>{new Date(batch.createdAt).toLocaleString()}</span></header>
    <div className="rc-body">
      <strong>{batch.modelConfig} · 已核验 {done}/{rows.length} 组 · 关联 {cases.size} 条用例</strong>
      <div>验收计次 · 通过 {count('passed')} · 未通过 {count('failed')} · 仅测量 {count('measured')} · 待核验 {count('unverified')}</div>
      <progress value={done} max={rows.length||1} aria-label="已核验子任务"/>
      {done<rows.length&&<p role="status">本次汇总包含未完成或缺少证据的子任务，仅列出其状态，不计入通过项。</p>}
      <DeliveryPanel rows={rows} stability={[]} batch/>
      {rows.map(row=><article className="rc-item" key={row.taskIndex}>
        <div className="rc-bar"><strong>{row.taskIndex}. {row.mode} · {row.dataset}</strong><span>{row.state}</span></div>
        <div>{row.load} {row.summary}</div><div>{acceptanceText(row.acceptance)}</div>
        <small>{row.caseResults?.map(c=>c.id+' '+({passed:'通过',failed:'未通过',measured:'仅测量',unverified:'待核验'}[c.status])).join('、')}</small>
        {row.id&&<button className="secondary-button" onClick={()=>onOpenRun(row.id)}>查看子任务</button>}
      </article>)}
    </div>
  </section>
}
