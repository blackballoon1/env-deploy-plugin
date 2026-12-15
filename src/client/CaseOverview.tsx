import {useState} from 'react'
import type {Catalog,CaseRow,Coverage} from './CaseCatalogPanel'
import {ManualRecord,CaseHistory,RuleEditor} from './CaseActions'
import {capabilities,states,verdicts,methods,metricUnits,scenarios,type Prefill,type CaseStatus,type Totals} from './case-types'
import {DraftLaunch} from './DraftLaunch'
import {acceptanceDraft,type DraftContext} from './dialogue-templates'
import './case-overview.css'

const kindLabels={accuracy:'精度',performance:'性能',stability:'长稳',reliability:'可靠性',other:'其他'}
const moduleName=(r:CaseRow)=>r.module||kindLabels[r.kind]||'其他'
function Rates({data}:{data:Totals}) {
  const judged=data.passed!=null&&data.failed!=null?data.passed+data.failed:undefined
  const denominator=data.applicable??data.total
  return <div className="case-rates">{([['项目测试覆盖率',data.covered,denominator],['自动化能力覆盖率',data.automaticSupported,denominator],['自动化执行覆盖率',data.automaticCovered,denominator],['测试通过率',data.passed,judged]] as const).map(([label,count,total])=><div key={label}><span>{label}</span><strong>{total&&count!=null?Number((count*100/total).toFixed(1))+'%':'—'}</strong><small>{count??'—'} / {total??'—'}</small>{count!=null&&!!total&&<progress aria-label={label} value={count} max={total}/>}</div>)}</div>
}
export function Definition({row:c,preview=false,source}:{row:CaseRow;source:string;preview?:boolean}){
  const rule=c.performanceRule
  return <><small>{c.id} · {moduleName(c)}</small>
    {c.schema==='poc-v2'?<><p><b>预置条件</b>{c.preconditions||'—'}</p><p><b>测试步骤</b>{c.steps||'—'}</p><p><b>预期结果</b>{c.expectedResult||'—'}</p><p><b>测试结果（原表）</b>{c.result||'—'}</p><p><b>执行时间（原表）</b>{c.executedAt||'—'}</p></>:<>{c.steps&&<p><b>操作步骤</b>{c.steps}</p>}{c.result&&<p><b>原表结果</b>{c.result}</p>}</>}
    {c.dataset&&<p><b>数据集</b>{c.dataset} · {c.scope??'—'}{c.threshold!=null?` · 精度 ≥ ${c.threshold}%`:' · 仅测量'}</p>}
    {c.kind==='performance'&&(rule?<div className="case-entry"><strong>{preview?'待确认规则':'已有匹配规则'} · {rule.performanceMode?(rule.ramp?'SLA 并发爬升':'定长性能'):'自然长度性能'}</strong>
      {rule.performanceMode?<><p>{scenarios[rule.scenario]} · 输入 {rule.inputTokens} / 目标输出 {rule.outputTokens} token · 多前缀组 {rule.multiPrefixes} 个前缀</p><p>并发上限 {rule.concurrency} · {rule.ramp?'每档每组':'每组'} {rule.numPrompts} 个请求{rule.cardCount?` · 物理卡数 ${rule.cardCount}`:''}</p>{rule.ramp&&<p>平均 TTFT ≤ {rule.slaTtftMs} ms · 平均 TPOT ≤ {rule.slaTpotMs} ms/token</p>}</>:<p>{rule.dataset}（{rule.dataset==='textvqa'?'图文':'纯文本'}） · 自然输入长度 · 并发 {rule.concurrency} · {rule.numPrompts} 个请求</p>}
      <p>模型配置：{rule.modelConfig??'不限'}</p><p>指标：{rule.metrics.map(m=>`${m} (${metricUnits[m]??'未知单位'})`).join('、')}</p><p>阈值：{rule.thresholds?.length?rule.thresholds.map(t=>`${t.metric} ${t.op} ${t.value} ${metricUnits[t.metric]??'未知单位'}`).join('；'):'未设，仅测量'}</p></div>:<p>{source==='builtin'&&c.id==='PERF-001'?'要求固定输入长度，请先配置单档定长规则。':''}尚未确认规则，不自动关联。</p>)}
  </>
}
type Context={catalog:Catalog;sessionId:string;coverage?:Coverage;configs:string[];onOpenRun?:(id:string)=>boolean;onDraft:(d:Catalog,id:string)=>void;onPrefill:Prefill;draftContext?:DraftContext;modelLabel:(v:string)=>string;onChange:()=>void}
function Row({ctx,row,status}:{ctx:Context;row:CaseRow;status?:CaseStatus}){
  const {catalog,sessionId,coverage,configs,onOpenRun,onDraft,onPrefill,onChange}=ctx
  const [editing,setEditing]=useState(''), [notice,setNotice]=useState(''),[threshold,setThreshold]=useState('')
  const identity={sessionId,catalogVersion:catalog.version,modelConfig:coverage?.modelConfig??'',caseId:row.id}
  const rule=row.performanceRule, verified=coverage?.caseResults?.find(c=>c.id===row.id)
  const configured=row.kind==='performance'?!!rule:row.kind==='accuracy'&&!!row.dataset
  const canConfigure=(row.kind==='performance'||(row.kind==='other'&&catalog.source==='uploaded')) && (catalog.source==='builtin'?row.id==='PERF-001':row.schema==='poc-v1'||row.schema==='poc-v2')
  const canMapAccuracy=row.kind==='accuracy'&&!row.dataset&&catalog.source==='uploaded'&&(row.schema==='poc-v1'||row.schema==='poc-v2')
  const toggle=(what:string)=>{setEditing(old=>old===what?'':what);setNotice('')}
  return <details className="poc-row"><summary><span><span className="case-id">{row.id}</span> {row.title}</span>
    {status?<span className="case-badges"><small title="自动化能力">{capabilities[status.capability]}</small><small title="最近执行状态" data-tone={status.state}>{states[status.state]}</small><small title="有效验收" data-tone={status.verdict}>{status.verdict?verdicts[status.verdict]:'待判定'}</small></span>:coverage&&<small>{verified?.status|| (coverage.coveredIds.includes(row.id)?'已覆盖':'未覆盖')}</small>}
  </summary><div className="poc-row-detail">
    <Definition row={row} source={catalog.source}/>
    {status&&<div className="case-entry"><p><b>自动化</b>{capabilities[status.capability]} · 最近状态：{states[status.state]}{status.latestMethod&&` · ${methods[status.latestMethod]}`}{status.at&&` · ${new Date(status.at).toLocaleString()}`}</p><p><b>有效验收</b>{status.verdict?verdicts[status.verdict]:'待判定'}{status.verdict&&status.method&&` · ${methods[status.method]}`}{verified?.at&&` · ${new Date(verified.at).toLocaleString()}`}</p>{status.reason&&<p>{status.reason}</p>}</div>}
    {verified&&(verified.runId||verified.metrics?.length||typeof verified.score==='number')&&<div className="case-entry"><strong>最近有效证据</strong>{typeof verified.score==='number'&&<p>准确率 {verified.score.toFixed(2)}%{verified.samples&&` · 答对 ${verified.samples.correct}/${verified.samples.valid}，样本 ${verified.samples.valid}/${verified.samples.expected}`}</p>}{verified.metrics?.map(m=><p key={m.metric}>{m.metric}：{m.value} {m.unit}</p>)}{verified.runId&&<button className="text-button" onClick={()=>{if(!onOpenRun?.(verified.runId!))setNotice('不在本会话当前列表，请按运行 ID 查询。')}}>查看运行 · {verified.runId}</button>}</div>}
    <div className="case-actions">
      {configured&&<button className="primary-button" disabled={status?.state==='excluded'||status?.state==='running'} onClick={()=>onPrefill(row)}>带入测试参数</button>}
      {canMapAccuracy&&<button className="secondary-button" onClick={()=>toggle('accuracy')}>关联全量精度</button>}
      {canConfigure&&<button className="secondary-button" onClick={()=>toggle('rule')}>{editing==='rule'?'取消配置':row.kind==='other'?'手动关联性能规则':'配置规则'}</button>}
      {status&&<button className="secondary-button" onClick={()=>toggle('manual')}>{editing==='manual'?'取消录入':'录入结果 / 状态'}</button>}
    </div>
    {editing==='accuracy'&&<div className="case-entry"><p>仅当本用例完整要求为 GSM8K 标准全量 1319 题时使用，单次关联不更改基线。</p><label>独立精度阈值（%）<input type="number" min={0} max={100} step="any" value={threshold} onChange={e=>setThreshold(e.target.value)}/></label><button type="button" className="secondary-button" disabled={!threshold||Number(threshold)<0||Number(threshold)>100} onClick={()=>onPrefill(row,Number(threshold))}>确认仅验证全量精度并预填</button></div>}
    {editing==='rule'&&<RuleEditor row={row} sessionId={sessionId} configs={configs} catalog={catalog} onDraft={d=>{setEditing('');onDraft(d,row.id)}}/>}
    {editing==='manual'&&status&&<ManualRecord identity={identity} onSaved={()=>{setEditing('');setNotice('记录已保存。');onChange()}}/>}
    {status&&<CaseHistory identity={identity} onOpenRun={onOpenRun} key={status.at}/>}
    {row.kind==='performance'&&<DraftLaunch sessionId={sessionId} choices={[{title:'生成验收对话',text:acceptanceDraft(row,ctx.draftContext??{},rule?.modelConfig?ctx.modelLabel(rule.modelConfig):undefined)}]}/>}
    {notice&&<p role="status">{notice}</p>}
  </div></details>
}
export function CaseOverview(ctx:Context){
  const {catalog,coverage}=ctx
  const [module,setModule]=useState(''),[onlyMissing,setOnlyMissing]=useState(false),[limit,setLimit]=useState(20),[query,setQuery]=useState(''),[capability,setCapability]=useState(''),[state,setState]=useState(''),[verdict,setVerdict]=useState('')
  const statuses=new Map(coverage?.rows?.map(r=>[r.id,r])), covered=new Set(coverage?.coveredIds)
  const rows=catalog.cases.filter(c=>{const s=statuses.get(c.id);return (!module||moduleName(c)===module)&&(!onlyMissing||(s?.state!=='excluded'&&!covered.has(c.id)))&&(!capability||s?.capability===capability)&&(!state||s?.state===state)&&(!verdict||(s?.verdict??'none')===verdict)&&[c.id,c.title,c.steps,c.module].join(' ').toLowerCase().includes(query.trim().toLowerCase())})
  function select(label:string,value:string,set:(v:string)=>void,choices:Record<string,string>){return <select aria-label={label+'筛选'} value={value} onChange={e=>{set(e.target.value);setLimit(20)}}><option value="">全部{label}</option>{Object.entries(choices).map(([key,v])=><option value={key} key={key}>{v}</option>)}</select>}
  return <div className="poc-case-list">
    {coverage?<><Rates data={coverage}/><p className="case-muted">全部 {coverage.total} · 已覆盖 {coverage.covered} · 通过 {coverage.passed??'—'} · 未通过 {coverage.failed??'—'} · 仅测量 {coverage.measured??'—'} · 不适用 {coverage.excluded??0}。覆盖不等于达标；仅测量不参与通过率。最近状态与有效验收分开显示。</p>
      {!!coverage.byModule?.length&&<details className="case-modules"><summary>模块进度 · {coverage.byModule.length} 个模块</summary>{coverage.byModule.map(m=><button key={m.module} onClick={()=>{setModule(m.module);setLimit(20)}}><span>{m.module}</span><progress value={m.covered} max={m.applicable||m.total||1}/><span>{m.covered}/{m.applicable??m.total}</span></button>)}</details>}</>:<p>共 {catalog.cases.length} 条用例 · 尚无当前范围的统计</p>}
    <input className="case-search" type="search" aria-label="搜索用例" placeholder="搜索编号、名称、模块或测试步骤" value={query} onChange={e=>{setQuery(e.target.value);setLimit(20)}}/>
    <div className="poc-filters">{select('模块',module,setModule,Object.fromEntries(catalog.cases.map(c=>[moduleName(c),moduleName(c)])))}{coverage?.rows&&<>{select('能力',capability,setCapability,capabilities)}{select('状态',state,setState,states)}{select('结果',verdict,setVerdict,{...verdicts,none:'待判定'})}</>}{coverage&&<label><input type="checkbox" checked={onlyMissing} onChange={e=>setOnlyMissing(e.target.checked)}/>只看未覆盖</label>}</div>
    <div className="poc-rows">{rows.slice(0,limit).map(c=><Row key={c.id} ctx={ctx} row={c} status={statuses.get(c.id)}/>)}</div>
    {!rows.length&&<p>没有符合条件的用例。</p>}{rows.length>limit&&<button className="secondary-button" onClick={()=>setLimit(limit+20)}>显示更多（{limit} / {rows.length}）</button>}
  </div>
}
