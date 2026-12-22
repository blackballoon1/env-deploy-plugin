import {useEffect,useRef,useState} from 'react'
import type {projectTasks} from '../../dsh/domain/project-tasks.js'
import {TaskList} from './TaskCenter'

type Page=ReturnType<typeof projectTasks>
export function ProjectTasks({sessionId,configs,open,request}:{sessionId:string;configs:string[];open:(id:string)=>boolean;request:(url:string,options:RequestInit)=>Promise<any>}){
  const [page,setPage]=useState<Page>(),[error,setError]=useState(''),[busy,setBusy]=useState(false),[model,setModel]=useState('')
  const controller=useRef<AbortController|null>(null)
  const [at,setAt]=useState(''),[cursors,setCursors]=useState<string[]>([])
  useEffect(()=>()=>controller.current?.abort(),[])
  async function load(path:string[]=[]){
    if(controller.current)return
    const cursor=path.at(-1)
    const query=new AbortController();controller.current=query;setBusy(true);setError('')
    try{
      const data=await request('./evaluations',{method:'POST',headers:{'content-type':'application/json'},signal:query.signal,body:JSON.stringify({sessionId,action:'project_tasks',...(model&&{modelConfig:model}),...(cursor&&{cursor})})})
      if(query.signal.aborted)return
      if(data?.executes!==false||!Array.isArray(data.items))throw Error('当前 Host 不支持项目任务查询。')
      setPage(data);setAt(new Date().toISOString());setCursors(path)
    }catch(e){if(!query.signal.aborted)setError(e instanceof Error?e.message:'项目任务读取失败。')}
    finally{controller.current=null;if(!query.signal.aborted)setBusy(false)}
  }
  return <section className="tc-project">
    <p className="tc-note">跨会话只读查询，包含历史清单。其他会话不展示评测机、日志和产物。</p>
    <div className="tc-head"><select aria-label="模型范围" disabled={busy} value={model} onChange={event=>{setPage(undefined);setModel(event.target.value);setError('')}}><option value="">全部模型</option>{configs.map(name=><option key={name}>{name}</option>)}</select>
      <button className="secondary-button" disabled={busy} onClick={()=>void load()}>{busy?'查询中…':page?'刷新首页':'查询项目任务'}</button></div>
    {error&&<p role="alert" className="eval-error">{error}</p>}
    {page&&<><p role="status" className="tc-note">所选范围共 {page.total} 条 · 执行或停止中 {page.running} 条 · 快照 {new Date(at).toLocaleTimeString()}。下方统计和筛选仅限本页。</p>
      <TaskList rows={page.items} open={open} at={at}/>
      <div className="tc-actions"><button disabled={busy||!cursors.length} onClick={()=>void load(cursors.slice(0,-1))}>上一页</button>第 {cursors.length+1} 页
        <button disabled={busy||!page.nextCursor} onClick={()=>page.nextCursor&&void load([...cursors,page.nextCursor])}>下一页</button></div>
    </>}
  </section>
}
