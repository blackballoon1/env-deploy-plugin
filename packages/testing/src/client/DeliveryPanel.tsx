import {useRef,useState} from 'react'
import {acceptanceReport} from './acceptance-report'
import {reportDocument,serviceTemplate,type ReportDocument} from './report-reports'
import {makeDocx} from './delivery-docx'
import {makePdf} from './delivery-pdf'
import {makeXlsx} from './delivery-xlsx'
import {storeZip} from '../../dsh/shared/delivery-zip.js'
import type {ReportRow} from './report-model'
import type {StabilityResult} from './stability-plan'

const formats={html:'模型上架验收报告（HTML）',xlsx:'Excel 报告',docx:'Word 报告',pdf:'PDF 报告',zip:'脱敏证据包'}
type Format=keyof typeof formats
const mime={html:'text/html;charset=utf-8',xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',pdf:'application/pdf',zip:'application/zip'}
export async function archive(report:ReportDocument){
  const files:Record<string,Uint8Array>={'report.xlsx':makeXlsx(report),'report.docx':makeDocx(report),'report.pdf':await makePdf(report),'evidence.json':new TextEncoder().encode(JSON.stringify(report,null,2))}
  const hashes=[]
  for(const [name,bytes] of Object.entries(files)){
    const digest=await crypto.subtle.digest('SHA-256',new Uint8Array(bytes))
    hashes.push(Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('')+'  '+name)
  }
  return storeZip({...files,'SHA256SUMS':hashes.join('\n')+'\n'})
}
export function DeliveryPanel({rows,stability,batch,selected,expanded}:{expanded?:boolean;batch?:boolean;selected?:boolean;rows:ReportRow[];stability:StabilityResult[]}){
  const [include,setInclude]=useState(false),[message,setMessage]=useState(''),[busy,setBusy]=useState(false)
  const [detailed,setDetailed]=useState(false)
  const [anonymous,setAnonymous]=useState(false)
  const [startup,setStartup]=useState('')
  const preview=serviceTemplate(startup)
  const lock=useRef(false)
  async function save(format:Format){
    if(lock.current)return
    lock.current=true;setBusy(true);setMessage('正在本地生成文件…')
    let downloading=false
    try{
      const report=reportDocument(rows,include?stability:[],new Date(),format==='html'||(expanded??detailed),startup,format!=='zip'&&!anonymous)
      const html=format==='html'?acceptanceReport(report,rows):null
      const bytes=html?new TextEncoder().encode(html.content):format==='xlsx'?makeXlsx(report):format==='docx'?makeDocx(report):format==='pdf'?await makePdf(report):await archive(report)
      downloading=true
      const url=URL.createObjectURL(new Blob([new Uint8Array(bytes)],{type:mime[format]}))
      try{
        const a=document.createElement('a');a.href=url;a.download=html?.filename??`POC-${batch?'主任务':''}测试结果明细-${new Date().toISOString().slice(0,19).replaceAll(':','-')}.${format}`;a.click()
        setMessage(`已请求下载${formats[format]}。请在浏览器中核实保存结果。`)
      }finally{window.setTimeout(()=>URL.revokeObjectURL(url),30000)}
    }catch(error){setMessage(downloading?'文件已生成，但无法发起下载。请检查浏览器下载权限。':`${formats[format]}生成失败：${error instanceof Error?error.message:'请核对报告数据后重试。'}`)}
    finally{lock.current=false;setBusy(false)}
  }
  return <details className="prefix-insight" open={batch}><summary>报告导出 · 测试结果明细与模型上架验收报告</summary>
    <p>{batch?'主任务':selected?'已勾选':'当前筛选'} {rows.length} 轮，合并为一份报告，Excel 使用一个页签。同场景固定并发按档位汇总，验收按运行计次。附已核验运行的脱敏测试驱动命令，不含原始日志。PDF 为图片版；证据包包含 Excel、Word、PDF、结构化摘要与 SHA-256 清单。</p>
    <details><summary>附服务启动命令（可选）</summary>
      <p>仅填写本报告各轮共用的 vLLM 或 SGLang 启动命令，请先移除密钥。仅在本页处理，导出内容以预览为准。</p>
      <textarea aria-label="服务启动命令" rows={3} style={{width:'100%'}} disabled={busy} value={startup} maxLength={8192} placeholder="vllm serve MODEL --tensor-parallel-size 8" onChange={e=>setStartup(e.target.value)}/>
      {startup.trim()&&(preview?<pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>脱敏预览 · {preview}</pre>:<p role="alert">未识别启动方式，此命令将省略。请从 vllm serve 或 python -m 启动行开始填写。</p>)}
    </details>
    {expanded===undefined&&rows.some(r=>r.mode.includes('性能')||r.suite||r.samples)&&<label><input type="checkbox" checked={detailed} onChange={e=>setDetailed(e.target.checked)}/>导出详细指标</label>}
    {stability.length>0&&<label><input type="checkbox" checked={include} disabled={busy} onChange={e=>setInclude(e.target.checked)}/>另附{selected?'勾选的':'本会话全部'}长稳观测（{stability.length} 轮）</label>}
    <label><input type="checkbox" checked={anonymous} disabled={busy} onChange={e=>setAnonymous(e.target.checked)}/>隐藏模型名（默认显示服务名、模型标识或配置名，证据包始终匿名）</label>
    <h4>测试结果明细</h4>
    <div className="rc-bar">{(Object.keys(formats) as Format[]).filter(f=>f!=='html').map(format=><button className="secondary-button" key={format} type="button" disabled={busy||(!rows.length&&!(include&&stability.length))} onClick={()=>void save(format)}>{formats[format]}</button>)}</div>
    <h4>模型上架验收报告</h4>
    <p>按已选运行汇总结论、完整指标与待复核项。单文件 HTML 可离线打开、打印为 PDF。</p>
    <button className="secondary-button" type="button" disabled={busy||!rows.length} onClick={()=>void save('html')}>{formats.html}</button>
    {message&&<p role="status">{message}</p>}
  </details>
}
