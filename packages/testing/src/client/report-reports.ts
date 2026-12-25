import {validServiceModel} from '../../dsh/domain/evalscope-suite.js'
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

function performanceSection(r:ReportRow,heading:string,expanded:boolean):Section{
  const samples=r.samples??[]
  if(!expanded){
    const data=samples.length?samples.map(s=>[s.concurrency+' / '+groupNames[s.scenario],
      ...[s.success,s.input,s.output,s.values.outputTokensPerSecond,s.values.logicalTokensPerSecond,s.values.ttftMeanMs,s.values.tpotMeanMs].map(display)]):
      [[String(r.criteria.并发),String(r.criteria.请求数),'—','—',display(r.metrics.find(m=>m.label==='输出吞吐')?.value),'—','—','—']]
    return {heading,notes:[r.load,r.summary],tables:[{headers:[samples.length?'并发 / 场景':'并发',...coreHeaders],rows:data}]}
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
  return {heading,charts,notes:[...(r.load?[r.load]:[]),`运行状态 ${r.state}；测量摘要：${r.summary}。`,`可比条件只适用于同模型、同负载、同工具与同评测位置；本报告不推断未记录的部署和硬件版本。`],tables:[
    ...rampTables,
    ...(!r.limits&&samples.length?[{headers:['并发','场景','输出吞吐','TTFT 平均','TPOT 平均','缓存命中率'],rows:samples.map(s=>[String(s.concurrency),groupNames[s.scenario],display(s.values.outputTokensPerSecond),display(s.values.ttftMeanMs),display(s.values.tpotMeanMs),s.values.cacheHitRate==null?'—':`${display(s.values.cacheHitRate)}%`])}]:[]),
    ...(metricRows.length?[{headers:['核验指标','实测值','单位'],rows:metricRows}]:[])]}
}

// The suite digest includes the schedule itself. Use the normalized workload
// instead, keeping service, evaluator, prefix policy, thresholds and lengths.
function testItems(rows:ReportRow[]){
  const items=new Map<string,{row:ReportRow;index:number;c:number}[]>()
  rows.forEach((row,index)=>{
    if(!row.verified)return
    const suite=row.suite,criteria={...row.criteria}
    const c=suite?.rows[0].c??Number(criteria.并发)
    let key=String(index)
    if(!row.limits&&Number.isFinite(c)&&(!suite||suite.config.strategy==='fixed')){
      for(const k of ['并发','每组请求数','请求数','用例与规则'])delete criteria[k]
      if(suite){
        const plan=typeof criteria.计划==='string'?JSON.parse(criteria.计划):{...suite.config}
        for(const k of ['levels','count','warmup','largeBudget'])delete plan[k]
        criteria.计划=plan
        delete criteria.配置摘要
      }
      key=JSON.stringify([row.model,row.mode,row.dataset,row.evaluator,row.serviceKey,criteria])
    }
    const item=items.get(key)??[]
    item.push({row,index,c})
    items.set(key,item)
  })
  return [...items.values()].map(item=>item.sort((a,b)=>a.c-b.c))
}

// Export only known launchers and typed public tuning flags. Never copy free
// text, environment assignments, model paths or credentials into a report.
export function serviceTemplate(input:string){
  const line=input.replace(/\\\r?\n/g,' ').trim()
  const launcher=line.match(/^(vllm serve|python3? -m (?:vllm\.entrypoints\.openai\.api_server|sglang\.launch_server))(?=\s|$)/)?.[1]
  if(!launcher)return ''
  const args=[launcher,launcher==='vllm serve'?'"${MODEL_ID:?}"':launcher.includes('sglang')?'--model-path "${MODEL_ID:?}"':'--model "${MODEL_ID:?}"']
  for(const match of line.matchAll(/\s(--(?:tensor-parallel-size|pipeline-parallel-size|data-parallel-size|max-model-len|max-num-seqs|max-num-batched-tokens|gpu-memory-utilization|tp|pp|dp|context-length|mem-fraction-static)|-tp|-pp|-dp)(?:=|\s+)(\d{1,8}(?:\.\d{1,6})?)(?=\s|$)/g))args.push(match[1]+' '+match[2])
  for(const flag of ['--enable-prefix-caching','--enable-chunked-prefill','--enforce-eager','--trust-remote-code']){
    if(line.split(/\s+/).includes(flag))args.push(flag)
  }
  return args.join(' ')
}

// Keep internal identifiers, filesystem paths and credentials out of public labels.
export function exportModelName(row:ReportRow):string{
  for(const name of [row.serviceModel,row.model]){
    if(typeof name==='string'&&validServiceModel(name)&&!name.startsWith('/')&&
      !/^(?:sk-|bearer|[a-z]:|[0-9a-f]{32,}$)|(?:api[-_]?key|token|password|secret)|\d+\.\d+\.\d+\.\d+/i.test(name))return name
  }
  return '未提供'
}

export function reportDocument(rows:ReportRow[],stability:StabilityResult[]=[],now=new Date(),expanded=false,startup='',showNames=false):ReportDocument{
  if(!rows.length&&!stability.length)throw Error('没有可导出的测试记录。')
  const modelIds=new Map([...new Set(rows.map(r=>r.model))].map((model,i)=>[model,`M${i+1}`]))
  const sections:Section[]=[]
  const label=(r:ReportRow)=>showNames?exportModelName(r):modelIds.get(r.model)??'—'
  if(rows.length)sections.push({heading:'运行总览',notes:['本次范围内的精度与性能运行按序号列出。验收按运行计次，不按用例编号去重。'],tables:[{headers:['序号','模型','类型','数据集 / 运行条件','状态','实测结果','绑定用例 / 来源'],rows:rows.map((r,i)=>[String(i+1),label(r),r.mode,[r.dataset,r.load].filter(Boolean).join(' · '),r.state,r.summary===r.state?'—':r.summary||'—',r.suite?(r.reused?'复用历史运行':'场景测量'):[r.acceptance.passed&&`通过 ${r.acceptance.passed}`,r.acceptance.failed&&`未通过 ${r.acceptance.failed}`,r.acceptance.measured&&`仅测量 ${r.acceptance.measured}`,r.acceptance.unverified&&`待核验 ${r.acceptance.unverified}`].filter(Boolean).join(' · ')||'—'])}]})
  const batch=rows.some(r=>r.taskIndex!=null)
  const items=testItems(rows)
  if(batch)for(const item of items){
    const summaryTable=suiteBatchTable(item.map(e=>e.row),expanded)
    if(summaryTable)sections.push({heading:'EvalScope 并发档位汇总',notes:[item[0].row.load.split(' · 并发')[0],'仅统计已核验的正式请求。E2E 吞吐包含输入与输出。'],
      tables:[{headers:summaryTable.headers,rows:summaryTable.rows}],charts:expanded?undefined:summaryTable.charts})
  }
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
  for(const item of items){
    const r=item[0].row
    const ref=`${item.length===1?'运行 '+(item[0].index+1):item.length+' 次运行'} · ${label(r)}`
    if(r.mode.includes('精度')){
      const section=accuracySection(r,acc++)
      section.heading+=' · '+ref
      sections.push(section)
    }
    else{
      const scene=r.suite?`${String(r.suite.config.lengths)||'自然'} → ${r.suite.config.output} token`:r.dataset
      const heading=`性能测试 ${++perf} · ${scene} · ${ref}`
      if(r.suite){
        if(!expanded&&batch)continue
        if(item.length===1)sections.push(suiteSection(r.suite,heading,r.summary,expanded))
        else{
          const formal=item.flatMap(e=>e.row.suite!.rows)
          const levels=[...new Set(item.map(e=>e.c))]
          const config={...r.suite.config,levels,warmup:'见各次运行'}
          const summary=`并发 ${levels.join(' / ')} · ${formal.length} 组正式测量，成功率 100%。`
          const section=suiteSection({config,rows:formal,highest:null},heading,summary,expanded)
          if(levels.length!==item.length){
            section.charts=[]
            const runs=item.flatMap(e=>e.row.suite!.rows.map(()=>e.index+1))
            const table=section.tables[0]
            table.headers[0]='运行 / '+table.headers[0]
            table.rows.forEach((values,i)=>{values[0]=runs[i]+' / '+values[0]})
          }
          section.notes.push(...item.map(({row,index,c})=>`运行 ${index+1} · 并发 ${c} · 每组正式 ${row.suite!.rows[0].count} · 预热 ${row.suite!.rows[0].warmupNum??row.suite!.config.warmup??'随档位调整'}`))
          sections.push(section)
        }
        continue
      }
      if(item.length>1){
        const parts=item.map(({row})=>performanceSection(row,heading,expanded))
        const tables=new Map<string,Section['tables'][number]>()
        parts.forEach((part,i)=>{
          for(const table of part.tables){
            const key=JSON.stringify(table.headers)
            const hasLevel=table.headers[0].startsWith('并发')
            const combined=tables.get(key)??{headers:hasLevel?['运行 / '+table.headers[0],...table.headers.slice(1)]:['运行 / 并发',...table.headers],rows:[]}
            for(const values of table.rows)combined.rows.push([`${item[i].index+1} / ${hasLevel?values[0]:item[i].c}`,...values.slice(hasLevel?1:0)])
            tables.set(key,combined)
          }
        })
        sections.push({heading,notes:item.map(e=>`运行 ${e.index+1} · ${e.row.load} · ${e.row.summary}`),tables:[...tables.values()]})
        continue
      }
      sections.push(performanceSection(r,heading,expanded))
    }
  }
  sections.push(...stability.map(stabilitySection))
  const service=serviceTemplate(startup)
  const commands=rows.flatMap((r,i)=>r.verified?r.commands?.map(command=>`运行 ${i+1} · ${command}`)??[]:[])
  if(stability.length)commands.push('长稳观测 · python3 stability-worker.py "${WORKER_PAYLOAD_BASE64:?}"')
  if(service)sections.push({heading:'服务启动命令（用户提供）',notes:[service,'仅保留可识别的启动方式及部分配置参数。'],tables:[]})
  if(commands.length)sections.push({heading:'测试驱动命令',notes:['根据已核验运行参数重建的脱敏模板。变量需按原环境补齐，每档使用对应的输入文件和独立工作目录。',...commands],tables:[]})
  const passed=rows.reduce((s,r)=>s+r.acceptance.passed,0),failed=rows.reduce((s,r)=>s+r.acceptance.failed,0),measured=rows.reduce((s,r)=>s+r.acceptance.measured,0),pending=rows.reduce((s,r)=>s+r.acceptance.unverified,0)
  return {title:batch?'昇腾大模型 POC 主任务测试结果明细':'昇腾大模型 POC 测试结果明细',subtitle:'测试结果与客户验收记录 · 脱敏导出版',generated:`生成时间 ${now.toISOString().slice(0,19).replace('T',' ')} UTC`,sections,
    summary:[...(batch?[`主任务共 ${rows.length} 组，未核验 ${rows.filter(r=>!r.verified).length} 组。未核验项不计入通过项。`]:[]),`已核验性能测试 ${perf} 项、精度测试 ${acc} 项，共 ${rows.filter(r=>r.verified).length} 次运行。另有 ${rows.filter(r=>!r.verified).length} 次未核验，长稳观测 ${stability.length} 条。`,...(passed+failed+measured+pending?[`运行内绑定验收计次：通过 ${passed}、未通过 ${failed}、仅测量 ${measured}、待核验 ${pending}。`,`判定项通过率：${percent(passed,passed+failed)}；运行项覆盖率：${percent(passed+failed+measured,passed+failed+measured+pending)}。该值不能代替按项目用例去重后的覆盖率。`]:[]),failed?'未通过记录需按其门槛复核，确认修复后再单独重测。':pending?'仍有待核验证据，不能宣称整体验收通过。':'本报告只描述已观测项目范围，不推断项目整体结果。'],
    footnotes:['模型和部署环境未被独立版本快照锁定；相同模型配置名不表示相同硬件、权重或部署状态。','长稳观测仅在勾选后附加，不作为通过项。',(showNames?'模型取自运行记录的服务名、模型标识或配置名。':'模型名称已匿名化。')+'不含运行编号、评测机地址、原始日志、题面或响应文本。','证据包中的 SHA-256 只校验导出文件完整性，不证明评测结果本身的真实性。']}
}
