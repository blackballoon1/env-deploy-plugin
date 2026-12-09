import { DraftLaunch } from './DraftLaunch'
import { acceptanceDraft, type DraftContext } from './dialogue-templates'
import { useEffect, useState } from 'react'

export type Kind = 'accuracy'|'performance'|'stability'|'reliability'|'other'
export interface CaseRow {schema?:'poc-v1'|'legacy-v1';id:string;title:string;kind:Kind;module?:string;steps?:string;result?:string;dataset?:string;scope?:string;threshold?:number|null;performanceRule?:{dataset:string;concurrency:number;numPrompts:number;inputLength:string;metrics:string[];modelConfig?:string;thresholds?:{metric:string;op:string;value:number}[]}}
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
  const [selected,setSelected]=useState(''),[limit,setLimit]=useState(50)
  const evidence=new Map(coverage?.caseResults?.map(entry=>[entry.id,entry]))
  const seen=new Set(coverage?.coveredIds??[]), counts=new Map<string,{module:string;total:number;covered:number}>()
  for(const row of catalog.cases){const module=moduleName(row), count=counts.get(module)??{module,total:0,covered:0};count.total++;if(seen.has(row.id))count.covered++;counts.set(module,count)}
  const modules=Array.from(counts.values()), moduleCounts=coverage?.byModule??modules, rows=catalog.cases.filter(row=>!selected || moduleName(row)===selected)
  const legacy=catalog.cases.length>0 && catalog.cases.every(c=>c.schema==='legacy-v1' || (!c.schema && c.steps===undefined && c.result===undefined))
  return <div className="poc-case-list">
    {legacy && <p>历史六列清单：保留原有的数据集、范围和精度阈值；不将它们转换为操作步骤或原表结果。</p>}
    <label>模块筛选 <select value={selected} onChange={e=>{setSelected(e.target.value);setLimit(50)}}><option value="">全部模块（{catalog.cases.length}）</option>{modules.map(c=><option key={c.module} value={c.module}>{c.module}（{c.total}）</option>)}</select></label>
    {!preview && <div className="poc-summary"><strong>POC 总覆盖：{coverage?`${coverage.covered} / ${coverage.total}`:`— / ${catalog.cases.length}`}</strong><ul aria-label="分模块覆盖">{moduleCounts.map(c=><li key={c.module}>{c.module}：{coverage?c.covered:'—'} / {c.total}</li>)}</ul></div>}
    <div className="case-table-scroll"><table><thead><tr>{(legacy?['编号','模块','事项','数据集','范围','精度阈值','性能匹配能力','覆盖状态']:['编号','模块','事项','操作步骤','结果（原表）','性能匹配能力','覆盖状态']).map(h=><th scope="col" key={h}>{h}</th>)}</tr></thead><tbody>{rows.slice(0,limit).map(c=><tr key={c.id}><td>{c.id}</td><td>{moduleName(c)}</td><td>{c.title}</td>{legacy?<><td>{c.dataset||'—'}</td><td>{c.scope??'—'}</td><td>{c.threshold==null?'—':`≥ ${c.threshold}%`}</td></>:<><td>{c.steps||'—'}</td><td>{c.result||'—'}</td></>}<td><Capability row={c} source={catalog.source} preview={preview}/>{!preview && catalog.source==='uploaded' && c.schema==='poc-v1' && c.kind==='performance' && acceptance?.(c)}</td><td>{preview?'仅预览':!coverage?'未统计':evidence.has(c.id)?<CoverageCell entry={evidence.get(c.id)!} onOpenRun={onOpenRun}/>:seen.has(c.id)?'已覆盖':'未覆盖'}</td></tr>)}</tbody></table></div>
    {rows.length>limit && <button type="button" onClick={()=>setLimit(limit+50)}>显示更多（已显示 {limit} / {rows.length} 条）</button>}
  </div>
}
interface Props {draftContext?:DraftContext;modelLabel:(key:string)=>string;sessionId:string;catalog?:Catalog;pendingCatalog?:Catalog;coverage?:Coverage;configs:string[];config:string;setConfig:(v:string)=>void;onChange:()=>void;onOpenRun?:(id:string)=>boolean}
export function CaseCatalogPanel({sessionId,catalog,pendingCatalog,coverage,configs,config,draftContext,modelLabel,setConfig,onChange,onOpenRun}:Props) {
  const [draft,setDraft]=useState<Catalog>(), [busy,setBusy]=useState(false),[msg,setMsg]=useState(''),[reset,setReset]=useState(false)
  useEffect(()=>{setDraft(pendingCatalog??undefined);setReset(false)},[pendingCatalog?.version,catalog?.version])
  async function call(url:string,init:RequestInit) {const r=await fetch(url,init);const d=await r.json();if(!r.ok)throw Error(d.error||'清单操作失败');return d as Catalog}
  async function preview(file:File) {setMsg('');setDraft(undefined);setReset(false);setBusy(true);try{if(!file.name.toLowerCase().endsWith('.xlsx')||file.size>1024*1024)throw Error('请选择不超过 1 MiB 的 .xlsx 文件。');setDraft(await call(`./evaluations?${new URLSearchParams({action:'preview',sessionId,filename:file.name})}`,{method:'POST',headers:{'content-type':'application/octet-stream'},body:file}));setMsg('已解析预览，当前生效清单未改变。')}catch(e){setMsg((e as Error).message)}finally{setBusy(false)}}
  async function activate(version:string){setBusy(true);try{const c=await call('./evaluations',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({sessionId,action:'activate',catalogVersion:version,confirmed:true})});setDraft(undefined);setReset(false);setMsg(`已启用 ${c.name}；后续运行使用此版本。`);onChange()}catch(e){setMsg((e as Error).message)}finally{setBusy(false)}}
  return <section className="surface"><header className="card-header"><h2>POC 离线用例总览</h2><a href={`./evaluations?${new URLSearchParams({view:'template',sessionId})}`} download>下载 POC 基线 Excel</a></header><div className="eval-form">
    <p>这里管理整个项目的测试用例，不需要 SSH 评测机。原表「结果」只作展示；覆盖只来自已核验的运行证据，不代表通过。</p><p>五列项目表不会仅凭事项或结果自动匹配精度任务。如需绑定，请在对话中指定精度用例编号、GSM8K 标准全量和独立阈值，核对本次执行计划。</p><p>要关联性能用例，请在对话中指定用例编号和负载、指标及阈值，先预览结构化规则，再确认启用；生效前不会自动关联。</p>
    {catalog ? <><strong>{catalog.source==='builtin'?'内置示例基线':'项目已启用'}：{catalog.name} · {shortVersion(catalog.version)}</strong>
    <label>覆盖统计的模型配置 {configs.length>1?<select value={config} onChange={e=>setConfig(e.target.value)}>{configs.map(c=><option key={c} value={c}>{modelLabel(c)}</option>)}</select>:<output>{modelLabel(config)||'暂无配置；仍可查看、导入或切换清单。'}</output>}</label>
    <List key={catalog.version} catalog={catalog} acceptance={row=><DraftLaunch sessionId={sessionId} choices={[{title:'生成验收对话',text:acceptanceDraft(row,draftContext??{},row.performanceRule?.modelConfig?modelLabel(row.performanceRule.modelConfig):undefined)}]}/>} onOpenRun={onOpenRun} coverage={coverage?.modelConfig===config && config?coverage:undefined}/></>:<p>正在读取项目清单…</p>}
    <label>导入项目 Excel（仅预览）<input type="file" accept=".xlsx" disabled={busy} onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void preview(f)}}/></label>
    {draft && <div><h3>待启用：{draft.name} · {shortVersion(draft.version)}</h3><p>共 {draft.cases.length} 条。确认后整份替换当前清单，不合并；历史运行保留当时的版本。</p><List key={draft.version} catalog={draft} preview/><button disabled={busy} className="primary-button" onClick={()=>activate(draft.version)}>确认启用此清单</button> <button disabled={busy} onClick={()=>{setDraft(undefined);setMsg('已收起预览，本项目清单不变。')}}>收起预览</button></div>}
    {catalog?.source==='uploaded' && <div><button disabled={busy} onClick={()=>reset?activate('builtin'):setReset(true)}>{reset?'确认恢复内置基线':'恢复内置基线'}</button>{reset && <button onClick={()=>setReset(false)}>取消</button>}</div>}{msg && <p role="status">{msg}</p>}
  </div></section>
}
