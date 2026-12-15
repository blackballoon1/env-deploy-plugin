import { DraftLaunch } from './DraftLaunch'
import { contextDraft, draftTitles, type DraftContext } from './dialogue-templates'
import { useEffect, useState, useRef } from 'react'
import {CaseOverview,Definition} from './CaseOverview'
import {CapabilityConnections,CapabilityLibrary,type Section,type TestCapability,type Recommendation} from './CapabilityConnections'
import type {CaseStatus,Totals,PerformanceRule,Prefill} from './case-types'

export type Kind = 'accuracy'|'performance'|'stability'|'reliability'|'other'
export interface CaseRow {schema?:'poc-v1'|'poc-v2'|'legacy-v1';id:string;title:string;kind:Kind;module?:string;steps?:string;result?:string;preconditions?:string;expectedResult?:string;executedAt?:string;dataset?:string;scope?:string;threshold?:number|null;performanceRule?:PerformanceRule}
export interface Catalog {name:string;version:string;source:string;cases:CaseRow[];capabilities?:TestCapability[];recommendations?:Recommendation[]}
type CaseEvidence = {id:string;at?:string; runId?:string; status:string; score?:number; samples?:{expected:number;valid:number;correct:number};metrics?:{metric:string;value:number;unit:string}[]}
export interface Coverage extends Totals {modelConfig:string;catalogVersion?:string;coveredIds:string[];byModule?:(Totals & {module:string})[];caseResults?:CaseEvidence[];rows?:CaseStatus[]}
export interface RunCases {catalogVersion:string;name:string;planned:number;covered:number;cases:(CaseRow & {status:string;reason:string;score?:number;metrics?:{metric:string;value:number;unit:string}[]})[]}
const states:Record<string,string>={planned:'等待证据',passed:'达标',failed:'未达标',measured:'已覆盖（仅测量）',unverified:'待核验'}
export const evaluationAnchor = (id:string) => `evaluation-${id}`
export const shortVersion=(version:string)=>version.replace(/([a-f0-9]{10})[a-f0-9]{54}$/,'$1')
export function CaseResults({value}:{value?:RunCases}) {
  if(!value)return <p>此运行未绑定用例清单，不计入覆盖。</p>
  return <details><summary>运行证据 · {value.name} · {shortVersion(value.catalogVersion)} · 计划 {value.planned} 条，已覆盖 {value.covered} 条</summary>{value.cases.length ? <ul>{value.cases.map(c=><li key={c.id}><b>{c.id} · {states[c.status]??c.status}</b> — {c.title}。{c.reason}{typeof c.score==='number' && ` 实测 ${c.score.toFixed(2)}%。`}{c.metrics?.map(m=><small key={m.metric}> · {m.metric}：{m.value} {m.unit}</small>)}</li>)}</ul> : <p>独立评测，没有匹配用例。</p>}</details>
}
interface Props {onPrefill:Prefill;draftContext?:DraftContext;modelLabel:(key:string)=>string;sessionId:string;catalog?:Catalog;pendingCatalog?:Catalog;coverage?:Coverage;configs:string[];config:string;setConfig:(v:string)=>void;onChange:()=>void;onOpenRun?:(id:string)=>boolean}
export function CaseCatalogPanel({sessionId,catalog,pendingCatalog,coverage,configs,config,draftContext,modelLabel,setConfig,onChange,onOpenRun,onPrefill}:Props) {
  const [changedCase,setChangedCase]=useState(''),previewRef=useRef<HTMLDivElement>(null),[section,setSection]=useState<Section>('cases')
  const current=coverage?.modelConfig===(config||'__project__')&&(!coverage.catalogVersion||coverage.catalogVersion===catalog?.version)?coverage:undefined
  const [draft,setDraft]=useState<Catalog>(), [busy,setBusy]=useState(false),[msg,setMsg]=useState(''),[reset,setReset]=useState(false)
  useEffect(()=>{setDraft(pendingCatalog??undefined);setReset(false)},[pendingCatalog?.version,catalog?.version])
  async function call(url:string,init:RequestInit) {const r=await fetch(url,init);const d=await r.json();if(!r.ok)throw Error(d.error||'清单操作失败');return d as Catalog}
  async function preview(file:File) {setMsg('');setChangedCase('');setDraft(undefined);setReset(false);setBusy(true);try{if(!file.name.toLowerCase().endsWith('.xlsx')||file.size>1024*1024)throw Error('请选择不超过 1 MiB 的 .xlsx 文件。');setDraft(await call(`./evaluations?${new URLSearchParams({action:'preview',sessionId,filename:file.name})}`,{method:'POST',headers:{'content-type':'application/octet-stream'},body:file}));setMsg('已解析预览，当前生效清单未改变。')}catch(e){setMsg((e as Error).message)}finally{setBusy(false)}}
  async function activate(version:string){setBusy(true);try{const c=await call('./evaluations',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({sessionId,action:'activate',catalogVersion:version,confirmed:true})});setDraft(undefined);setReset(false);setMsg(`已启用 ${c.name}；后续运行使用此版本。`);onChange()}catch(e){setMsg((e as Error).message)}finally{setBusy(false)}}
  return <section className="surface"><header className="card-header"><h2>POC 离线用例总览</h2></header><div className="eval-form">
    <DraftLaunch sessionId={sessionId} choices={(['cases','association','performance','fixedPrefix'] as const).map(kind=>({title:draftTitles[kind],text:contextDraft(kind,draftContext??{})}))}/>
    {catalog ? <><strong>{catalog.source==='builtin'?'内置示例基线':'项目已启用'}：{catalog.name}</strong>
    <label>模型配置  {configs.length>1?<select value={config} onChange={e=>setConfig(e.target.value)}>{configs.map(c=><option key={c} value={c}>{modelLabel(c)}</option>)}</select>:<output>{modelLabel(config)||'项目级 · 未指定模型'}</output>}</label>
    <nav className="cap-nav" aria-label="POC 用例管理">{([['cases','用例管理'],['links','能力关联'],['library','测试能力库']] as const).map(([key,label])=><button type="button" key={key} aria-pressed={section===key} onClick={()=>setSection(key)}>{label}</button>)}</nav>{section==='cases'?<CaseOverview key={JSON.stringify([catalog.version,config])} catalog={catalog} coverage={current} configs={configs} sessionId={sessionId} onOpenRun={onOpenRun} onChange={onChange} onPrefill={onPrefill} modelLabel={modelLabel} draftContext={draftContext} onDraft={(d,id)=>{setChangedCase(id);setDraft(d);setMsg('已生成规则预览，尚未启用。');onChange();requestAnimationFrame(()=>previewRef.current?.scrollIntoView({block:'nearest'}))}}/>:section==='links'?<CapabilityConnections catalog={catalog} sessionId={sessionId} focus={changedCase} draftContext={draftContext} onCase={id=>{setSection('cases');setChangedCase(id)}} onDraft={(d,ids)=>{setChangedCase(ids[0]??'');setDraft(d);setMsg('已生成精度关联预览，尚未启用。');onChange();requestAnimationFrame(()=>previewRef.current?.scrollIntoView({block:'nearest'}))}}/>:<CapabilityLibrary catalog={catalog} onCase={id=>{setSection('cases');setChangedCase(id)}}/>}</>:<p>正在读取项目清单…</p>}
    <details className="poc-manage"><summary>管理清单</summary><div><a href={`./evaluations?${new URLSearchParams({view:'template',sessionId})}`} download>下载 POC 基线 Excel（七列）</a>{catalog && <small>当前版本：{shortVersion(catalog.version)}</small>}
    <label>导入项目 Excel（仅预览）<input type="file" accept=".xlsx" disabled={busy} onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void preview(f)}}/></label>
    {(catalog?.source==='uploaded'||catalog?.version.startsWith('rules-')) && <div><button disabled={busy} onClick={()=>reset?activate('builtin'):setReset(true)}>{reset?'确认恢复内置基线':'恢复内置基线'}</button>{reset && <button onClick={()=>setReset(false)}>取消</button>}</div>}</div></details>
    {draft && <div ref={previewRef}><h3>待启用：{draft.name} · {shortVersion(draft.version)}</h3><p>共 {draft.cases.length} 条。确认后整份替换当前清单，不合并；历史运行保留当时的版本。</p><PendingRows key={draft.version} draft={draft} focus={changedCase}/><button disabled={busy} className="primary-button" onClick={()=>activate(draft.version)}>确认启用此清单</button> <button disabled={busy} onClick={()=>{setDraft(undefined);setMsg('已收起预览，本项目清单不变。')}}>收起预览</button></div>}
    {msg && <p role="status">{msg}</p>}
  </div></section>
}

function PendingRows({draft,focus}:{draft:Catalog;focus:string}) {
  const [limit,setLimit]=useState(20)
  const ordered=[...draft.cases].sort((a,b)=>Number(b.id===focus)-Number(a.id===focus))
  return <div className="poc-rows">{ordered.slice(0,limit).map(c=><details key={c.id} className="poc-row" open={c.id===focus||undefined}><summary>{c.id} · {c.title}</summary><div className="poc-row-detail"><Definition row={c} preview source={draft.source}/></div></details>)}{ordered.length>limit&&<button className="secondary-button" onClick={()=>setLimit(limit+20)}>显示更多预览</button>}</div>
}
