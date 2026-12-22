import {useState} from 'react'
import {workbenchFetch} from './workbench-fetch'
import {BookOpenCheck, ClipboardList, Link2} from 'lucide-react'
import type {Catalog,CaseRow} from './CaseCatalogPanel'
import {Definition} from './CaseOverview'
import {contextDraft,type DraftContext} from './dialogue-templates'
import {DraftLaunch} from './DraftLaunch'
import './capability-connections.css'

export interface TestCapability {
  id:string; name:string; kind:'accuracy'|'performance'; dataset?:string
  executable:boolean; verifiable:boolean; linkedIds:string[]
}
export interface Recommendation {
  caseId:string; capabilityId?:string; lockedDataset?:string; status:'linked'|'suggested'|'review'|'partial'|'manual'; reason:string; canBindAccuracy:boolean
}
const statusText={linked:'已关联',suggested:'推荐关联',review:'待确认',partial:'部分匹配',manual:'暂无完整能力'}
function recommendationReason(item:Recommendation){if(item.status==='review'&&item.capabilityId?.startsWith('accuracy.aime'))return `疑似拼写/年份识别为 ${item.lockedDataset==='aime2024'?'AIME 2024':'AIME 2026'}，请人工确认年份、全量范围和其它步骤。` ;return item.reason}
const sections={cases:{title:'用例管理',icon:ClipboardList},links:{title:'能力关联',icon:Link2},library:{title:'测试能力库',icon:BookOpenCheck}}
export type Section=keyof typeof sections
export function CapabilityNav({current,onSelect}:{current:Section;onSelect:(v:Section)=>void}) {
  return <nav className="cap-nav" aria-label="用例管理视图">{(Object.keys(sections) as Section[]).map(k=>{
    const {title,icon:Icon}=sections[k]
    return <button type="button" key={k} aria-pressed={k===current} onClick={()=>onSelect(k)}><Icon size={15} aria-hidden="true"/>{title}</button>
  })}</nav>
}
export function CapabilityStatus({value}:{value:TestCapability}){
  return <div className="cap-flags"><span data-ok={value.executable}>{value.executable?'可执行':'当前不可执行'}</span><span data-ok={value.verifiable}>{value.verifiable?'可自动核验':'暂不自动核验'}</span></div>
}
export function RecommendationBadge({item,catalog}:{item:Recommendation;catalog:Catalog}) {
  const cap=catalog.capabilities?.find(c=>c.id===item.capabilityId)
  return <span className="cap-suggestion"><span className="cap-status" data-status={item.status}>{statusText[item.status]}</span>{cap&&<span>{cap.name}</span>}</span>
}
export function RecommendationCounts({catalog}:{catalog:Catalog}) {
  const items=catalog.recommendations
  if(!items?.length)return null
  return <div className="cap-counts" aria-label="能力匹配概况">{(Object.keys(statusText) as Recommendation['status'][]).map(status=>{
    const n=items.filter(item=>item.status===status).length
    return n>0?<span key={status} className="cap-status" data-status={status}>{statusText[status]} {n}</span>:null
  })}</div>
}
export function CapabilityLibrary({catalog,onCase}:{catalog:Catalog;onCase:(id:string)=>void}) {
  const [filter,setFilter]=useState('')
  const rows=(catalog.capabilities??[]).filter(c=>!filter||c.kind===filter)
  const titles=new Map(catalog.cases.map(c=>[c.id,c.title]))
  return <div className="cap-grid"><p className="case-muted">执行能力表示插件已接入该测试，不代表评测环境已就绪。自动核验需要完整运行证据。</p>
    <select aria-label="测试能力类型" value={filter} onChange={e=>setFilter(e.target.value)}><option value="">全部测试能力</option><option value="accuracy">精度</option><option value="performance">性能</option></select>
    {rows.map(c=><div className="cap-item" key={c.id}><div className="cap-top"><strong>{c.name}</strong><small>已关联 {c.linkedIds.length} 条</small></div><CapabilityStatus value={c}/>
      {c.linkedIds.map(id=><button key={id} className="cap-link" type="button" onClick={()=>onCase(id)}>{id} · {titles.get(id)??'查看用例'}</button>)}
    </div>)}{!rows.length&&<p>没有可显示的能力。</p>}
  </div>
}

type Choice={dataset:string;acceptance:'measure'|'threshold'|'';threshold:string;confirmed:boolean}
const emptyChoice:Choice={dataset:'',acceptance:'',threshold:'',confirmed:false}
const MAX_BATCH=50
function defaults(row:CaseRow,cap?:TestCapability):Choice {
  const linked=row.kind==='accuracy'&&row.scope==='full'&&!!row.dataset
  return {dataset:linked?row.dataset!:cap?.kind==='accuracy'?cap.dataset??'':'',acceptance:linked?(row.threshold==null?'measure':'threshold'):'',threshold:linked&&row.threshold!=null?String(row.threshold):'',confirmed:false}
}
function valid(c:Choice){return c.dataset&&c.confirmed&&(c.acceptance==='measure'||(c.acceptance==='threshold'&&c.threshold.trim()!==''&&Number.isFinite(+c.threshold)&&+c.threshold>=0&&+c.threshold<=100))}
export function CapabilityConnections({catalog,sessionId,onDraft,onCase,focus,draftContext}:{catalog:Catalog;sessionId:string;onDraft:(d:Catalog,ids:string[])=>void;onCase:(id:string)=>void;focus?:string;draftContext?:DraftContext}) {
  const [choices,setChoices]=useState(new Map<string,Choice>())
  const [filter,setFilter]=useState(''),[query,setQuery]=useState(''),[limit,setLimit]=useState(20)
  const [busy,setBusy]=useState(false),[error,setError]=useState('')
  const byId=new Map(catalog.cases.map(c=>[c.id,c]))
  const capabilities=catalog.capabilities??[], accuracy=capabilities.filter(c=>c.kind==='accuracy'&&c.dataset)
  const items=catalog.recommendations??[]
  const rows=items.filter(item=>{
    const c=byId.get(item.caseId)
    return c&&(!filter||filter===item.status)&&`${c.id} ${c.title} ${c.module??''}`.toLowerCase().includes(query.trim().toLowerCase())
  }).sort((a,b)=>Number(b.caseId===focus)-Number(a.caseId===focus))
  const selected=items.filter(item=>choices.get(item.caseId)?.confirmed)
  const ready=selected.length>0&&selected.length<=MAX_BATCH&&selected.every(item=>item.canBindAccuracy&&(!item.lockedDataset||item.lockedDataset===choices.get(item.caseId)?.dataset)&&valid(choices.get(item.caseId)!)&&accuracy.some(c=>c.dataset===choices.get(item.caseId)?.dataset))
  async function preview(){
    if(!ready||busy)return
    const accuracyRules=selected.map(({caseId})=>{
      const v=choices.get(caseId)!
      return {caseId,dataset:v.dataset,scope:'full',threshold:v.acceptance==='measure'?null:Number(v.threshold)}
    })
    setBusy(true);setError('')
    try {
      const response=await workbenchFetch('./evaluations',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'accuracy_rules_preview',sessionId,catalogVersion:catalog.version,accuracyRules})})
      const data=await response.json()
      if(!response.ok)throw Error(data?.error||'精度关联预览失败。')
      if(!data?.version||!Array.isArray(data.cases)||!accuracyRules.every(r=>data.cases.some((c:CaseRow)=>c.id===r.caseId&&c.kind==='accuracy'&&c.dataset===r.dataset&&c.scope===r.scope&&c.threshold===r.threshold)))throw Error('预览未完整返回所选关联，请刷新后核对。')
      onDraft(data,accuracyRules.map(r=>r.caseId))
    }catch(e){setError(e instanceof Error?e.message:'无法读取预览，请刷新后核对。')}finally{setBusy(false)}
  }
  return <div className="cap-grid"><RecommendationCounts catalog={catalog}/>
    <p className="case-muted">逐条核对原文、年份与验收要求。勾选只代表已核对，不会启用规则或发送推理请求。组合步骤请保留为人工核验。</p>
    <DraftLaunch sessionId={sessionId} choices={[{title:'请 Agent 分析关联',text:contextDraft('association',draftContext??{})}]}/>
    <div className="case-fields"><input className="case-search" aria-label="搜索待关联用例" placeholder="搜索编号、名称或模块" value={query} onChange={e=>{setQuery(e.target.value);setLimit(20)}}/><select aria-label="匹配情况" value={filter} onChange={e=>{setFilter(e.target.value);setLimit(20)}}><option value="">全部匹配情况</option>{Object.entries(statusText).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></div>
    {rows.slice(0,limit).map(item=>{
      const id=item.caseId, row=byId.get(id)!, suggested=capabilities.find(c=>c.id===item.capabilityId)
      const bind=item.canBindAccuracy&&catalog.source==='uploaded'&&(row.kind==='accuracy'||row.kind==='other')&&(row.schema==='poc-v1'||row.schema==='poc-v2')
      const value=choices.get(id)??(bind?defaults(row,suggested):emptyChoice), chosen=accuracy.find(c=>c.dataset===value.dataset)
      const update=(patch:Partial<Choice>)=>{setChoices(prev=>new Map(prev).set(id,{...value,confirmed:false,...patch}));setError('')}
      const canAdjustPerf=row.kind==='performance'||row.kind==='other'&&catalog.source==='uploaded'
      return <div key={id} className="cap-item" data-case={id} data-checked={value.confirmed}>
        <strong><span className="case-id">{id}</span>{row.title}</strong><RecommendationBadge item={item} catalog={catalog}/><p>{recommendationReason(item)}</p>
        {suggested&&!bind&&<CapabilityStatus value={suggested}/>}
        <details><summary>核对原始要求</summary><div className="poc-row-detail"><Definition row={row} source={catalog.source}/></div></details>
        {bind&&<fieldset disabled={busy} className="cap-fields"><legend>全量精度关联</legend>
          <div className="case-fields"><label>数据集<select aria-label={`${id} 数据集`} value={value.dataset} onChange={e=>update({dataset:e.target.value,acceptance:'',threshold:''})}><option value="">手动选择数据集</option>{accuracy.map(c=><option key={c.id} value={c.dataset} disabled={!!item.lockedDataset&&item.lockedDataset!==c.dataset}>{c.name}</option>)}</select></label>
          <label>验收方式<select aria-label={`${id} 验收方式`} value={value.acceptance} onChange={e=>update({acceptance:e.target.value as Choice['acceptance'],threshold:''})}><option value="">请选择</option><option value="measure">仅测量</option><option value="threshold">准确率达标</option></select></label>
          {value.acceptance==='threshold'&&<label>准确率 ≥（%）<input type="number" aria-label={`${id} 精度阈值`} min={0} max={100} step="any" value={value.threshold} onChange={e=>update({threshold:e.target.value})}/></label>}</div>
          {chosen&&<><CapabilityStatus value={chosen}/>{!chosen.verifiable&&<p>可登记关联，但不会据此自动覆盖；请另行核验结果。</p>}</>}
          <label className="cap-confirm"><input type="checkbox" aria-label={`${id} 确认全量`} checked={value.confirmed} disabled={!chosen||!valid({...value,confirmed:true})||(!value.confirmed&&selected.length>=MAX_BATCH)} onChange={e=>update({confirmed:e.target.checked})}/>已核对原文和年份，确认仅需{chosen?.name??'所选数据集'}全量精度，加入本批</label>
        </fieldset>}
        <button type="button" className="cap-link" onClick={()=>onCase(id)}>{canAdjustPerf?'查看用例 / 配置性能规则':'查看用例与执行记录'}</button>
      </div>
    })}
    {!rows.length&&<p>没有符合条件的关联建议。</p>}
    {rows.length>limit&&<button className="secondary-button" type="button" onClick={()=>setLimit(n=>n+20)}>显示更多（{limit} / {rows.length}）</button>}
    {items.some(c=>c.canBindAccuracy)&&<div className="cap-batch"><small>已核对 {selected.length} / {MAX_BATCH} 条（含筛选外）</small><button type="button" className="primary-button" aria-label="预览精度关联" data-testid="preview-accuracy-links" disabled={!ready||busy} onClick={preview}>{busy?'正在预览…':'预览精度关联'}</button></div>}
    {error&&<p role="alert" className="eval-error">{error}</p>}
  </div>
}
