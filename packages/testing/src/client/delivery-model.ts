import {groupNames,sanitizedReport,type ReportRow} from './report-model'
import type {StabilityResult} from './stability-plan'

export type Delivery={title:string;subtitle:string;generated:string;summary:string[];sections:{heading:string;notes:string[];tables:{headers:string[];rows:string[][]}[]}[];footnotes:string[]}
type Section=Delivery['sections'][number]
const number=(n:number|null)=>typeof n==='number'&&Number.isFinite(n)?String(Number(n.toFixed(4))):'—'
const ratio=(n:number,total:number)=>total?`${number(100*n/total)}%（${n}/${total}）`:'—'
const count=(v:number)=>Number.isSafeInteger(v)&&v>=0
const delay=(v:number|null)=>v==null||Number.isFinite(v)&&v>=0

// Only normalized numeric window statistics enter customer files.
function stabilitySection(r:StabilityResult,index:number):Section{
  if(![r.durationSeconds,r.elapsedMs,r.intervalSeconds,r.windowSeconds,r.completed,r.failed,r.maxConsecutiveErrors].every(count)||!r.completed||!r.windowSeconds||!r.windows?.length||r.windows.length>144||!['duration','consecutive_errors','manual'].includes(r.stopReason))throw Error('长稳摘要不完整。')
  let total=0,errors=0
  const rows=r.windows.map((w,i)=>{
    if(w.index!==i||!count(w.completed)||!count(w.failed)||w.failed>w.completed||!delay(w.meanMs)||!delay(w.p95Ms))throw Error('长稳窗口无法核对。')
    total+=w.completed;errors+=w.failed
    const end=Math.min((i+1)*r.windowSeconds,r.elapsedMs/1000,r.durationSeconds)
    return [`${i*r.windowSeconds}–${number(end)}`,String(w.completed),String(w.failed),number(w.meanMs),number(w.p95Ms)]
  })
  if(total!==r.completed||errors!==r.failed)throw Error('长稳合计不匹配。')
  const stop=r.stopReason==='duration'?'到时结束':r.stopReason==='manual'?'手动停止':'连续失败，提前停止'
  return {heading:`长稳观测 ${index+1} · ${stop}`,
    notes:[`计划 ${r.durationSeconds} 秒，实测 ${number(r.elapsedMs/1000)} 秒；间隔 ${r.intervalSeconds} 秒，连续失败上限 ${r.maxConsecutiveErrors} 次。`,
      `错误率 ${ratio(errors,total)}。成功请求平均延迟变化：${r.trendPct==null?'无可比完整窗口':number(r.trendPct)+'%（末个完整窗口相对首窗）'}。`,
      '按请求启动时间分窗，只统计成功请求的延迟。提前停止不代表全程稳定。'],
    tables:[{headers:['区间（秒）','请求数','失败数','平均 ms','P95 ms'],rows}]}
}

function accuracySection(r:ReportRow,index:number):Section{
  const rows=r.acceptance, judged=rows.passed+rows.failed, covered=judged+rows.measured,total=covered+rows.unverified
  const notes=[`证据状态：${r.state}。`,
    `单次运行绑定用例：通过 ${rows.passed}，未通过 ${rows.failed}，仅测量 ${rows.measured}，待核验 ${rows.unverified}。`,
    `该运行已判定项通过率：${ratio(rows.passed,judged)}；覆盖率：${ratio(covered,total)}。均不代表项目去重统计。`]
  if(r.thresholds?.length)notes.push('已核对精度门槛：'+r.thresholds.map(n=>`${number(n)}%`).join('、'))
  return {heading:`精度验收 ${index+1} · ${r.dataset}`,notes,tables:r.metrics.map(m=>({headers:['指标','实测值','单位'],rows:[[m.label,number(m.value),m.unit]]}))}
}

export function deliveryModel(rows:ReportRow[],stability:StabilityResult[]=[],date=new Date()):Delivery{
  if(!rows.length&&!stability.length)throw Error('没有可导出的测试记录。')
  const records=sanitizedReport([...rows].reverse())
  const models=[...new Set(rows.map(row=>row.model))]
  const verified=rows.filter(row=>row.verified)
  const {passed,failed,measured,unverified}=rows.reduce((sum,r)=>({passed:sum.passed+r.acceptance.passed,failed:sum.failed+r.acceptance.failed,measured:sum.measured+r.acceptance.measured,unverified:sum.unverified+r.acceptance.unverified}),{passed:0,failed:0,measured:0,unverified:0})
  const sections:Section[]=[]
  if(records.length)sections.push({heading:'执行概览',notes:['按运行时间由早到晚排列。模型编号仅在本次导出内有效；不披露模型配置或评测机身份。'],tables:[{headers:['轮次','模型','场景与数据集','证据结论','验收'],rows:records.map((r,i)=>{
    const source=rows[rows.length-i-1]
    return [String(i+1),source.model?`M${models.indexOf(source.model)+1}`:'—',`${r.场景} · ${r.数据集}`,`${r.状态} · ${r.摘要}`,r.本次验收]
  })}]})
  let accuracy=0,performance=0
  for(const [i,r] of rows.entries()){
    if(!r.verified)continue
    if(r.mode.includes('精度'))sections.push(accuracySection(r,++accuracy))
    else{
      const safe=records.find(x=>x.序号===rows.length-i)
      if(!safe)continue
      const notes=[`可比组 ${safe.可比组??'—'} · ${safe.条件}`,safe.摘要+' · '+safe.本次验收]
      const tables:Section['tables']=[]
      if(safe.实测档位?.length)tables.push({headers:['并发 / 场景','输出 token/s','TTFT 均值 ms','TPOT ms/token','缓存命中率'],rows:safe.实测档位.map(s=>[`${s.concurrency} / ${groupNames[s.scenario]}${s.exceeded.length?'（超限）':''}`,number(s.values.outputTokensPerSecond),number(s.values.ttftMeanMs),number(s.values.tpotMeanMs),s.values.cacheHitRate==null?'—':number(s.values.cacheHitRate)+'%'])})
      if(safe.已核对指标.length)tables.push({headers:['指标','实测值','单位'],rows:safe.已核对指标.map(m=>[m.label,number(m.value),m.unit])})
      sections.push({heading:`性能结果 ${++performance} · ${safe.场景} · ${safe.数据集}`,notes,tables})
    }
  }
  sections.push(...stability.map(stabilitySection))
  return {title:'昇腾大模型 POC 测试报告',subtitle:'评测与验收记录  /  脱敏交付版',generated:date.toISOString().slice(0,19).replace('T',' ')+' UTC',
    summary:[`精度与性能共 ${records.length} 轮，其中证据完整 ${verified.length} 轮；长稳观测 ${stability.length} 轮。`,
      `绑定用例按运行计次：通过 ${passed}，未通过 ${failed}，仅测量 ${measured}，待核验 ${unverified}。`,
      `已判定项通过率 ${ratio(passed,passed+failed)}；绑定项覆盖率 ${ratio(passed+failed+measured,passed+failed+measured+unverified)}。`,
      failed?'建议先复核未通过项的负载与验收标准，再按相同条件复测。':unverified?'仍有记录待核验，不能据此判定项目整体通过。':'仅报告已观测范围，不作项目整体验收推断。'],sections,
    footnotes:['本报告仅含当前筛选的本会话精度与性能运行。已判定覆盖率及通过率按运行中绑定的用例数累计，未按清单 ID 去重；不等同项目去重覆盖率。','长稳仅在用户选择时附加；来自已载入记录且不受精度和性能筛选条件限制。','可比趋势仅在同条件组内成立；不同硬件和服务版本不得仅凭相同配置名认定为相同。','— 表示无可用数值或分母为零。模型名、主机、运行编号、日志、路径与原始题目均已移除。']}
}
