import {coreHeaders,suiteTable,cells,headers,suiteCurves,suiteTables,groups} from './suite-tables'
import {groupNames,type ReportRow} from './report-model'
import type {StabilityResult} from './stability-plan'

export type Curve={title:string;points:{c:number;v:number|null}[]}
export type ReportDocument={title:string;subtitle:string;generated:string;summary:string[];sections:{heading:string;charts?:Curve[];notes:string[];tables:{headers:string[];rows:string[][]}[]}[];footnotes:string[]}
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
function curve(title:string,points:Curve['points']):Curve[]{
  const peak=Math.max(...points.map(p=>p.v??0))
  return points.length>1&&peak>0?[{title:title+' · 峰值 '+display(peak),points}]:[]
}

function suiteSection({config,rows,highest}:NonNullable<ReportRow['suite']>,heading:string,summary:string,expanded:boolean):Section{
  const detail=suiteTables(config,rows,highest)
  const charts=suiteCurves(config,rows,expanded)
  if(!expanded)return {heading,notes:[summary,...detail.config.slice(0,3)],charts,tables:[suiteTable(rows)]}
  const variation=detail.variation.tables[0]
  const notes=[summary,...detail.config,'逐档明细含边界复测，不含预热。曲线按首轮实测顺序绘制，横轴为并发。']
  if(variation.rows.length)notes.push(...detail.variation.notes)
  // Repeat the concurrency, scenario and round together on every Word continuation.
  const table={headers:['并发 / 场景 / 轮次',...headers.slice(3)],rows:rows.map(row=>{
    const values=cells(row)
    return [values.slice(0,3).join(' / '),...values.slice(3)]
  })}
  return {heading,notes,charts,tables:[variation,table,detail.byLength].filter(t=>t.rows.length)}
}

export function suiteBatchTable(rows:ReportRow[],expanded=false){
  const entries=rows.flatMap(r=>r.taskIndex&&r.verified&&r.suite?r.suite.rows.map(point=>({index:r.taskIndex,point})):[])
  const formal=entries.map(e=>e.point)
  if(!formal.length)return
  if(!expanded)return {...suiteTable(formal),charts:suiteCurves({},formal)}
  return {headers:['运行序号','并发','场景','正式请求','结论','E2E 吞吐 (tok/s)','E2E P95 (ms)','TTFT P95 (ms)','TPOT P95 (ms/token)','输出 tok/s','请求/s','缓存命中率 %'],
    rows:entries.map(({index,point:r})=>[String(index),String(r.c),groups[r.group],String(r.count),r.pass===null?'测量':r.pass?'达标':'超限',display(r.totalRate),display(r.e2e.p95),display(r.ttft.p95),display(r.tpot?.p95),display(r.throughput),display(r.rps),display(r.cache)]),
    charts:suiteCurves({ttftStat:'p95',tpotStat:'p95'},formal,true)}
}

export function reportDocument(rows:ReportRow[],stability:StabilityResult[]=[],now=new Date(),expanded=false):ReportDocument{
  if(!rows.length&&!stability.length)throw Error('没有可导出的测试记录。')
  const modelIds=new Map([...new Set(rows.map(r=>r.model))].map((model,i)=>[model,`M${i+1}`]))
  const sections:Section[]=[]
  if(rows.length)sections.push({heading:'运行总览',notes:['本次范围内的精度与性能运行按序号列出。验收按运行计次，不按用例编号去重。'],tables:[{headers:['序号','模型','类型','数据集 / 运行条件','状态','实测结果','绑定用例 / 来源'],rows:rows.map((r,i)=>[String(i+1),modelIds.get(r.model)??'—',r.mode,[r.dataset,r.load].filter(Boolean).join(' · '),r.state,r.summary===r.state?'—':r.summary||'—',r.suite?(r.reused?'复用历史运行':'场景测量'):[r.acceptance.passed&&`通过 ${r.acceptance.passed}`,r.acceptance.failed&&`未通过 ${r.acceptance.failed}`,r.acceptance.measured&&`仅测量 ${r.acceptance.measured}`,r.acceptance.unverified&&`待核验 ${r.acceptance.unverified}`].filter(Boolean).join(' · ')||'—'])}]})
  const batch=rows.some(r=>r.taskIndex!=null)
  // Independently selected runs can have different loads. List them together without drawing a shared curve.
  const summaryTable=batch?suiteBatchTable(rows,expanded):rows.filter(r=>r.suite).length>1?
    suiteBatchTable(rows.map((r,i)=>({...r,taskIndex:i+1})),expanded):undefined
  if(summaryTable)sections.push({heading:'EvalScope 并发档位汇总',notes:['每个场景和并发档单独列出，仅统计已核验的正式请求。E2E 吞吐包含输入与输出。'],
    tables:[{headers:summaryTable.headers,rows:summaryTable.rows}],charts:batch?summaryTable.charts:undefined})
  const caseNames=new Map<string,string>()
  const cases=rows.flatMap((r,i)=>r.caseResults?.map(c=>{
    if(!caseNames.has(c.id))caseNames.set(c.id,'C'+(caseNames.size+1))
    return [caseNames.get(c.id)!,String(i+1),r.mode,r.dataset,r.load||'—',r.state,c.detail||(r.verified?r.metrics.map(m=>m.label+' '+display(m.value)+' '+m.unit).join('，'):'—'),{passed:'通过',failed:'未通过',measured:'仅测量',unverified:'待核验'}[c.status]]
  })??[])
  if(cases.length)sections.push({heading:'用例验收明细',notes:[`关联 ${caseNames.size} 条不同用例。编号仅在本报告内有效，重复执行分别列出。`],
    tables:[{headers:['用例','运行序号','类型','数据集','运行条件','状态','实测与要求','结论'],rows:cases}]})
  const peaks=rows.flatMap((r,i)=>{
    if(!r.verified||!r.limits||!r.samples)return []
    const peak=r.metrics.find(m=>m.label==='三组共同最高达标并发')?.value
    return r.samples.filter(s=>s.concurrency===peak).map(s=>[String(i+1),display(Number(r.criteria.输入)),groupNames[s.scenario],display(peak),
      display(s.values.ttftMeanMs),display(s.values.tpotMeanMs),display(s.values.outputTokensPerSecond)])
  })
  if(peaks.length)sections.push({heading:'摸高结果汇总',notes:['按各次运行的共同最高达标档列出实测值。门槛与负载见各运行明细。'],
    tables:[{headers:['运行序号','输入 token','场景','达标并发','平均 TTFT (ms)','平均 TPOT (ms/token)','输出 tok/s'],rows:peaks}]})
  let acc=0,perf=0
  for(const [index,r] of rows.entries()){
    if(!r.verified)continue
    const ref=`运行 ${index+1} · ${modelIds.get(r.model)}`
    if(r.mode.includes('精度')){
      const section=accuracySection(r,acc++)
      section.heading+=' · '+ref
      sections.push(section)
    }
    else{
      const heading=`性能测试 ${++perf} · ${r.dataset} · ${ref}`
      if(r.suite){
        if(expanded||!batch)sections.push(suiteSection(r.suite,heading,r.summary,expanded))
        continue
      }
      const samples=r.samples??[]
      if(!expanded){
        const data=samples.length?samples.map(s=>[s.concurrency+' / '+groupNames[s.scenario],
          ...[s.success,s.input,s.output,s.values.outputTokensPerSecond,s.values.logicalTokensPerSecond,s.values.ttftMeanMs,s.values.tpotMeanMs].map(display)]):
          [[String(r.criteria.并发),String(r.criteria.请求数),'—','—',display(r.metrics.find(m=>m.label==='输出吞吐')?.value),'—','—','—']]
        sections.push({heading,notes:[r.load,r.summary],tables:[{headers:[samples.length?'并发 / 场景':'并发',...coreHeaders],rows:data}]})
        continue
      }
      const charts=r.limits?Object.entries(groupNames).flatMap(([key,name])=>{
        const points=samples.filter(s=>s.scenario===key)
        return (['ttftMeanMs','tpotMeanMs','outputTokensPerSecond','cacheHitRate'] as const).flatMap((metric,i)=>
          curve(name+' · '+['平均 TTFT (ms)','平均 TPOT (ms/token)','输出 tok/s','缓存 %'][i],points.map(s=>({c:s.concurrency,v:s.values[metric]}))))
      }):[]
      const rampTables=r.limits?[{
        headers:['并发 / 场景','SLA','平均 TTFT (ms)','TTFT P95 (ms)','平均 TPOT (ms/token)','TPOT P95 (ms/token)'],
        rows:samples.map(s=>[s.concurrency+' / '+groupNames[s.scenario],s.exceeded.map(k=>k==='ttftMeanMs'?'TTFT 超限':'TPOT 超限').join('、')||'达标',
          ...[s.values.ttftMeanMs,s.values.ttftP95Ms,s.values.tpotMeanMs,s.values.tpotP95Ms].map(display)])
      },{
        headers:['并发 / 场景','输出 tok/s','逻辑总 tok/s','请求/s','单卡输出 tok/s','缓存 %'],
        rows:samples.map(s=>[s.concurrency+' / '+groupNames[s.scenario],...[s.values.outputTokensPerSecond,s.values.logicalTokensPerSecond,s.values.requestsPerSecond,s.values.outputTokensPerSecondPerCard,s.values.cacheHitRate].map(display)])
      }]:[]
      if(r.rampDetails?.length){
        rampTables.push({
          headers:['并发 / 场景','前缀数 / 共享 token','成功 / 失败','输入范围 (token)','输出范围 (token)','输入 / 输出总 token','输入匹配 / 输出达标 (%)'],
          rows:r.rampDetails.map(d=>[d.concurrency+' / '+groupNames[d.scenario],
            d.prefix.map(display).join(' / '),d.requests.map(display).join(' / '),
            d.input.map(display).join('–'),d.output.map(display).join('–'),
            d.tokens.map(display).join(' / '),d.matches.map(n=>display(n==null?null:n*100)).join(' / ')])
        })
      }
      const metricRows=r.metrics.map(m=>[m.label,display(m.value),m.unit])
      sections.push({heading,charts,notes:[...(r.load?[r.load]:[]),`运行状态 ${r.state}；测量摘要：${r.summary}。`,`可比条件只适用于同模型、同负载、同工具与同评测位置；本报告不推断未记录的部署和硬件版本。`],tables:[
        ...rampTables,
        ...(!r.limits&&samples.length?[{headers:['并发','场景','输出吞吐','TTFT 平均','TPOT 平均','缓存命中率'],rows:samples.map(s=>[String(s.concurrency),groupNames[s.scenario],display(s.values.outputTokensPerSecond),display(s.values.ttftMeanMs),display(s.values.tpotMeanMs),s.values.cacheHitRate==null?'—':`${display(s.values.cacheHitRate)}%`])}]:[]),
        ...(metricRows.length?[{headers:['核验指标','实测值','单位'],rows:metricRows}]:[])]})
    }
  }
  sections.push(...stability.map(stabilitySection))
  const passed=rows.reduce((s,r)=>s+r.acceptance.passed,0),failed=rows.reduce((s,r)=>s+r.acceptance.failed,0),measured=rows.reduce((s,r)=>s+r.acceptance.measured,0),pending=rows.reduce((s,r)=>s+r.acceptance.unverified,0)
  return {title:batch?'昇腾大模型 POC 主任务汇总报告':'昇腾大模型 POC 测试报告',subtitle:'测试结果与客户验收记录 · 脱敏导出版',generated:`生成时间 ${now.toISOString().slice(0,19).replace('T',' ')} UTC`,sections,
    summary:[...(batch?[`主任务共 ${rows.length} 组，未核验 ${rows.filter(r=>!r.verified).length} 组。未核验项不计入通过项。`]:[]),`本次导出精度和性能 ${rows.length} 条（其中核验证据完整 ${rows.filter(r=>r.verified).length} 条）；长稳观测 ${stability.length} 条。`,...(passed+failed+measured+pending?[`运行内绑定验收计次：通过 ${passed}、未通过 ${failed}、仅测量 ${measured}、待核验 ${pending}。`,`判定项通过率：${percent(passed,passed+failed)}；运行项覆盖率：${percent(passed+failed+measured,passed+failed+measured+pending)}。该值不能代替按项目用例去重后的覆盖率。`]:[]),failed?'未通过记录需按其门槛复核，确认修复后再单独重测。':pending?'仍有待核验证据，不能宣称整体验收通过。':'本报告只描述已观测项目范围，不推断项目整体结果。'],
    footnotes:['模型和部署环境未被独立版本快照锁定；相同模型配置名不表示相同硬件、权重或部署状态。','长稳观测仅在勾选后附加，不作为通过项。','报告仅包含脱敏指标，不含运行编号、模型配置名、评测机地址、原始日志、路径、题面或响应文本。','证据包中的 SHA-256 只校验导出文件完整性，不证明评测结果本身的真实性。']}
}
