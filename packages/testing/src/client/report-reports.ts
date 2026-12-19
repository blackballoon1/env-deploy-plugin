import {groupNames,type ReportRow} from './report-model'
import type {StabilityResult} from './stability-plan'

export type ReportDocument={title:string;subtitle:string;generated:string;summary:string[];sections:{heading:string;notes:string[];tables:{headers:string[];rows:string[][]}[]}[];footnotes:string[]}
type Section=ReportDocument['sections'][number]
const display=(v:number|null|undefined)=>typeof v==='number'&&Number.isFinite(v)?String(Number(v.toFixed(3))):'—'
const percent=(n:number,d:number)=>d?`${display(100*n/d)}%（${n}/${d}）`:'—'
const safeCount=(x:number)=>Number.isSafeInteger(x)&&x>=0
function validStability(r:StabilityResult){
  if(![r.durationSeconds,r.elapsedMs,r.intervalSeconds,r.windowSeconds,r.maxConsecutiveErrors,r.completed,r.failed].every(safeCount)||!r.windows.length||r.windows.length>144||!['duration','consecutive_errors','manual'].includes(r.stopReason)||r.failed>r.completed)return false
  return r.windows.every((w,i)=>w.index===i&&safeCount(w.completed)&&safeCount(w.failed)&&w.failed<=w.completed&&(w.meanMs==null||Number.isFinite(w.meanMs)&&w.meanMs>=0)&&(w.p95Ms==null||Number.isFinite(w.p95Ms)&&w.p95Ms>=0))&&r.windows.reduce((n,w)=>n+w.completed,0)===r.completed&&r.windows.reduce((n,w)=>n+w.failed,0)===r.failed
}
function stabilitySection(r:StabilityResult,i:number):Section{
  if(!validStability(r))throw Error('长稳结果与窗口合计不匹配。')
  const stopped=r.stopReason==='duration'?'到时结束':r.stopReason==='manual'?'用户停止':'连续失败停止'
  return {heading:`长稳报告 ${i+1} · ${stopped}`,notes:[`计划 ${r.durationSeconds} 秒，实测 ${display(r.elapsedMs/1000)} 秒；请求间隔 ${r.intervalSeconds} 秒，窗口 ${r.windowSeconds} 秒，连续失败上限 ${r.maxConsecutiveErrors} 次。`,
    `已完成 ${r.completed} 次（含失败 ${r.failed} 次）；错误率 ${percent(r.failed,r.completed)}。`,
    `首尾完整窗口的成功请求平均延迟变化 ${r.trendPct==null?'无法核验':`${display(r.trendPct)}%`}。测量不代表业务验收通过。`],
    tables:[{headers:['区间（秒）','请求数','失败数','成功平均延迟 (ms)','成功 P95 (ms)'],rows:r.windows.map(w=>[`${w.index*r.windowSeconds}–${Math.min((w.index+1)*r.windowSeconds,r.durationSeconds,Math.ceil(r.elapsedMs/1000))}`,String(w.completed),String(w.failed),display(w.meanMs),display(w.p95Ms)])}]}
}
function accuracySection(r:ReportRow,i:number):Section{
  const a=r.acceptance,judged=a.passed+a.failed,covered=judged+a.measured,total=covered+a.unverified
  const note=[`本次运行 ${r.state}。绑定用例：通过 ${a.passed}、未通过 ${a.failed}、仅测量 ${a.measured}、待核验 ${a.unverified}。`,
    `单次运行通过率 ${percent(a.passed,judged)}；覆盖率 ${percent(covered,total)}（不代表清单 ID 去重统计）。`]
  if(r.thresholds?.length)note.push(`已确认门槛：${r.thresholds.map(v=>`${display(v)}%`).join('、')}`)
  return {heading:`精度验收 ${i+1} · ${r.dataset}`,notes:note,tables:[{headers:['核验指标','实测值','单位'],rows:r.metrics.map(m=>[m.label,display(m.value),m.unit])}]}
}
export function reportDocument(rows:ReportRow[],stability:StabilityResult[]=[],now=new Date()):ReportDocument{
  if(!rows.length&&!stability.length)throw Error('没有可导出的测试记录。')
  const modelIds=new Map([...new Set(rows.map(r=>r.model))].map((model,i)=>[model,`M${i+1}`]))
  const sections:Section[]=[]
  if(rows.length)sections.push({heading:'运行总览',notes:['只包含当前筛选中已载入的本会话精度与性能运行。按时间计次，不按用例编号去重。'],tables:[{headers:['序号','模型','类型','数据集','状态','证据指标','绑定用例'],rows:rows.map((r,i)=>[String(i+1),modelIds.get(r.model)??'—',r.mode,r.dataset,r.state,r.summary,[r.acceptance.passed&&`通过 ${r.acceptance.passed}`,r.acceptance.failed&&`未通过 ${r.acceptance.failed}`,r.acceptance.measured&&`仅测量 ${r.acceptance.measured}`,r.acceptance.unverified&&`待核验 ${r.acceptance.unverified}`].filter(Boolean).join(' · ')||'无绑定用例'])}]})
  let acc=0,perf=0
  for(const r of rows){
    if(!r.verified)continue
    if(r.mode.includes('精度'))sections.push(accuracySection(r,++acc))
    else{
      const samples=r.samples??[]
      const metricRows=r.metrics.map(m=>[m.label,display(m.value),m.unit])
      sections.push({heading:`性能测试 ${++perf} · ${r.dataset}`,notes:[`运行状态 ${r.state}；测量摘要：${r.summary}。`,`可比条件只适用于同模型、同负载、同工具与同评测位置；本报告不推断未记录的部署和硬件版本。`],tables:[
        ...(samples.length?[{headers:['并发','场景','输出吞吐','TTFT 平均','TPOT 平均','缓存命中率'],rows:samples.map(s=>[String(s.concurrency),groupNames[s.scenario],display(s.values.outputTokensPerSecond),display(s.values.ttftMeanMs),display(s.values.tpotMeanMs),s.values.cacheHitRate==null?'—':`${display(s.values.cacheHitRate)}%`])}]:[]),
        ...(metricRows.length?[{headers:['核验指标','实测值','单位'],rows:metricRows}]:[])]})
    }
  }
  sections.push(...stability.map(stabilitySection))
  const passed=rows.reduce((s,r)=>s+r.acceptance.passed,0),failed=rows.reduce((s,r)=>s+r.acceptance.failed,0),measured=rows.reduce((s,r)=>s+r.acceptance.measured,0),pending=rows.reduce((s,r)=>s+r.acceptance.unverified,0)
  return {title:'昇腾大模型 POC 测试报告',subtitle:'测试结果与客户验收记录 · 脱敏导出版',generated:`生成时间 ${now.toISOString().slice(0,19).replace('T',' ')} UTC`,sections,
    summary:[`本次导出精度和性能 ${rows.length} 条（其中核验证据完整 ${rows.filter(r=>r.verified).length} 条）；长稳观测 ${stability.length} 条。`,`运行内绑定验收计次：通过 ${passed}、未通过 ${failed}、仅测量 ${measured}、待核验 ${pending}。`,`判定项通过率：${percent(passed,passed+failed)}；运行项覆盖率：${percent(passed+failed+measured,passed+failed+measured+pending)}。该值不能代替按项目用例去重后的覆盖率。`,failed?'未通过记录需按其门槛复核，确认修复后再单独重测。':pending?'仍有待核验证据，不能宣称整体验收通过。':'本报告只描述已观测项目范围，不推断项目整体结果。'],
    footnotes:['模型和部署环境未被独立版本快照锁定；相同模型配置名不表示相同硬件、权重或部署状态。','长稳只会在用户主动勾选后附加；附加的长稳记录独立于精度和性能筛选，不作为通过项。','报告仅包含脱敏指标，不含运行编号、模型配置名、评测机地址、原始日志、路径、题面或响应文本。','证据包中的 SHA-256 只校验导出文件完整性，不证明评测结果本身的真实性。']}
}
