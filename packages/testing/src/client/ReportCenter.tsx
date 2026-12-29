import {batchKind,type BatchRecord} from './accuracy-queue'
import {useMemo,useRef,useState} from 'react'
import {ChartNoAxesCombined,Download,MessageSquareText} from 'lucide-react'
import {acceptanceText,comparisonAxis,insightDraft,differences,reportRows,sameConditions,sanitizedReport,type ReportRow,type Scenario} from './report-model'
import {Insights,Rates} from './report-insights'
import {errorChanges,reportModelLabel} from './report-model'
import './report-center.css'
import {batchDescription,taskCode} from './task-label'
import {DeliveryPanel} from './DeliveryPanel'
import {StabilityReport,type StabilityResult} from './Stability'
import type {SoakListProps} from './soak-records'

type Props=SoakListProps&{batches?:BatchRecord[];onOpenBatch?:(id:string)=>void;runs:readonly unknown[];sessionId:string;appendDraft:(sessionId:string,text:string)=>Promise<void>;onOpenRun?:(id:string)=>void}
const number=(n:number)=>n.toLocaleString('zh-CN',{maximumFractionDigits:4})
const date=(n:number)=>Number.isFinite(n)?new Date(n).toLocaleString('zh-CN',{hour12:false}):'未知时间'
const valueAt=(row:ReportRow,label:string,unit:string)=>row.metrics.find(m=>m.label===label&&m.unit===unit)?.value

function Trend({rows,label,unit}:{rows:ReportRow[];label:string;unit:string}){
  const points=rows.map(row=>valueAt(row,label,unit)),valid=points.filter((v):v is number=>v!==undefined)
  if(valid.length<2)return <p>至少需要两轮同条件的有效指标才能绘制趋势。未采集的值不按零处理。</p>
  const min=Math.min(...valid),max=Math.max(...valid),x=(i:number)=>16+468*i/(rows.length-1)
  const y=(v:number)=>max===min?58:99-(v-min)/(max-min)*82
  return <figure className="rc-plot">
    <figcaption>{label} · {unit}　最低 {number(min)} / 最高 {number(max)}</figcaption>
    <svg role="img" aria-label={`${label}，按轮次由早到晚，具体数值见下表`} viewBox="0 0 500 116">
      {[17,58,99].map(top=><line key={top} x1={16} y1={top} x2={484} y2={top} stroke="var(--border)" strokeDasharray="5 4"/>)}
      {points.map((v,i)=>{
        const previous=points[i-1]
        return v===undefined?null:<g key={rows[i].id}>
          {previous!==undefined&&<line x1={x(i-1)} x2={x(i)} y1={y(previous)} y2={y(v)} stroke="currentColor" strokeWidth={2}/>}
          <circle cx={x(i)} cy={y(v)} r={4} fill="currentColor"><title>{`第 ${i+1} 轮 · ${number(v)} ${unit}`}</title></circle>
        </g>
      })}
    </svg><div><span>第 1 轮</span><span>第 {rows.length} 轮</span></div>
  </figure>
}

function SampleChanges({base,anchor,label}:{base:ReportRow;anchor:ReportRow;label:string}){
  const changes=errorChanges(base,anchor)
  if(!changes)return null
  return <details className="prefix-insight"><summary>选中轮相对{label} · 新增错题 {changes.新增错题.length} · 转为答对 {changes.转为答对.length} · 两轮均错 {changes.两轮均错.length}</summary>
    {Object.entries(changes).map(([name,ids])=><p key={name}>{name} · {ids.join('、')||'无'}</p>)}
    <small>按原题集编号对齐。编号变化只能定位受影响的题目，具体原因仍需核对评测端证据。</small>
  </details>
}
function Compare({rows,visible,anchor,sessionId,appendDraft}:Pick<Props,'sessionId'|'appendDraft'>&{rows:ReportRow[];visible:ReportRow[];anchor:ReportRow}){
  const [label,setLabel]=useState(''),[feedback,setFeedback]=useState(''),[busy,setBusy]=useState(false)
  const [scenario,setScenario]=useState<Scenario>('none'),[other,setOther]=useState('')
  const peer=visible.find(r=>r.id===other&&comparisonAxis(anchor,r))
  const pending=useRef(false)
  const metric=anchor.metrics.find(m=>m.label===label)??anchor.metrics[0]
  const [baseId,setBaseId]=useState('')
  const baseline=rows.find(r=>r.id===baseId)??rows[0]
  const first=metric&&valueAt(baseline,metric.label,metric.unit)
  async function analyze(){
    if(pending.current)return
    pending.current=true;setBusy(true);setFeedback('')
    try{
      await appendDraft(sessionId,insightDraft(visible,anchor,scenario,peer,baseline))
      setFeedback('已插入当前对话草稿，未发送。请核对后自行发送。')
    }catch{setFeedback('未确认写入。请先检查当前对话草稿，未自动重试或发送。')}
    finally{pending.current=false;setBusy(false)}
  }
  return <section className="rc-comparison" aria-label="同条件对比">
    <div className="rc-bar"><strong>同条件对比 · {rows.length} 轮</strong>
      <button type="button" className="secondary-button" disabled={busy} onClick={()=>void analyze()}><MessageSquareText size={15}/>{busy?'写入中…':'AI 分析 · 填入草稿'}</button>
    </div>
    <p>{anchor.mode} · {anchor.dataset} · {reportModelLabel(anchor)} · {anchor.load}</p>
    <small>草稿包含选中轮、基准轮指标和所选横比的脱敏证据。容量允许时附同条件最近六轮与并发曲线。仅填入草稿，不自动发送。</small>
    {feedback&&<p role="status">{feedback}</p>}
    <Insights rows={visible} anchor={anchor} scenario={scenario} onScenario={v=>{setScenario(v);setFeedback('')}} peer={peer} onPeer={v=>{setOther(v);setFeedback('')}}/>
    <strong>同条件多轮趋势</strong>
    {anchor.incorrectIds&&<details><summary>选中轮错题编号 · {anchor.incorrectIds.length} 题</summary><p>{anchor.incorrectIds.join('、')||'全部答对'}</p></details>}
    <SampleChanges base={baseline} anchor={anchor} label="基准轮"/>
    {peer&&<SampleChanges base={peer} anchor={anchor} label="对照模型"/>}
    {rows.length>1&&<label>基准轮<select value={baseline.id} onChange={e=>{setBaseId(e.target.value);setFeedback('')}}>
      {rows.map((r,i)=><option key={r.id} value={r.id}>R{i+1} · {date(r.time)}</option>)}
    </select></label>}
    <small>R 编号按当前筛选内的同条件轮次从早到晚排列。变更筛选后编号可能变化。</small>
    {metric&&<><label>对比指标<select value={metric.label} onChange={e=>{setLabel(e.target.value);setFeedback('')}}>
      {anchor.metrics.map(m=><option key={m.label} value={m.label}>{m.label}（{m.unit}）</option>)}</select></label>
      <Trend rows={rows} label={metric.label} unit={metric.unit}/></>}
    <div className="rc-scroll"><table><thead><tr><th>轮次 / 开始时间</th><th>{metric?`${metric.label} (${metric.unit})`:'实测结论'}</th><th>较基准轮</th><th>本次验收</th></tr></thead>
      <tbody>{rows.map((row,i)=>{
        const v=metric&&valueAt(row,metric.label,metric.unit),delta=v===undefined||first===undefined?null:v-first
        return <tr key={row.id} className={anchor.id===row.id?'rc-active':''}>
          <th scope="row">R{i+1} · {date(row.time)}</th>
          <td>{!metric?row.summary:v===undefined?'未采集':number(v)}</td>
          <td>{row===baseline?'基准':delta===null?'不可比':`${delta>0?'+':''}${number(delta)} ${metric.unit==='%'?'个百分点':metric.unit}`}</td>
          <td>{acceptanceText(row.acceptance)}</td></tr>
      })}</tbody></table></div>
  </section>
}

function saveReport(rows:ReportRow[]){
  const content=JSON.stringify({范围:'当前筛选，按时间从早到晚。不同可比组不得混算，未核验记录不含指标。',记录:sanitizedReport([...rows].reverse())},null,2)
  const url=URL.createObjectURL(new Blob([content],{type:'application/json'}))
  try{const a=document.createElement('a');a.href=url;a.download='poc-report.json';a.click()}
  finally{window.setTimeout(()=>URL.revokeObjectURL(url),1000)}
}

export function ReportCenter({soaks,onOpenSoak,batches,onOpenBatch,runs,sessionId,appendDraft,onOpenRun}:Props){
  const evaluations=useMemo(()=>reportRows(runs,sessionId),[runs,sessionId])
  const all=[...evaluations,...soaks].sort((a,b)=>(b.time||0)-(a.time||0))
  const [checked,setChecked]=useState<string[]>([])
  const comparison=useRef<HTMLDetailsElement>(null)
  function selectComparison(id:string){
    setSelected(id)
    if(comparison.current){
      comparison.current.open=true
      comparison.current.scrollIntoView({block:'start'})
    }
  }
  const [filters,setFilters]=useState({mode:'',model:'',dataset:'',state:''}),[selected,setSelected]=useState(''),[notice,setNotice]=useState('')
  const fields={mode:'测试场景',model:'模型配置',dataset:'数据集',state:'执行状态'}
  const keys=Object.keys(fields) as (keyof typeof fields)[]
  const parents=new Map<string,BatchRecord[]>()
  for(const batch of batches??[]){
    if(batch.sessionId&&batch.sessionId!==sessionId)continue
    for(const {runId} of batch.items)if(runId)parents.set(runId,[...(parents.get(runId)??[]),batch])
  }
  const [query,search]=useState('')
  const entries=all.filter(r=>[r.id,taskCode(r.id),r.mode,r.dataset,r.model,'verified' in r?reportModelLabel(r):'长稳测试 '+r.detail,r.load,
    ...(parents.get(r.id)??[]).map(b=>taskCode(b.batchId)+' '+b.batchId)].join(' ').toLowerCase().includes(query.trim().toLowerCase())&&keys.every(k=>!filters[k]||filters[k]===r[k]))
  const rows=entries.filter((r):r is ReportRow=>'verified' in r)
  const valid=rows.filter(r=>r.verified),anchor=valid.find(r=>r.id===selected)??valid[0]
  const peers=anchor?sameConditions(rows,anchor):[]
  const missed=valid.filter(r=>r.acceptance.failed>0).length
  const picked=rows.filter(row=>!checked.length||checked.includes(row.id))
  const ids=new Set(picked.map(row=>row.id))
  const windows=new Map<string,StabilityResult>()
  for(const entry of runs){
    const run=entry as {sessionId?:string;runId:string;testType?:string;stabilityResult?:StabilityResult}
    if(run?.sessionId===sessionId&&run.testType==="stability"&&run.stabilityResult)windows.set(run.runId,run.stabilityResult)
  }
  const stability=Array.from(windows).flatMap(([id,result])=>ids.has(id)?[result]:[])
  const missing=checked.length>picked.length
  const deliveryRows=picked.filter(r=>r.mode!=='长稳观测')
  return <section className="surface report-center" aria-label="本会话测试报告">
    <header className="card-header"><div className="card-title"><ChartNoAxesCombined size={18}/><h2>测试报告</h2><small>本会话 · 按创建时间倒序</small></div>
      <button type="button" className="secondary-button" disabled={missing||!picked.length} onClick={()=>{
        try{saveReport(picked);setNotice('已请求下载脱敏 JSON，不含模型名、主机、运行编号、路径或日志。')}
        catch{setNotice('无法导出，请检查浏览器下载权限。')}
      }}><Download size={15}/>导出脱敏 JSON</button>
    </header>
    <div className="rc-body">
      {!!batches?.length&&<label>主任务汇总与导出 <select value="" onChange={e=>onOpenBatch?.(e.target.value)}>
        <option value="" disabled>选择主任务查看全部子任务</option>
        {batches.filter(b=>!b.sessionId||b.sessionId===sessionId).map(b=><option key={b.batchId} value={b.batchId}>{taskCode(b.batchId)} · {b.modelConfig} · {batchKind(b).label} · {batchDescription(b)} · {b.items.length} 组 · {date(Date.parse(b.createdAt))}</option>)}
      </select></label>}
      <div className="rc-stats" aria-label="筛选结果">
        <span>筛选轮次<b>{entries.length}</b></span>
        {soaks.length>0&&<span>高并发打流<b>{entries.length-rows.length}</b></span>}
        <span>评测证据完整<b>{valid.length}</b></span>
        <span>含未通过用例<b className={missed?'rc-failed':undefined}>{missed}</b></span>
      </div>
      {notice&&<span role="status">{notice}</span>}
      <label>搜索运行记录<input type="search" aria-label="搜索运行记录" placeholder="任务编号、主任务编号、模型、数据集或负载" value={query} onChange={e=>{search(e.target.value);setChecked([]);setSelected('');setNotice('')}}/></label>
      <div className="rc-filters">{keys.map(k=><label key={k}>{fields[k]}<select aria-label={fields[k]} value={filters[k]} onChange={e=>{setChecked([]);setFilters({...filters,[k]:e.target.value});setSelected('');setNotice('')}}>
        <option value="">全部</option>{Array.from(new Set([...all.map(r=>r[k]),filters[k]].filter(Boolean))).map(v=><option key={v}>{v}</option>)}
      </select></label>)}</div>
      <div className="rc-bar"><small>{checked.length?`已勾选 ${picked.length} 轮 · `:null}{rows.length>0&&<>待导出精度与性能 {deliveryRows.length} 条 · 可附加低频巡检 {stability.length} 条</>}{entries.length>rows.length&&<>　高并发打流可从「查看报告」导出 Excel</>}</small>
        {(query||keys.some(k=>filters[k]))&&<button type="button" className="text-button" onClick={()=>{search('');setChecked([]);setFilters({mode:'',model:'',dataset:'',state:''});setSelected('');setNotice('')}}>清除筛选</button>}
        {checked.length>0&&<button className="text-button" onClick={()=>setChecked([])}>取消全部勾选</button>}
      </div>
      <details className="rc-notes"><summary>统计与导出说明</summary>
        <p>展示本会话最近 30 次常规评测及全部高并发打流记录。完整批次从主任务进入。单次运行按已绑定用例计数，未核验项不导出成绩。</p>
        <p>合并导出使用勾选项，未勾选时使用当前筛选。低频巡检需单独勾选附加。高并发打流独立导出 Excel，不参与合并导出、脱敏 JSON 或成绩对比。</p>
      </details>
      {missing?<p role="alert">部分已勾选的记录不在当前列表，请取消勾选后重新选择。</p>:rows.length>0&&<DeliveryPanel rows={deliveryRows} key={JSON.stringify(checked)} stability={stability} selected={!!checked.length}/>}
      {entries.length?<>
        {anchor&&<details ref={comparison}><summary>同条件对比与 AI 分析 · {taskCode(anchor.id)} · {peers.length} 轮</summary>
          <Compare key={anchor.id} anchor={anchor} rows={peers} visible={valid} sessionId={sessionId} appendDraft={appendDraft}/>
        </details>}
        <div className="rc-bar"><strong>运行明细</strong>{anchor&&<small>选择一轮，查看相同条件的记录</small>}</div>
        {entries.map(row=>{
          if(!("verified" in row))return <article className="rc-item" key={row.id}>
            <div className="rc-bar"><strong title={row.id}>{taskCode(row.id)} · {row.mode} · {row.model}</strong><small>{row.state} · {date(row.time)}</small></div>
            <div>{row.load} · {row.dataset}</div>
            <div className="rc-bar"><span className={row.attention||row.status==="failed"||row.status==="incomplete"?"rc-failed":""}>{row.detail} · {row.summary}</span>
              <button type="button" className="secondary-button" onClick={()=>onOpenSoak(row.id)}>查看报告</button>
            </div>
          </article>
          const diff=anchor?differences(anchor,row):[]
          return <article className={`rc-item ${anchor===row?'rc-active':''}`} key={row.id}>
            <div className="rc-bar"><strong title={row.id}>{taskCode(row.id)} · {row.mode} · {row.dataset} · {reportModelLabel(row)}</strong><small>{row.state} · {date(row.time)}</small></div>
            <label><input type="checkbox" checked={checked.includes(row.id)} onChange={e=>setChecked(e.target.checked?[...checked,row.id]:checked.filter(id=>id!==row.id))}/>合并导出</label>
            <div>{row.load} {row.summary}</div>
            {windows.has(row.id)&&<details><summary>低频巡检 · 窗口报告</summary><StabilityReport result={windows.get(row.id)!}/></details>}
            <div className={row.acceptance.failed?'rc-failed':''}>{acceptanceText(row.acceptance)}</div>
            {!row.suite&&<Rates row={row}/>}
            {!!row.caseResults?.length&&<details><summary>用例明细（{row.caseResults.length}）</summary>{row.caseResults.map(c=><small key={c.id}>{c.id} · {c.detail} {({passed:'通过',failed:'未通过',measured:'仅测量',unverified:'待核验'})[c.status]}</small>)}</details>}
            {row.verified&&diff.length>0&&<small>与选中轮次不同：{diff.join('、')}</small>}
            <div className="rc-actions">{row.verified&&<button type="button" aria-pressed={anchor===row} className="secondary-button" onClick={()=>selectComparison(row.id)}>{anchor===row?'查看对比':diff.length?'切换对比组':'选择此轮'}</button>}
              {onOpenRun&&<button type="button" className="secondary-button" onClick={()=>onOpenRun(row.id)}>原始记录</button>}
              {onOpenBatch&&parents.get(row.id)?.map(batch=><button key={batch.batchId} type="button" className="secondary-button" onClick={()=>onOpenBatch(batch.batchId)}>主任务汇总 {taskCode(batch.batchId)} · {batchKind(batch).label} · {date(Date.parse(batch.createdAt))}</button>)}</div>
            {row.metrics.length>0&&<details><summary>已核对指标（{row.metrics.length}）</summary><dl>{row.metrics.map(m=><div key={m.label}><dt>{m.label}</dt><dd>{number(m.value)} {m.unit}</dd></div>)}</dl></details>}
          </article>
        })}</>:<p className="rc-empty">{all.length?'没有符合筛选条件的记录。':'暂无运行记录。请先在「测试执行」中提交测试。'}</p>}
    </div>
  </section>
}
