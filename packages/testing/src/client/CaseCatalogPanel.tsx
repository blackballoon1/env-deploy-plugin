import {CaseList,moduleName,type CaseMemory} from './CaseList'
import {MappingSummary,WorkbookMapping,type ImportInfo} from './WorkbookMapping'
import {DraftLaunch} from './DraftLaunch'
import {CatalogPlan,type PlanInspection} from './CatalogPlan'
import {contextDraft,type DraftContext} from './dialogue-templates'
import {useEffect,useState,useRef,useId} from 'react'
import {workbenchFetch} from './workbench-fetch'
import {CaseOverview,Definition,Rates} from './CaseOverview'
import {CapabilityConnections,CapabilityLibrary,type Section,type TestCapability,type Recommendation} from './CapabilityConnections'
import type {CaseStatus,Totals,PerformanceRule,Prefill} from './case-types'
import {ChevronDown,ClipboardList,Download,FileUp,Ellipsis,ListChecks,Network,Sparkles} from 'lucide-react'
export type Kind='accuracy'|'performance'|'stability'|'reliability'|'other'
export interface CaseRow {schema?:'poc-v1'|'poc-v2'|'legacy-v1';id:string;title:string;kind:Kind;module?:string;steps?:string;result?:string;preconditions?:string;expectedResult?:string;executedAt?:string;dataset?:string;scope?:string;threshold?:number|null;performanceRule?:PerformanceRule}
export interface Catalog {importInfo?:ImportInfo;name:string;version:string;source:string;cases:CaseRow[];capabilities?:TestCapability[];recommendations?:Recommendation[]}
type CaseEvidence={id:string;at?:string;runId?:string;status:string;score?:number;samples?:{expected:number;valid:number;correct:number};metrics?:{metric:string;value:number;unit:string}[]}
export interface Coverage extends Totals {modelConfig:string;catalogVersion?:string;coveredIds:string[];byModule?:(Totals&{module:string})[];caseResults?:CaseEvidence[];rows?:CaseStatus[]}
export interface RunCases {catalogVersion:string;name:string;planned:number;covered:number;cases:(CaseRow&{status:string;reason:string;score?:number;metrics?:{metric:string;value:number;unit:string}[]})[]}
const states:Record<string,string>={planned:'等待证据',passed:'达标',failed:'未达标',measured:'已覆盖（仅测量）',unverified:'待核验'}
export const evaluationAnchor=(id:string)=>`evaluation-${id}`
export const shortVersion=(version:string)=>version.replace(/([a-f0-9]{10})[a-f0-9]{54}$/,'$1')
export function CaseResults({value}:{value?:RunCases}){if(!value)return <p>此运行未绑定用例清单，不计入覆盖。</p>;return <details><summary>运行证据 · {value.name} · {shortVersion(value.catalogVersion)} · 计划 {value.planned} 条，已覆盖 {value.covered} 条</summary>{value.cases.length?<ul>{value.cases.map(c=><li key={c.id}><b>{c.id} · {states[c.status]??c.status}</b> — {c.title}。{c.reason}{typeof c.score==='number'&&` 实测 ${c.score.toFixed(2)}%。`}{c.metrics?.map(m=><small key={m.metric}> · {m.metric}：{m.value} {m.unit}</small>)}</li>)}</ul>:<p>独立评测，没有匹配用例。</p>}</details>}
interface Props {memory?:CaseMemory;returnId?:string;onPrefill:Prefill;draftContext?:DraftContext;modelLabel:(key:string)=>string;sessionId:string;catalog?:Catalog;pendingCatalog?:Catalog;coverage?:Coverage;configs:string[];config:string;setConfig:(v:string)=>void;onChange:()=>void;onOpenRun?:(id:string)=>boolean}
export function CaseCatalogPanel({inspection,memory,returnId,sessionId,catalog,pendingCatalog,coverage,configs,config,draftContext,modelLabel,setConfig,onChange,onOpenRun,onPrefill,onBatch,onMatrix}:Props&{inspection?:PlanInspection;onMatrix?:(loads:import('./accuracy-queue').MixedLoad[])=>void;onBatch?:(datasets:string[])=>void}){
 const [changedCase,setChangedCase]=useState(returnId??''),previewRef=useRef<HTMLDivElement>(null),[section,setSection]=useState<Section>('cases')
 const [draft,setDraft]=useState<Catalog>(),[busy,setBusy]=useState(false),[msg,setMsg]=useState(''),[reset,setReset]=useState(false)
 const local=useRef<CaseMemory>(new Map())
 const analysisId=useId()
 const scope=JSON.stringify([sessionId,catalog?.version,config])
 const exportScope=useRef(scope)
 exportScope.current=scope
 async function exportCopy(){
   if(!catalog||!config||busy)return
   setBusy(true);setMsg('正在生成原表副本…')
   try{
     const response=await workbenchFetch('./evaluations',{method:'POST',headers:{'content-type':'application/json'},
       body:JSON.stringify({action:'export_results',sessionId,catalogVersion:catalog.version,modelConfig:config})})
     if(!response.ok)throw Error((await response.json()).error||'导出失败')
     if(!response.headers.get('content-type')?.includes('spreadsheetml.sheet'))throw Error('未收到 Excel 文件')
     const blob=await response.blob()
     if(exportScope.current!==scope)throw Error('统计范围已变化，请重新导出。')
     const url=URL.createObjectURL(blob)
     try{
       const a=document.createElement('a')
       a.href=url;a.download=`POC-回填-${config.replace(/[^a-z0-9_-]/gi,'_')}-${new Date().toISOString().slice(0,10)}.xlsx`
       a.click();setMsg('已请求下载原表副本，请核对保存结果。')
     }finally{window.setTimeout(()=>URL.revokeObjectURL(url),30000)}
   }catch(e){setMsg(e instanceof Error?e.message:'原表副本生成失败。')}
   finally{setBusy(false)}
 }
 const [mapping,setMapping]=useState<ImportInfo>()
 const upload=useRef<{file:File;sessionId:string;version?:string}|undefined>(undefined)
 const [review,setReview]=useState(false)
 const current=coverage?.modelConfig===(config||'__project__')&&(!coverage.catalogVersion||coverage.catalogVersion===catalog?.version)?coverage:undefined
 useEffect(()=>{setDraft(pendingCatalog??undefined);if(!pendingCatalog)setReview(false);setReset(false)},[pendingCatalog?.version,catalog?.version])
 async function call(url:string,init:RequestInit){const r=await workbenchFetch(url,init),text=await r.text();let data:any;try{data=JSON.parse(text)}catch{throw Error(`清单接口未返回有效 JSON（HTTP ${r.status}）。`)}if(!r.ok)throw Error(data?.error||`清单操作失败（HTTP ${r.status}）`);return data}
 async function preview(file:File,indices?:number[]){
   setMsg('');setChangedCase('');setReset(false);setBusy(true)
   if(!indices){setReview(false);setDraft(undefined);setMapping(undefined);upload.current={file,sessionId}}
   try{
     if(!file.name.toLowerCase().endsWith('.xlsx')||file.size>10*1024*1024)throw Error('请选择不超过 10 MiB 的 .xlsx 文件。')
     const params=new URLSearchParams({action:'preview',sessionId,filename:file.name})
     if(indices)params.set('mapping',indices.join(','))
     const response=await workbenchFetch('./evaluations?'+params,{method:'POST',headers:{'content-type':'application/octet-stream'},body:file})
     const data=await response.json().catch(()=>{throw Error(`清单接口未返回有效 JSON（HTTP ${response.status}）。`)})
     if(!response.ok){
       if(response.status===422&&data.importInfo)setMapping(data.importInfo)
       throw Error(data.error||'无法读取清单预览。')
     }
     upload.current={file,sessionId,version:data.version}
     setMapping(undefined);setDraft(data);setReview(true)
     setMsg('已解析用例预览，尚未替换当前启用基线。请核对原文和列对应关系。')
   }catch(e){setMsg(e instanceof Error?e.message:'无法读取清单预览，请检查网络响应。')}
   finally{setBusy(false)}
 }
 async function activate(version:string){setBusy(true);try{const c=await call('./evaluations',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({sessionId,action:'activate',catalogVersion:version,confirmed:true})});setDraft(undefined);setReview(false);setReset(false);setChangedCase('');setSection('cases');setMsg(`已启用 ${c.name}；后续测试会以此基线关联证据。`);onChange()}catch(e){setMsg((e as Error).message)}finally{setBusy(false)}}
 function openCase(id:string){
   setSection('cases');setChangedCase(id)
 }
 const counts=catalog?{total:catalog.cases.length,modules:new Set(catalog.cases.map(moduleName)).size}:undefined
 const sections:Section[]=['cases','links','library']
 return <section className="poc-manager">
  {catalog&&<header className="poc-baseline-bar">
    <div className="poc-baseline-heading">
      <span className="poc-baseline-icon"><ClipboardList size={21} aria-hidden="true"/></span>
      <div>
        <h2>{catalog.name}</h2>
        <div className="baseline-kicker"><span>{catalog.source==='builtin'?'内置示例':'已启用'}</span>{counts?.total} 条用例 · {counts?.modules} 个模块</div>
      </div>
    </div>
    <div className="poc-baseline-actions" role="group" aria-label="清单操作">
      <label className="secondary-button poc-upload-button" title="单工作表 XLSX ≤ 10 MiB · 自动识别表头，支持手动选列" aria-disabled={busy}><FileUp size={15}/>导入清单
        <input type="file" aria-label="导入清单" accept=".xlsx" disabled={busy} onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)void preview(file)}}/>
      </label>
      {!(draft&&review)&&<>
        <button type="button" className="secondary-button poc-analysis-toggle" popoverTarget={analysisId}>
          <Sparkles size={15} aria-hidden="true"/>AI 辅助分析<ChevronDown size={14} aria-hidden="true"/>
        </button>
        <div id={analysisId} popover="auto" className="poc-analysis" role="group" aria-label="AI 辅助分析">
          <DraftLaunch key={scope} sessionId={sessionId} choices={[
            {title:'整理用例要求',description:'梳理测试目标与验收要求',icon:<ListChecks size={17}/>,text:contextDraft('cases',draftContext??{})},
            {title:'分析能力关联',description:'匹配已有测试能力',icon:<Network size={17}/>,text:contextDraft('association',draftContext??{})}
          ]}/>
        </div>
      </>}
      <details className="poc-manage" onToggle={e=>{if(!e.currentTarget.open)setReset(false)}}>
        <summary aria-label="清单详情与更多操作" title="清单详情与更多操作"><Ellipsis size={18}/></summary><div>
        <strong>清单详情</strong>
        <span>版本：{shortVersion(catalog.version)}</span>
        <a href={`./evaluations?${new URLSearchParams({view:'template',sessionId})}`} download><Download size={14}/>下载模板</a>
        <span>XLSX ≤ 10 MiB · 导入后先预览，确认后生效</span>
        {!review&&catalog.source!=='builtin'&&<div>{reset?<><p>将切换到内置示例，历史记录保留。</p><button className="secondary-button" disabled={busy} onClick={()=>void activate('builtin')}>确认恢复内置基线</button> <button onClick={()=>setReset(false)}>取消</button></>:<button className="text-button" disabled={busy} onClick={()=>setReset(true)}>恢复内置示例</button>}</div>}
      </div></details>
    </div>
  </header>}
  <div className="surface eval-form poc-manager-body">
 {msg&&<p role="status" className="poc-manager-message">{msg}</p>}
 {mapping&&upload.current?.sessionId===sessionId&&<WorkbookMapping key={mapping.row} info={mapping} busy={busy}
   submit={indices=>{if(upload.current?.sessionId===sessionId)void preview(upload.current.file,indices)}}
   cancel={()=>{setMapping(undefined);setMsg('已取消调整，未更改启用清单。')}}/>}
 {draft&&!mapping&&!review&&<button className="secondary-button" onClick={()=>{setMsg('');setReview(true)}}>查看待启用清单 · {draft.name}（{draft.cases.length} 条）</button>}
 {draft&&!mapping&&review&&<section ref={previewRef} className="poc-draft-panel"><header><div><strong>待启用：{draft.name}</strong><small>{shortVersion(draft.version)} · {draft.cases.length} 条</small></div><span>尚未启用</span></header>
 {draft.importInfo&&<MappingSummary info={draft.importInfo} edit={upload.current?.sessionId===sessionId&&upload.current.version===draft.version?()=>setMapping(draft.importInfo):undefined}/>}
 <p>确认将替换整份清单，不只替换筛选出的用例。历史记录保留。</p><div className="poc-draft-actions"><button disabled={busy} className="primary-button" onClick={()=>void activate(draft.version)}>确认启用此清单</button><button className="secondary-button" disabled={busy} onClick={()=>{setReview(false);setMsg('已收起预览；当前基线未改变。')}}>收起预览</button></div><PendingRows key={draft.version} draft={draft} focus={changedCase}/></section>}
 <div className="case-active" hidden={!!draft&&review}>
 {catalog?<>
 <section className="case-summary" aria-label="覆盖率与通过率">
   <div className="poc-model-selector"><label>统计范围
   <select aria-label="统计范围" value={config} onChange={e=>{setChangedCase('');setConfig(e.target.value)}}>
     <option value="">项目级 · 未指定模型</option>
     {configs.map(c=><option key={c} value={c}>{modelLabel(c)}</option>)}
   </select>
 </label>
   {current&&<details><summary>统计说明</summary><p>不适用 {current.excluded??0} 条不计入覆盖分母。仅测量 {current.measured??0} 条不计入通过率。</p></details>}
   </div>
   {current&&<Rates data={current}/>}
   {catalog.source==='uploaded'&&<details><summary>客户原表回填</summary>
     <p>为所选模型的全部用例追加执行状态和验收结论，保留原表内容和已有结果。副本含客户原文，分享前请核对。</p>
     <button type="button" className="secondary-button" disabled={!config||!current||busy} onClick={()=>void exportCopy()}>{config?'下载回填副本':'请先选择模型'}</button>
   </details>}
 </section>
 {onBatch&&<CatalogPlan key={JSON.stringify([config,catalog.version])} inspection={inspection} onMatrix={onMatrix} catalog={catalog} coverage={current} model={config} onBatch={onBatch} onPerformance={onPrefill} onCase={openCase}/>}
 <nav className="cap-nav" aria-label="POC 用例管理">{sections.map(key=><button type="button" key={key} aria-pressed={section===key} onClick={()=>{setChangedCase('');setSection(key)}}>{({cases:'用例列表',links:'能力关联',library:'测试能力库'} as Record<Section,string>)[key]}</button>)}</nav>
 {section==='cases'?<CaseOverview memory={memory??local.current} scope={scope} focus={changedCase} key={scope} catalog={catalog} coverage={current} configs={configs} sessionId={sessionId} onOpenRun={onOpenRun} onChange={onChange} onPrefill={onPrefill} modelLabel={modelLabel} draftContext={draftContext} onDraft={(value,id)=>{setChangedCase(id);setDraft(value);setReview(true);setMsg('已生成规则预览，尚未启用。');onChange();requestAnimationFrame(()=>previewRef.current?.scrollIntoView({block:'nearest'}))}}/>:section==='links'?<CapabilityConnections catalog={catalog} sessionId={sessionId} focus={changedCase} draftContext={draftContext} onCase={openCase} onDraft={(value,ids)=>{setChangedCase(ids[0]??'');setDraft(value);setReview(true);setMsg('已生成精度关联预览，尚未启用。');onChange();requestAnimationFrame(()=>previewRef.current?.scrollIntoView({block:'nearest'}))}}/>:<CapabilityLibrary catalog={catalog} onCase={openCase}/>}</>:<p>正在读取当前项目的 POC 基线…</p>}
 </div></div></section>
}
function PendingRows({draft,focus}:{draft:Catalog;focus:string}){
 return <CaseList cases={draft.cases} focus={focus} preview>{c=><div className="poc-row-detail case-form-fields"><Definition row={c} preview source={draft.source}/></div>}</CaseList>
}
