import {useState} from 'react'
import {checkedBatchLoad,type MixedLoad} from './accuracy-queue'
import {catalogPlan} from '../../dsh/domain/catalog-plan.js'
import {loadChecks} from './plan-environment'
import type {EnvironmentSnapshot} from './EnvironmentCheck'
import type {Catalog,CaseRow,Coverage} from './CaseCatalogPanel'
import {states,verdicts,type CaseState,type CaseVerdict} from './case-types'

export type PlanInspection={snapshot:EnvironmentSnapshot;machine:string}
interface Props {
  inspection?:PlanInspection
  catalog:Catalog;coverage?:Coverage;model:string
  onMatrix?:(loads:MixedLoad[])=>void
  onBatch:(datasets:string[])=>void;onPerformance:(row:CaseRow)=>void;onCase:(id:string)=>void
}
const modes:Record<string,string>={accuracy:'AISBench 全量精度',natural:'AISBench 自然长度',fixed_prefix:'内置定长对照',ramp:'内置 SLA 摸高',prompt:'EvalScope 独立提示词'}
const fields:Record<string,string>={concurrency:'并发上限',multiPrefixes:'多前缀数',inputTokens:'输入 token',outputTokens:'输出 token',slaTtftMs:'TTFT 均值 (ms) ≤',slaTpotMs:'TPOT 均值 (ms/token) ≤'}
function candidateLabel(c?:{engine:string;mode?:string;dataset?:string;threshold?:number;numPrompts?:number}){
  if(!c)return null
  if(!c.mode)return '人工或外部报告'
  return [modes[c.mode],c.dataset,c.threshold!=null&&`准确率 ≥ ${c.threshold}%`,
    ...Object.entries(c).filter(([k])=>Object.hasOwn(fields,k)).map(([k,v])=>`${fields[k]} ${v}`),
    c.numPrompts&&`${['ramp','fixed_prefix'].includes(c.mode)?'每组':''}请求 ${c.numPrompts}`].filter(Boolean).join(' · ')
}
export function CatalogPlan({catalog,coverage,model,inspection,onMatrix,onBatch,onPerformance,onCase}:Props){
  const [excluded,setExcluded]=useState<string[]>([])
  if(!model)return <p>选择模型统计范围后，可按已启用规则规划待测项。</p>
  if(!coverage?.rows||coverage.modelConfig!==model||coverage.catalogVersion!==catalog.version)return null
  const datasets=catalog.capabilities?.flatMap(c=>c.kind==='accuracy'&&c.executable&&c.dataset?[c.dataset]:[])??[]
  const plan=catalogPlan(catalog,coverage,datasets),b=plan.budget
  const checks=plan.groups.map(({load})=>inspection?loadChecks(inspection.snapshot,load):[])
  const note=(order:number)=>inspection&&<small style={{display:'block'}}>环境核对 · {checks[order-1].join('、')||'已检查项未发现缺口'}</small>
  const accuracy=plan.groups.filter(g=>g.load.testType==='accuracy'),perf=plan.groups.filter(g=>g.load.testType==='performance')
  const eligible=new Set<string>()
  const loads=plan.groups.flatMap(({load,ids})=>{
    const {engine,...values}=load
    const clean=Object.fromEntries(Object.entries(values).filter(([,v])=>v!==undefined)) as MixedLoad
    const checked=checkedBatchLoad({dataset:engine==='fixed'?'fixed_prefix':load.dataset,load:clean,status:'queued'})
    if(!checked)return []
    eligible.add(ids[0])
    return excluded.includes(ids[0])?[]:[checked]
  })
  function include(id:string){
    if(!eligible.has(id)||!onMatrix||!perf.length)return null
    return <label><input type="checkbox" checked={!excluded.includes(id)}
      onChange={e=>setExcluded(e.target.checked?excluded.filter(x=>x!==id):[...excluded,id])}/>加入主任务</label>
  }
  const rows=new Map(catalog.cases.map(row=>[row.id,row]))
  const caseLink=(id:string)=><button type="button" className="text-button" onClick={()=>onCase(id)}>{id}</button>
  return <details className="eval-form">
    <summary><strong>规划待测项</strong> · {accuracy.length} 个精度集 · {perf.length} 组性能负载 · {plan.review.length} 条需核对 · {plan.retest.length} 条待补测或核验</summary>
    <p>仅按已启用规则合并相同负载。正式预览可能同时关联已有结果的用例。</p>
    {inspection?<p>环境快照 · {inspection.machine} · {new Date(inspection.snapshot.checkedAt).toLocaleString()} · {checks.filter(c=>c.length).length} 组需核对。未验证服务连通性，预填保留原负载。</p>
      :<p>当前模型和评测端暂无检查结果。可在「测试执行」检查评测环境后返回查看各组缺项。</p>}
    {plan.groups.length>0&&<>
      <strong>建议执行顺序与预算（全部待测组，勾选后的预算见预览）</strong>
      {onMatrix&&eligible.size>0&&perf.length>0&&<p>{loads.length<=16?<button type="button" className="secondary-button" disabled={!loads.length} onClick={()=>onMatrix(loads)}>预填混合队列 · {loads.length} 组</button>:'超过 16 组，请拆分预览。'}{eligible.size!==plan.groups.length&&` 另有 ${plan.groups.length-eligible.size} 组需单独核对（如指定物理卡数），不会降级加入队列。`}</p>}
      <p>精度 {b.accuracySamples} 题 · 性能最多 {b.formalRequests} 次正式请求 + {b.warmupRequests} 次预热
        {b.warmupRequests>0&&` · 定长目标最多 ${(b.formalTargetTokens+b.warmupTargetTokens).toLocaleString()} token（含预热）`}</p>
    </>}
    {accuracy.length>0&&<><strong>AISBench · 全量精度</strong>
      {accuracy.map(g=><div key={g.load.dataset}>{include(g.ids[0])}{g.order}. {g.load.dataset} · {g.budget.accuracySamples} 题 · {g.ids.join('、')}{note(g.order)}</div>)}
      <button type="button" className="secondary-button" onClick={()=>onBatch(accuracy.map(g=>g.load.dataset))}>单独预填全部 {accuracy.length} 个精度集</button></>}
    {perf.map(({load,ids,order,budget})=><div key={ids[0]} className="prefix-insight">
      {include(ids[0])}<strong>{order}. {load.engine==='fixed'?`内置${load.ramp?'摸高':'三组对照'} · ${load.inputTokens} / ${load.outputTokens} token`:`AISBench · ${load.dataset}`}</strong>
      {note(order)}
      <p>并发上限 {load.concurrency} · {load.ramp?'每档每组':load.engine==='fixed'?'每组':'共'} {load.numPrompts} 次 · {ids.join('、')}</p>
      {load.engine==='fixed'&&<p>并发档位 {budget.levels.join(' → ')} · 每档三组 · 最多 {budget.formalRequests} 次正式请求 + {budget.warmupRequests} 次预热 · 目标 {budget.formalTargetTokens.toLocaleString()} + {budget.warmupTargetTokens.toLocaleString()} token</p>}
      <button type="button" className="secondary-button" onClick={()=>onPerformance(rows.get(ids[0])!)}>核对性能负载</button>
    </div>)}
    {plan.review.length>0&&<details><summary>需补条件或人工验收 · {plan.review.length}</summary>
      <p>候选来自用例定义，仅供核对，不会改写规则、计入预算或发起请求。</p>
      {plan.review.map(r=><div key={r.id} className="prefix-insight">{caseLink(r.id)} · {r.reason}
        {'candidate' in r&&<p>建议：{candidateLabel(r.candidate)}</p>}待补：{r.missing.join('、')}</div>)}</details>}
    {plan.retest.length>0&&<details><summary>未通过与待补测 · {plan.retest.length}（不自动重跑）</summary>
      {plan.retest.map(r=><p key={r.id}>{caseLink(r.id)} · {r.reason}{r.verdict&&` · 已有结论：${verdicts[r.verdict as CaseVerdict]}`}</p>)}</details>}
    {plan.omitted.length>0&&<details><summary>不重复安排 · {plan.omitted.length}</summary>{plan.omitted.map(r=><p key={r.id}>{r.id} · {states[r.state as CaseState]}{r.verdict&&` · ${verdicts[r.verdict as CaseVerdict]}`}</p>)}</details>}
  </details>
}
