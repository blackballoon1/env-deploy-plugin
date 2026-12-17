import {StrictMode,useEffect,useState} from 'react'
import {ChevronDown,Server} from 'lucide-react'
import {createRoot} from 'react-dom/client'
import {TestingPanel} from './TestingPanel'
import {PluginUpdates} from '../../../shared/PluginUpdates'
import {version} from '../../package.json'
import {appendDraft} from './draft-bridge'
import type {TargetMachine} from './evaluator-machine'
import './styles.css'
import './app.css'

function TestMachines({sessionId,onMachines}:{sessionId:string;onMachines:(m:TargetMachine[])=>void}){
  const [machines,setMachines]=useState<TargetMachine[]>([]),[form,setForm]=useState(false)
  const [host,setHost]=useState(''),[user,setUser]=useState(''),[port,setPort]=useState('22')
  const [secret,setSecret]=useState(''),[method,setMethod]=useState<'password'|'privateKey'>('password')
  const [status,setStatus]=useState(''),[busy,setBusy]=useState(false)
  const url='./test-machines?sessionId='+encodeURIComponent(sessionId)
  async function load(signal?:AbortSignal){
    try{
      const r=await fetch(url,{credentials:'same-origin',cache:'no-store',signal}),d=await r.json()
      if(!r.ok)throw Error(d.error??'查询评测机失败。')
      if(signal?.aborted)return
      const rows=d.machines??[]
      setMachines(rows);onMachines(rows)
    }catch(e){if(!signal?.aborted)setStatus(e instanceof Error?e.message:'查询评测机失败。')}
  }
  useEffect(()=>{const controller=new AbortController();void load(controller.signal);return()=>controller.abort()},[sessionId])
  async function update(target?:string){
    setBusy(true);setStatus('')
    try{
      const body=target?{sessionId,action:'remove',target}:{sessionId,hostname:host,username:user,port:Number(port),[method]:secret}
      const r=await fetch(url,{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},body:JSON.stringify(body)}),d=await r.json()
      if(!r.ok)throw Error(d.error??(target?'移除失败':'登记评测机失败。'))
      if(!target){setSecret('');setForm(false)}
      setStatus(target?'已解除绑定。':'评测机已登记到当前会话。');await load()
    }catch(e){setStatus(e instanceof Error?e.message:'更新评测机失败。')}finally{setBusy(false)}
  }
  return <>
    <button type="button" className="machine-toggle" aria-expanded={form} disabled={busy} onClick={()=>{setSecret('');setStatus('');setForm(!form)}}>
      <Server size={15}/>评测机 <span>{machines.length?`已绑定 ${machines.length} 台`:'未绑定'}</span><ChevronDown size={14}/>
    </button>
    {(form||status)&&<section className="test-machines">
    {form&&<form onSubmit={e=>{e.preventDefault();void update()}}>
      <p>请选择能访问待测模型服务的机器，用于运行 AISBench。</p>
      {machines.map(m=><div key={m.target}>{m.username}@{m.hostname}:{m.port}<button type="button" className="text-button" disabled={busy} onClick={()=>void update(m.target)}>解除绑定</button></div>)}
      <div className="preparation-fields">
        <label>主机名或 IP<input required value={host} onChange={e=>setHost(e.target.value)}/></label>
        <label>SSH 用户名<input required value={user} onChange={e=>setUser(e.target.value)}/></label>
        <label>端口<input required type="number" min={1} max={65535} value={port} onChange={e=>setPort(e.target.value)}/></label>
        <label>认证方式<select value={method} onChange={e=>{setSecret('');setMethod(e.target.value==='password'?'password':'privateKey')}}><option value="password">密码</option><option value="privateKey">私钥</option></select></label>
      </div>
      <label>{method==='password'?<>SSH 密码<input required type="password" autoComplete="off" value={secret} onChange={e=>setSecret(e.target.value)}/></>:<>SSH 私钥<textarea required value={secret} onChange={e=>setSecret(e.target.value)}/></>}</label>
      <p>仅绑定当前会话。凭据仅保存在内存中，插件重启后需重新登记。</p>
      <button className="primary-button" disabled={busy}>{busy?'处理中…':'登记评测机'}</button>
    </form>}
    {status&&<p role="status">{status}</p>}
    </section>}
  </>
}
function Workspace({sessionId}:{sessionId:string}){
  const [machines,setMachines]=useState<TargetMachine[]>([])
  return <div className="testing-app"><TestingPanel sessionId={sessionId} machines={machines}
    machineSettings={<><TestMachines sessionId={sessionId} onMachines={setMachines}/>
      <PluginUpdates kind="testing" version={version} sessionId={sessionId} appendDraft={appendDraft}/></>}
    refreshKey={machines.map(m=>m.target).join('|')}/></div>
}
function App(){
  const [sessionId,setSessionId]=useState('')
  useEffect(()=>{
    const origin=location.origin
    const receive=(e:MessageEvent)=>{
      if(e.origin!==origin||e.source!==parent||e.data?.type!=='model-testing:session'||typeof e.data.sessionId!=='string'||e.data.sessionId.length<1||e.data.sessionId.length>160)return
      setSessionId(e.data.sessionId)
    }
    addEventListener('message',receive);parent.postMessage({type:'model-testing:ready'},origin)
    return()=>removeEventListener('message',receive)
  },[])
  return sessionId?<Workspace key={sessionId} sessionId={sessionId}/>:<main role="status">等待 DSH 会话连接…</main>
}
createRoot(document.getElementById('root')!).render(<StrictMode><App/></StrictMode>)
