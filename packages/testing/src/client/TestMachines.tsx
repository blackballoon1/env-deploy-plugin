import {useEffect,useRef,useState} from 'react'
import {ChevronDown,Server} from 'lucide-react'
import {workbenchFetch} from './workbench-fetch'
import {machineResponse,type TargetMachine} from './evaluator-machine'

type SavedLogin=TargetMachine&{revision:string}
export function TestMachines({sessionId,onMachines}:{sessionId:string;onMachines:(m:TargetMachine[])=>void}){
  const [machines,setMachines]=useState<TargetMachine[]>([]),[form,setForm]=useState(false)
  const [host,setHost]=useState(''),[user,setUser]=useState(''),[port,setPort]=useState('22')
  const [secret,setSecret]=useState(''),[method,setMethod]=useState<'password'|'privateKey'>('password')
  const [status,setStatus]=useState(''),[busy,setBusy]=useState(false)
  const [saved,setSaved]=useState<SavedLogin[]>([]),[canRemember,allowRemember]=useState(false),[remember,setRemember]=useState(false)
  const available=saved.filter(s=>!machines.some(m=>m.target===s.target))
  const url='./test-machines?sessionId='+encodeURIComponent(sessionId)
  const revision=useRef(0),activeCount=machines.filter(m=>m.maintenance).length
  async function load(signal?:AbortSignal){
    const request=++revision.current
    try{
      const r=await workbenchFetch(url+'&saved=1',{signal})
      const d=await machineResponse(r,'list')
      if(signal?.aborted||request!==revision.current)return
      const rows=d.machines??[]
      setSaved(d.saved??[]);allowRemember(d.canRemember===true)
      if(d.loginUnavailable)setStatus('无法读取已保存的登录，请检查 DSH 配置目录权限。仍可手动登记。')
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
  async function loginRequest(action:'restore'|'forget'|'remember',m:TargetMachine){
    const body={sessionId,action,target:m.target,bindingId:m.bindingId,revision:'revision' in m?m.revision:undefined}
    const response=await workbenchFetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
    return machineResponse(response,action==='restore'?'bind':action==='forget'?'remove':'remember')
  }
  async function manage(action:'restore'|'forget'|'remember',m:TargetMachine){
    ++revision.current
    setBusy(true);setStatus(action==='restore'?'正在连接评测机…':'正在更新保存的登录…')
    try{
      await loginRequest(action,m)
      setStatus({restore:'已重新连接，仅评测。需要运维时请单独开启。',forget:'已删除保存的登录。',remember:'已用当前 Windows 账户加密保存登录。'}[action])
    }catch(e){setStatus(e instanceof Error?e.message:'操作失败，请重试。')}
    finally{await load();setBusy(false)}
  }
  async function update(target?:string){
    ++revision.current
    setBusy(true);setStatus('')
    try{
      const body=target?{sessionId,action:'remove',target}:{sessionId,hostname:host,username:user,port:Number(port),[method]:secret}
      const r=await workbenchFetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
      const result=await machineResponse(r,target?'remove':'bind')
      if(!target){
        setSecret('');setForm(false);setRemember(false)
        if(canRemember&&remember){
          try{await loginRequest('remember',result.machine);setStatus('已登记，并用当前 Windows 账户加密保存登录。')}
          catch{setStatus('已登记，未确认登录保存成功。请在评测机列表核对。')}
          await load();return
        }
      }
      setStatus(target?'已解除绑定。':'已登记。测性能时可直接填写服务地址。');await load()
    }catch(e){setStatus(e instanceof Error?e.message:'更新评测机失败。');await load()}finally{setBusy(false)}
  }
  return <>
    <button type="button" className="machine-toggle" aria-expanded={form} disabled={busy} onClick={()=>{setSecret('');setRemember(false);setStatus('');setForm(!form);if(!form)void load()}}>
      <Server size={15}/>评测机 <span>{machines.length?`已绑定 ${machines.length} 台`:'未绑定'}{available.length>0&&` · 可重连 ${available.length} 台`}{activeCount?` · 运维已开启 ${activeCount} 台`:''}</span><ChevronDown size={14}/>
    </button>
    {(form||status)&&<section className="test-machines">
    {status&&<p role="status">{status}</p>}
    {form&&<form onSubmit={e=>{e.preventDefault();void update()}}>
      {available.map(s=><div key={s.target}>
        <span>{s.username}@{s.hostname}:{s.port} · 已保存</span>
        <button type="button" disabled={busy} className="secondary-button" onClick={()=>void manage('restore',s)}>重新连接</button>
        <button type="button" disabled={busy} className="text-button" onClick={()=>void manage('forget',s)}>忘记登录</button>
      </div>)}
      {!!machines.length&&<p>默认仅评测。开启运维后，当前会话的 AI 可用该账号执行任意远程命令、运行安装脚本，并在评测机与工作区之间传输文件。请仅对可信机器开启，用完关闭。</p>}
      {machines.map(m=>{
        const login=saved.find(s=>s.target===m.target)
        return <div key={m.target}>
        <span>{m.username}@{m.hostname}:{m.port} · {m.maintenance?'运维已开启':'仅评测'}</span>
        {canRemember&&<button type="button" className="text-button" disabled={busy} onClick={()=>login?void manage('forget',login):void manage('remember',m)}>{login?'忘记登录':'记住登录'}</button>}
        <button type="button" className="text-button" disabled={busy||!m.bindingId} onClick={()=>void toggleMaintenance(m)}>{m.maintenance?'关闭运维':'开启运维'}</button>
        <button type="button" className="text-button" disabled={busy} onClick={()=>void update(m.target)}>{login?'解除绑定并忘记':'解除绑定'}</button>
      </div>})}
      <div className="preparation-fields">
        <label>主机名或 IP<input required value={host} onChange={e=>setHost(e.target.value)}/></label>
        <label>SSH 用户名<input required value={user} onChange={e=>setUser(e.target.value)}/></label>
        <label>端口<input required type="number" min={1} max={65535} value={port} onChange={e=>setPort(e.target.value)}/></label>
        <label>认证方式<select value={method} onChange={e=>{setSecret('');setMethod(e.target.value==='password'?'password':'privateKey')}}><option value="password">密码</option><option value="privateKey">私钥</option></select></label>
      </div>
      <label>{method==='password'?<>SSH 密码<input required type="password" autoComplete="off" value={secret} onChange={e=>setSecret(e.target.value)}/></>:<>SSH 私钥<textarea required value={secret} onChange={e=>setSecret(e.target.value)}/></>}</label>
      {canRemember?<><div><label><input type="checkbox" checked={remember} onChange={e=>setRemember(e.target.checked)}/> 记住登录（仅当前会话）</label></div>
        <p>默认仅保存在内存。记住后由 DSH Host 当前 Windows 账户加密保存密码或私钥，重启后可在本会话重新连接。共享账户请勿保存。</p></>:<p>仅绑定当前会话。凭据仅保存在内存中，插件重启后需重新登记。</p>}
      <button className="primary-button" disabled={busy}>{busy?'处理中…':'登记评测机'}</button>
    </form>}
    </section>}
  </>
}
