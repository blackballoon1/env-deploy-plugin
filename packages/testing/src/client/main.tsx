import {StrictMode,useEffect,useRef,useState} from 'react'
import {workbenchFetch} from './workbench-fetch'
import {ChevronDown,Server} from 'lucide-react'
import {createRoot} from 'react-dom/client'
import {TestingPanel} from './TestingPanel'
import {PluginUpdates} from '../../../shared/PluginUpdates'
import {version} from '../../package.json'
import {appendDraft} from './draft-bridge'
import {machineResponse,type TargetMachine} from './evaluator-machine'
import './styles.css'
import './app.css'

function TestMachines({sessionId,onMachines}:{sessionId:string;onMachines:(m:TargetMachine[])=>void}){
  const [machines,setMachines]=useState<TargetMachine[]>([]),[form,setForm]=useState(false)
  const [host,setHost]=useState(''),[user,setUser]=useState(''),[port,setPort]=useState('22')
  const [secret,setSecret]=useState(''),[method,setMethod]=useState<'password'|'privateKey'>('password')
  const [status,setStatus]=useState(''),[busy,setBusy]=useState(false)
  const url='./test-machines?sessionId='+encodeURIComponent(sessionId)
  const revision=useRef(0),activeCount=machines.filter(m=>m.maintenance).length
  async function load(signal?:AbortSignal){
    const request=++revision.current
    try{
      const r=await workbenchFetch(url,{signal})
      const d=await machineResponse(r,'list')
      if(signal?.aborted||request!==revision.current)return
      const rows=d.machines??[]
      setMachines(rows);onMachines(rows)
    }catch(e){if(!signal?.aborted&&request===revision.current)setStatus(e instanceof Error?e.message:'查询评测机失败。')}
  }
  useEffect(()=>{const controller=new AbortController();void load(controller.signal);return()=>controller.abort()},[sessionId])
  async function toggleMaintenance(machine:TargetMachine){
    const enabled=!machine.maintenance
    ++revision.current
    setBusy(true);setStatus(`正在更新 ${machine.hostname} 的运维权限…`)
    try{
      const body={sessionId,action:'maintenance',target:machine.target,bindingId:machine.bindingId,enabled}
      const r=await workbenchFetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
      const data=await machineResponse(r,'bind')
      if(data.machine.maintenance!==enabled||data.machine.bindingId!==machine.bindingId)throw Error('未确认授权状态，请刷新后核对。')
      const rows=machines.map(m=>m.bindingId===machine.bindingId?data.machine:m)
      setMachines(rows);onMachines(rows)
      setStatus(`${machine.username}@${machine.hostname}:${machine.port} ${enabled?'已开启当前会话运维。':'已关闭运维。已启动的远端进程可能仍在运行。'}`)
    }catch(e){setStatus(e instanceof Error?e.message:'更新运维权限失败。');await load()}
    finally{setBusy(false)}
  }
  async function update(target?:string){
    setBusy(true);setStatus('')
    try{
      const body=target?{sessionId,action:'remove',target}:{sessionId,hostname:host,username:user,port:Number(port),[method]:secret}
      const r=await workbenchFetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
      await machineResponse(r,target?'remove':'bind')
      if(!target){setSecret('');setForm(false)}
      setStatus(target?'已解除绑定。':'已登记，默认仅评测。如需安装 AISBench 或准备数据集，请展开「评测机」开启运维。');await load()
    }catch(e){setStatus(e instanceof Error?e.message:'更新评测机失败。')}finally{setBusy(false)}
  }
  return <>
    <button type="button" className="machine-toggle" aria-expanded={form} disabled={busy} onClick={()=>{setSecret('');setStatus('');setForm(!form);if(!form)void load()}}>
      <Server size={15}/>评测机 <span>{machines.length?`已绑定 ${machines.length} 台`:'未绑定'}{activeCount?` · 运维已开启 ${activeCount} 台`:''}</span><ChevronDown size={14}/>
    </button>
    {(form||status)&&<section className="test-machines">
    {status&&<p role="status">{status}</p>}
    {form&&<form onSubmit={e=>{e.preventDefault();void update()}}>
      <p>请选择能访问待测模型服务的机器。</p>
      {!!machines.length&&<p>默认仅评测。开启运维后，当前会话的 AI 可用该账号执行任意远程命令、运行安装脚本，并在评测机与工作区之间传输文件。请仅对可信机器开启，用完关闭。</p>}
      {machines.map(m=><div key={m.target}>
        <span>{m.username}@{m.hostname}:{m.port} · {m.maintenance?'运维已开启':'仅评测'}</span>
        <button type="button" className="text-button" disabled={busy||!m.bindingId} onClick={()=>void toggleMaintenance(m)}>{m.maintenance?'关闭运维':'开启运维'}</button>
        <button type="button" className="text-button" disabled={busy} onClick={()=>void update(m.target)}>解除绑定</button>
      </div>)}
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
