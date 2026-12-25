import {acceptanceStyle} from './acceptance-style'
import type {ReportDocument} from './report-reports'
import type {ReportRow} from './report-model'

type Section=ReportDocument['sections'][number]
type Table=Section['tables'][number]
const esc=(s:string)=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('{','&#123;').replaceAll('}','&#125;')
const para=(s:string)=>'<p class="lede">'+esc(s)+'</p>'
const metric=(label:string,value:string|number)=>'<div class="kpi"><div class="n">'+esc(String(value))+'</div><div class="l">'+esc(label)+'</div></div>'
function card(title:string,summary:string,kpis:string,body:string){
  return '<section class="card"><h2>'+esc(title)+'</h2><div class="tsum"><b>结论：</b>'+esc(summary)+'</div><div class="kpis">'+kpis+'</div>'+body+'</section>'
}
function table({headers,rows}:Table){
  // Repeat identifying columns when splitting wide percentile tables for print.
  const fixed=headers.length>9&&headers[0]==='运行序号'?3:1
  const parts=[]
  const output=headers.indexOf('输出 tok/s')
  const highest=output<0?null:Math.max(...rows.map(r=>Number(r[output])).filter(Number.isFinite))
  const width=headers.some(h=>h.startsWith('TTFT ms avg'))?5:6
  for(let start=fixed;start<headers.length;start+=width){
    const select=(r:string[])=>headers.length<=9?r:[...r.slice(0,fixed),...r.slice(start,start+width)]
    parts.push('<div class="scroll"><table><thead><tr>'+select(headers).map(h=>'<th>'+esc(h)+'</th>').join('')+
      '</tr></thead><tbody>'+rows.map(r=>(highest!=null&&Number(r[output])===highest?'<tr class="peak">':'<tr>')+select(r).map(v=>'<td>'+esc(v)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>')
    if(headers.length<=9)break
  }
  return parts.join('')
}
function detail(section:Section){
  return '<h3 class="sec">'+esc(section.heading)+'</h3>'+section.notes.map(s=>para(s.replace('曲线按首轮实测顺序绘制，横轴为并发。',''))).join('')+section.tables.map(table).join('')
}
function commands(section:Section){
  return '<h3>'+esc(section.heading)+'</h3>'+section.notes.map(line=>{
    const offset=line.search(/(?:evalscope |python3? |ais_bench |vllm )/)
    if(offset<0)return para(line)
    return para(line.slice(0,offset))+'<pre class="code">'+esc(line.slice(offset))+'</pre>'
  }).join('')
}

export function acceptanceReport(doc:ReportDocument,rows:ReportRow[]){
  const overview=doc.sections.find(s=>s.heading==='运行总览')
  if(!overview||!rows.length)throw Error('请先选择测试运行。')
  const models=[...new Set(overview.tables[0].rows.map(r=>r[1]))]
  const title=(models.length===1?models[0]:'多模型')+'-模型上架验收测试报告'
  const dates=rows.map(r=>r.time).filter(Number.isFinite).sort((a,b)=>a-b)
  const time=[...new Set(dates.map(t=>new Date(t).toISOString().slice(0,19).replace('T',' ')))]
  const period=time.length?[time[0],...time.slice(1).slice(-1)].join(' 至 ')+' UTC':'未记录'
  const verified=rows.filter(r=>r.verified),pending=rows.length-verified.length
  const failed=rows.reduce((n,r)=>n+r.acceptance.failed,0)
  const unchecked=rows.reduce((n,r)=>n+r.acceptance.unverified,0)
  const points=verified.flatMap(r=>r.suite?.rows??[])
  const exceeded=points.filter(p=>p.pass===false).length
  const concerns=failed||unchecked||pending||exceeded
  const warmups=rows.flatMap((r,i)=>r.suite?.separateWarmup?['运行 '+(i+1)+' 为 '+r.suite.separateWarmup+' 次']:[])
  const warmupNote=warmups.length?para('独立预热请求不计入正式结果。以下命令仅展示正式阶段，原生预热参数为 0 的运行可能另有预热阶段。'+warmups.join('，')+'。'):''
  const intro=doc.sections.filter(s=>/^(服务启动|测试驱动)/.test(s.heading)).map(commands).join('')
  const example=points.length?`<h3>服务调用示例（脱敏模板）</h3>
<pre class="code">curl -sS -w '\\n[http=%{http_code}]\\n' "$SERVICE_URL" -H "Authorization: Bearer $API_KEY" -H "Content-Type: application/json" --data '{"model":"MODEL_ID","messages":[{"role":"user","content":"你好"}],"stream":true}'</pre>`+para('请替换模型与环境变量。预期 HTTP 200 并返回流式内容，示例未作为功能用例执行。'):''
  const chapters=[card('测试概述与运行环境',doc.summary.join(' '),
    metric('运行次数',rows.length)+metric('证据已核验',verified.length)+metric('待核验运行',pending),
    table({headers:['项目','本次记录'],rows:[['模型',models.join('、')],['测试范围',[...new Set(rows.map(r=>r.mode))].join('、')],
      ['运行创建时间',period],['容器镜像与硬件','不适用（运行记录未提供部署快照）'],['服务启动配置',doc.sections.some(s=>s.heading.startsWith('服务启动'))?'见下方脱敏模板':'不适用（未提供启动脚本）'],
      ['上下文与最大 / 默认输出','未记录服务限制，测试指定的长度仅代表本次负载'],['服务地址与密钥','不披露'] ]})+
    detail(overview)+example+warmupNote+intro)]
  for(const [title,pattern] of [
    ['用例验收明细',/^用例验收/],['性能测试',/^(性能测试|EvalScope 并发|摸高结果)/],
    ['精度测试',/^精度验收/],['长稳观测',/^长稳报告/]
  ] as const){
    const sections=doc.sections.filter(s=>pattern.test(s.heading))
    if(!sections.length)continue
    let summary=sections[0].notes[0],kpis=metric('记录数',sections.length)
    if(title==='性能测试'){
      const count=verified.filter(r=>r.mode.includes('性能')||r.suite||r.samples).length
      summary='已核验 '+count+' 次性能运行。各场景单独统计，未设门槛的档位只记录测量值。平均输入与输出的单位为 token。'
      kpis=metric('性能运行',count)
      if(points.length){
        const peak=points.reduce((a,b)=>a.throughput>=b.throughput?a:b)
        const max=Math.max(...points.map(p=>p.c))
        summary+=' EvalScope 实测输出吞吐峰值为 '+Number(peak.throughput.toFixed(3))+' tok/s，对应并发 '+peak.c+'。表中加粗行表示各表的输出吞吐峰值，不能据此判定 SLA 达标。'
        kpis+=metric('最大实测并发',max)+metric('正式请求数',points.reduce((n,p)=>n+p.count,0))+metric('超限档次',exceeded)
      }
    }else if(title==='精度测试'){
      summary='按数据集逐轮展示准确率与判定条件，未设门槛的成绩仅供参考。'
      kpis=verified.filter(r=>r.mode.includes('精度')).map(r=>metric(r.dataset,r.metrics[0].value+'%')).join('')
    }else if(title==='用例验收明细'){
      kpis=metric('绑定用例计次',sections[0].tables[0].rows.length)+metric('未通过',failed)+metric('待核验',unchecked)
    }else summary='长稳观测仅作补充，不计入验收通过项。'
    chapters.push(card(title,summary,kpis,sections.map(detail).join('')))
  }
  const issues=rows.flatMap((r,i)=>{
    const over=r.suite?.rows.filter(p=>p.pass===false).map(p=>p.c)??[]
    if(r.verified&&!r.acceptance.failed&&!r.acceptance.unverified&&!over.length)return []
    return ['<div class="issue warn">运行 '+(i+1)+' · '+esc(r.state)+' · 未通过 '+r.acceptance.failed+' 项，待核验 '+r.acceptance.unverified+' 项。'+
      (over.length?'超限并发 '+over.join('、')+'。':'')+'请核对运行证据和判据后再决定是否重测。</div>']
  })
  chapters.push(card('问题与风险汇总',concerns?'存在未通过、超限或待核验记录，请逐项复核。':'本次仅覆盖所选运行，不能据此判定项目整体验收通过。',
    metric('需复核运行',issues.length)+metric('未通过用例计次',failed),issues.join('')+doc.footnotes.slice(0,3).map(para).join('')+
    '<details><summary>查看脱敏运行证据摘要</summary><pre class="evidence">'+esc(overview.tables[0].rows.map(r=>r.join(' · ')).join('\n'))+'</pre></details>'))
  const content=`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>${acceptanceStyle}
tr.peak td{font-weight:700;background:#eef4ff}.scroll{overflow:auto}h1,th,pre.code{overflow-wrap:anywhere}pre.code{white-space:pre-wrap}
@media print{@page{size:A4 landscape;margin:12mm}section.card{break-inside:auto;padding:8px}.scroll{overflow:visible}tr,pre,h2,h3{break-inside:avoid}th,td{padding:5px}header.hero{print-color-adjust:exact}h2,h3{break-after:avoid}}
</style></head><body><main class="wrap"><header class="hero"><h1>${esc(title)}</h1>
<div class="sub">POC 测试 · v1.0 · ${esc(doc.generated)}</div><div class="meta">${esc(models.join('、'))}</div>
<div class="docref"><span class="badge ${concerns?'warn':'skip'}">${concerns?'待复核':'范围说明'}</span> 仅按已记录的门槛判定，未设置统一上架判据。</div></header>
${chapters.join('\n')}<footer>本报告不含任何访问密钥 · 数据来源：DSH POC 测试运行记录 · 测试时间 ${esc(period)}（运行创建时间）</footer></main></body></html>`
  return {content,filename:title.replace(/[/:]/g,'-')+'v1.0.html'}
}
