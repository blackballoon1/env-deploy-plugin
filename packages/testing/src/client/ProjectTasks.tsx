import {useEffect,useRef,useState} from 'react'
import type {projectTasks} from '../../dsh/domain/project-tasks.js'

type Page=ReturnType<typeof projectTasks>
const states:Record<string,string>={running:'执行中',stopping:'等待停止',cancelled:'已停止',failed:'失败',incomplete:'证据不完整',completed:'已完成'}
const types:Record<string,string>={accuracy:'精度',performance:'性能',stability:'长稳'}
const labels:Record<string,string>={fixed_prefix:'定长对照',ramp:'SLA 摸高',evalscope_prompt:'重复提示词'}
const phases:Record<string,string>={submitted:'已提交',preflight:'预检',evaluating:'评测',collecting:'核验'}
function elapsed(start:string,end?:string){
  if(!end)return '—'
  const seconds=Math.floor((Date.parse(end)-Date.parse(start))/1000)
  if(!Number.isFinite(seconds)||seconds<0)return '—'
  return `${Math.floor(seconds/60)} 分 ${seconds%60} 秒`
}
export function ProjectTasks({sessionId,configs,open,request}:{sessionId:string;configs:string[];open:(id:string)=>boolean;request:(url:string,options:RequestInit)=>Promise<any>}){
  const [page,setPage]=useState<Page>(),[error,setError]=useState(''),[busy,setBusy]=useState(false),[model,setModel]=useState('')
  const controller=useRef<AbortController|null>(null)
  const [at,setAt]=useState('')
  useEffect(()=>()=>controller.current?.abort(),[])
  async function load(cursor?:string){
    if(controller.current)return
    const query=new AbortController();controller.current=query;setBusy(true);setError('')
    try{
      const data=await request('./evaluations',{method:'POST',headers:{'content-type':'application/json'},signal:query.signal,body:JSON.stringify({sessionId,action:'project_tasks',...(model&&{modelConfig:model}),...(cursor&&{cursor})})})
      if(query.signal.aborted)return
      if(data?.executes!==false||!Array.isArray(data.items))throw Error('当前 Host 不支持项目任务查询。')
      setPage(data);setAt(new Date().toISOString())
    }catch(e){if(!query.signal.aborted)setError(e instanceof Error?e.message:'项目任务读取失败。')}
    finally{controller.current=null;if(!query.signal.aborted)setBusy(false)}
  }
  return <section className="surface"><h2>项目任务 · 跨会话</h2>
    <p>只读查询同项目的运行摘要，包含历史清单。其他会话不展示评测机、日志和产物，不继承运行权限。</p>
    <div className="preparation-fields"><label>模型范围<select disabled={busy} value={model} onChange={event=>{setPage(undefined);setModel(event.target.value);setError('')}}><option value="">全部模型</option>{configs.map(name=><option key={name}>{name}</option>)}</select></label>
      <button className="secondary-button" type="button" disabled={busy} onClick={()=>void load()}>{busy?'查询中…':page?'刷新首页':'查询项目任务'}</button></div>
    {error&&<p role="alert" className="eval-error">{error}</p>}
    {page&&<><p role="status">共 {page.total} 条 · 执行中 {page.running} 条 · 快照 {new Date(at).toLocaleTimeString()}</p>
      {page.items.map(row=><details className="batch-record" key={row.runId}><summary>{states[row.status]} · {row.modelConfig??'未知模型'} · {types[row.testType]} / {labels[row.dataset]??row.dataset}<span>{row.currentSession?'本会话':'其他会话'} · {row.currentCatalog?'当前清单':'历史或未绑定清单'} · {new Date(row.createdAt).toLocaleString()}</span></summary>
        <div className="batch-body"><p>{row.engine??'工具未知'} · {row.status==='running'&&row.phase?`${phases[row.phase]} · `:''}耗时 {elapsed(row.createdAt,row.status==='running'?at:row.finishedAt)}</p><code>{row.runId}</code>
          {row.currentSession&&<button className="secondary-button" onClick={()=>{if(!open(row.runId))setError('该记录不在本会话最近列表，请在原会话按运行 ID 查询。')}}>打开记录</button>}</div>
      </details>)}
      {page.nextCursor&&<button type="button" disabled={busy} className="secondary-button" onClick={()=>void load(page.nextCursor)}>下一页</button>}
    </>}
  </section>
}
