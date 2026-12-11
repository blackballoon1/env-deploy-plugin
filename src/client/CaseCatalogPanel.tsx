import { DraftLaunch } from './DraftLaunch'
import { acceptanceDraft, type DraftContext } from './dialogue-templates'
import { useEffect, useState } from 'react'

export type Kind = 'accuracy'|'performance'|'stability'|'reliability'|'other'
export interface CaseRow {schema?:'poc-v1'|'poc-v2'|'legacy-v1';id:string;title:string;kind:Kind;module?:string;steps?:string;result?:string;preconditions?:string;expectedResult?:string;executedAt?:string;dataset?:string;scope?:string;threshold?:number|null;performanceRule?:{dataset:string;concurrency:number;numPrompts:number;inputLength:string;metrics:string[];modelConfig?:string;thresholds?:{metric:string;op:string;value:number}[]}}
export interface Catalog {name:string;version:string;source:string;cases:CaseRow[]}
type CaseEvidence = {id:string; runId?:string; status:string; score?:number; samples?:{expected:number;valid:number;correct:number}}
export interface Coverage {modelConfig:string;total:number;covered:number;coveredIds:string[];byModule?:{module:string;total:number;covered:number}[];caseResults?:CaseEvidence[]}
export interface RunCases {catalogVersion:string;name:string;planned:number;covered:number;cases:(CaseRow & {status:string;reason:string;score?:number;metrics?:{metric:string;value:number;unit:string}[]})[]}
const kinds:Record<Kind,string>={accuracy:'精度',performance:'性能',stability:'长稳',reliability:'可靠性',other:'其他'}
const states:Record<string,string>={planned:'等待证据',passed:'达标',failed:'未达标',measured:'已覆盖（仅测量）',unverified:'待核验'}
export const evaluationAnchor = (id:string) => `evaluation-${id}`
function CoverageCell({entry,onOpenRun}:{entry:CaseEvidence;onOpenRun?:(id:string)=>boolean}) {
  const id=entry.runId
  const [showId,setShowId]=useState(false)
  return <>{entry.status==='measured'?states.measured:`已覆盖（${states[entry.status]??entry.status}）`}{typeof entry.score==='number' && ` · ${entry.score.toFixed(2)}%`}{entry.samples && `（${entry.samples.correct}/${entry.samples.valid}），样本 ${entry.samples.valid}/${entry.samples.expected}`}{id && <> · {onOpenRun && <button type="button" className="secondary-button" onClick={()=>{if(!onOpenRun(id))setShowId(true)}}>查看运行</button>} {(!onOpenRun || showId) && <small>运行 ID：{id}{showId && '（不在本会话当前列表）'}</small>}</>}</>
}
export const shortVersion=(version:string)=>version.replace(/([a-f0-9]{10})[a-f0-9]{54}$/,'$1')
const moduleName=(r:CaseRow)=>r.module || kinds[r.kind] || '其他'
export function CaseResults({value}:{value?:RunCases}) {
  if(!value)return <p>此运行未绑定用例清单，不计入覆盖。</p>
  return <details><summary>运行证据 · {value.name} · {shortVersion(value.catalogVersion)} · 计划 {value.planned} 条，已覆盖 {value.covered} 条</summary>{value.cases.length ? <ul>{value.cases.map(c=><li key={c.id}><b>{c.id} · {states[c.status]??c.status}</b> — {c.title}。{c.reason}{typeof c.score==='number' && ` 实测 ${c.score.toFixed(2)}%。`}{c.metrics?.map(m=><small key={m.metric}> · {m.metric}：{m.value} {m.unit}</small>)}</li>)}</ul> : <p>独立评测，没有匹配用例。</p>}</details>
}
const metricUnits:Record<string,string>={request_throughput:'req/s',output_throughput:'token/s',ttft_p50:'ms',ttft_p95:'ms',e2e_p50:'ms',e2e_p95:'ms'}
function Capability({row,source,preview}:{row:CaseRow;source:string;preview:boolean}) {
  if (row.kind!=='performance') return <>—</>
  if (source==='builtin' && row.id==='PERF-001') return <>要求固定输入长度，当前执行器仅支持自然长度</>
  const rule=row.performanceRule
  if (!rule) return <>未提供已确认规则；不自动关联</>
  return <div><strong>{preview?'待确认规则':'已有匹配规则'} · 性能测量</strong><p>{rule.dataset}（{rule.dataset==='textvqa'?'图文':'纯文本'}） · {rule.inputLength==='natural'?'自然输入长度':rule.inputLength} · 并发 {rule.concurrency} · {rule.numPrompts} 个请求 · 模型配置：{rule.modelConfig??'不限'}</p><p>指标：{rule.metrics?.map(m=>`${m} (${metricUnits[m]??'未知单位'})`).join('、') || '未提供'}</p><p>阈值：{rule.thresholds?.length?rule.thresholds.map(t=>`${t.metric} ${t.op} ${t.value} ${metricUnits[t.metric]??'未知单位'}`).join('；'):'未设，仅测量'}</p></div>
}
function List({catalog,coverage,preview=false,onOpenRun,acceptance}:{acceptance?:(row:CaseRow)=>React.ReactNode;catalog:Catalog;coverage?:Coverage;preview?:boolean;onOpenRun?:(id:string)=>boolean}) {
  const [selected,setSelected]=useState(''), [onlyMissing,setOnlyMissing]=useState(false), [limit,setLimit]=useState(20)
  const evidence=new Map(coverage?.caseResults?.map(entry=>[entry.id,entry]))
  const seen=new Set(coverage?.coveredIds??[])
  const covered=(id:string)=>seen.has(id)||evidence.has(id)
  const modules=[...new Set(catalog.cases.map(moduleName))]
  const rows=catalog.cases.filter(c=>(!selected||moduleName(c)===selected)&&(!coverage||!onlyMissing||!covered(c.id)))
  return <div className="poc-case-list">
    {!preview && <div className="poc-count"><strong>{coverage ? <>已覆盖 {coverage.covered} / {coverage.total}</> : <>共 {catalog.cases.length} 条用例</>}</strong>{coverage && coverage.total>0 && <progress aria-label="用例覆盖进度" value={coverage.covered} max={coverage.total}/>}<small>{coverage?'覆盖不等于达标':'覆盖尚未统计'}</small></div>}
    <div className="poc-filters"><select aria-label="模块筛选" value={selected} onChange={e=>{setSelected(e.target.value);setLimit(20)}}><option value="">全部模块</option>{modules.map(m=><option key={m}>{m}</option>)}</select>{coverage && <label><input type="checkbox" checked={onlyMissing} onChange={e=>{setOnlyMissing(e.target.checked);setLimit(20)}}/> 只看未覆盖</label>}</div>
    <div className="poc-rows">{rows.slice(0,limit).map(c=>{const ev=evidence.get(c.id);return <details key={c.id} className="poc-row"><summary><span>{c.title}</span>{!preview && coverage && <small>{ev ? states[ev.status]??ev.status : covered(c.id)?'已覆盖':'未覆盖'}</small>}</summary>
      <div className="poc-row-detail"><small>{c.id} · {moduleName(c)}</small>
      {c.schema==='poc-v2' ? <>
        <p><b>预置条件</b>{c.preconditions || '—'}</p><p><b>测试步骤</b>{c.steps || '—'}</p>
        <p><b>预期结果</b>{c.expectedResult || '—'}</p><p><b>测试结果（原表）</b>{c.result || '—'}</p>
        <p><b>执行时间（原表）</b>{c.executedAt || '—'}</p>
      </> : <>{c.steps && <p><b>操作步骤</b>{c.steps}</p>}{c.result && <p><b>原表结果</b>{c.result}</p>}</>}
      {c.dataset && <p><b>数据集</b>{c.dataset}</p>}{c.scope && <p><b>范围</b>{c.scope}</p>}{c.threshold!=null && <p><b>精度阈值</b>≥ {c.threshold}%</p>}
      {c.kind==='performance' && <Capability row={c} source={catalog.source} preview={preview}/>}
      {!preview && catalog.source==='uploaded' && (c.schema==='poc-v1' || c.schema==='poc-v2') && c.kind==='performance' && acceptance?.(c)}
      {ev && <div><CoverageCell entry={ev} onOpenRun={onOpenRun}/></div>}</div></details>})}</div>
    {!rows.length && <p>{catalog.cases.length?'当前筛选下没有用例。':'清单暂无用例。'}</p>}
    {rows.length>limit && <button type="button" className="secondary-button" onClick={()=>setLimit(limit+20)}>显示更多（{limit} / {rows.length}）</button>}
  </div>
}
interface Props {draftContext?:DraftContext;modelLabel:(key:string)=>string;sessionId:string;catalog?:Catalog;pendingCatalog?:Catalog;coverage?:Coverage;configs:string[];config:string;setConfig:(v:string)=>void;onChange:()=>void;onOpenRun?:(id:string)=>boolean}
export function CaseCatalogPanel({sessionId,catalog,pendingCatalog,coverage,configs,config,draftContext,modelLabel,setConfig,onChange,onOpenRun}:Props) {
  const [draft,setDraft]=useState<Catalog>(), [busy,setBusy]=useState(false),[msg,setMsg]=useState(''),[reset,setReset]=useState(false)
  useEffect(()=>{setDraft(pendingCatalog??undefined);setReset(false)},[pendingCatalog?.version,catalog?.version])
  async function call(url:string,init:RequestInit) {const r=await fetch(url,init);const d=await r.json();if(!r.ok)throw Error(d.error||'清单操作失败');return d as Catalog}
  async function preview(file:File) {setMsg('');setDraft(undefined);setReset(false);setBusy(true);try{if(!file.name.toLowerCase().endsWith('.xlsx')||file.size>1024*1024)throw Error('请选择不超过 1 MiB 的 .xlsx 文件。');setDraft(await call(`./evaluations?${new URLSearchParams({action:'preview',sessionId,filename:file.name})}`,{method:'POST',headers:{'content-type':'application/octet-stream'},body:file}));setMsg('已解析预览，当前生效清单未改变。')}catch(e){setMsg((e as Error).message)}finally{setBusy(false)}}
  async function activate(version:string){setBusy(true);try{const c=await call('./evaluations',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({sessionId,action:'activate',catalogVersion:version,confirmed:true})});setDraft(undefined);setReset(false);setMsg(`已启用 ${c.name}；后续运行使用此版本。`);onChange()}catch(e){setMsg((e as Error).message)}finally{setBusy(false)}}
  return <section className="surface"><header className="card-header"><h2>POC 离线用例总览</h2></header><div className="eval-form">
    {catalog ? <><strong>{catalog.source==='builtin'?'内置示例基线':'项目已启用'}：{catalog.name}</strong>
    <label>模型配置  {configs.length>1?<select value={config} onChange={e=>setConfig(e.target.value)}>{configs.map(c=><option key={c} value={c}>{modelLabel(c)}</option>)}</select>:<output>{modelLabel(config)||'尚未选择'}</output>}</label>
    <List key={catalog.version} catalog={catalog} acceptance={row=><DraftLaunch sessionId={sessionId} choices={[{title:'生成验收对话',text:acceptanceDraft(row,draftContext??{},row.performanceRule?.modelConfig?modelLabel(row.performanceRule.modelConfig):undefined)}]}/>} onOpenRun={onOpenRun} coverage={coverage?.modelConfig===config && config?coverage:undefined}/></>:<p>正在读取项目清单…</p>}
    <details className="poc-manage"><summary>管理清单</summary><div><a href={`./evaluations?${new URLSearchParams({view:'template',sessionId})}`} download>下载 POC 基线 Excel（七列）</a>{catalog && <small>当前版本：{shortVersion(catalog.version)}</small>}
    <label>导入项目 Excel（仅预览）<input type="file" accept=".xlsx" disabled={busy} onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void preview(f)}}/></label>
    {catalog?.source==='uploaded' && <div><button disabled={busy} onClick={()=>reset?activate('builtin'):setReset(true)}>{reset?'确认恢复内置基线':'恢复内置基线'}</button>{reset && <button onClick={()=>setReset(false)}>取消</button>}</div>}</div></details>
    {draft && <div><h3>待启用：{draft.name} · {shortVersion(draft.version)}</h3><p>共 {draft.cases.length} 条。确认后整份替换当前清单，不合并；历史运行保留当时的版本。</p><List key={draft.version} catalog={draft} preview/><button disabled={busy} className="primary-button" onClick={()=>activate(draft.version)}>确认启用此清单</button> <button disabled={busy} onClick={()=>{setDraft(undefined);setMsg('已收起预览，本项目清单不变。')}}>收起预览</button></div>}
    {msg && <p role="status">{msg}</p>}
  </div></section>
}
