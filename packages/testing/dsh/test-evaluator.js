import {evalscopeLauncher} from './evalscope-launcher.js'
import {trackedWorker} from './infrastructure/ssh/tracked-worker.js'
import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {validateSshCredential, validateSshEndpoint, validateTarget} from './domain/ssh-target.js'
import {createSsh2Backend} from './infrastructure/ssh/ssh2-backend.js'
import {workbenchTargetId} from './infrastructure/ssh/ssh-workbench-store.js'

import {workerFiles as workers, interpreterFor} from './domain/evaluation-engines.js'
import {createMaintenance} from './poc-maintenance.js'
import {evaluatorLogins} from './infrastructure/storage/evaluator-logins.js'

// The public ID matches historical runs. Each authentication gets its own pool
// generation. Saved logins never restore a binding or maintenance grant by themselves.
export function createTestEvaluator({createClient,onRegistered,profileDir,logins=evaluatorLogins(profileDir)} = {}) {
  const ssh = createSsh2Backend({createClient, quota:{maxChannels:4,maxLogChannels:1,maxQueued:8,maxLogQueued:2}})
  const sessions = new Map(), pending = new Set()
  let disposed = false
  const targets = {get(sessionId) {
    return Array.from(sessions.get(sessionId)?.values() ?? [], ({record,maintenance}) => ({...record,maintenance:!!maintenance}))
  }}

  async function register(request, sessionId, {signal} = {}) {
    return enroll(request,sessionId,signal)
  }
  async function enroll(request,sessionId,signal,saved) {
    if (disposed || typeof sessionId !== 'string' || !sessionId) throw Error('需要有效的当前会话。')
    const endpoint = validateSshEndpoint({...request,port:request.port ?? 22})
    const credential = validateSshCredential(request)
    const target = workbenchTargetId(endpoint), key = JSON.stringify([sessionId,target])
    if (pending.has(key) || sessions.get(sessionId)?.has(target)) throw Error('当前会话正在登记或已绑定该评测机。')
    let fingerprint=saved?.fingerprint
    const connection = {hostname:endpoint.hostname,port:endpoint.port,user:endpoint.username,connectionId:randomUUID(),readCredential:()=>credential,
      verifyHost(hash){
        if(!/^[a-f0-9]{64}$/.test(hash))return false
        fingerprint??=hash
        return hash===fingerprint
      },fingerprint:()=>fingerprint}
    pending.add(key)
    try {
      const record=await ssh.enroll(connection,credential,{signal,commit() {
        if (disposed) throw Error('测试插件已停用。')
        if(saved&&!logins.list(sessionId).some(r=>r.target===target&&r.revision===saved.revision))throw Error('登录已失效。')
        const rows = sessions.get(sessionId) ?? new Map()
        const record = {target,...endpoint,bindingId:randomUUID()}
        rows.set(target,{record,connection})
        sessions.set(sessionId,rows)
        return {record:{...record,status:'ready'},connection}
      }})
      if(onRegistered)await onRegistered(sessionId).catch(()=>{})
      return record
    } finally { pending.delete(key) }
  }

  function savedLogins(session){
    try{return {canRemember:!!logins,saved:logins?.list(session)??[]}}
    catch{return {canRemember:false,saved:[],loginUnavailable:true}}
  }
  async function loginAction(session,{action,target,bindingId,revision},signal){
    if(!logins||disposed||!session)throw Error('登录保护不可用。')
    validateTarget(target)
    if(action==='remember'){
      const binding=sessions.get(session)?.get(target)
      if(!binding||binding.record.bindingId!==bindingId||!binding.connection.fingerprint())throw Error('请重新核对绑定。')
      const {record,connection}=binding
      const prior=()=>logins.list(session).find(row=>row.target===target)?.revision
      const previous=prior()
      await logins.save(session,record,connection.readCredential(),connection.fingerprint(),()=>{
        if(disposed||sessions.get(session)?.get(target)!==binding||prior()!==previous)throw Error('绑定已改变。')
      },signal)
      return {remembered:true}
    }
    if(typeof revision!=='string'||!revision)throw Error('请刷新登录列表。')
    if(action==='forget'){
      logins.forget(session,target,revision)
      return {removed:true}
    }
    if(action!=='restore')throw Error('无效的登录操作。')
    const {request,fingerprint}=await logins.read(session,target,revision,signal)
    return {machine:await enroll(request,session,signal,{fingerprint,revision})}
  }

  async function requestStabilityStop(sessionId,target,{runId,port,signal}={}) {
    if(disposed)throw Error('测试插件已停用。')
    const binding=sessions.get(sessionId)?.get(validateTarget(target))
    if(!binding||binding.record.port!==port)throw Error('当前会话未授权该长稳目标或端口。')
    return ssh.requestStabilityStop(binding.connection,{runId,sessionId,port,signal})
  }

  function setMaintenance(sessionId,target,bindingId,enabled) {
    const binding=sessions.get(sessionId)?.get(target)
    if(!binding || binding.record.bindingId!==bindingId || typeof enabled!=='boolean') throw Error('评测机绑定已变更。')
    if(enabled) binding.maintenance ??= createMaintenance(ssh,binding.connection)
    else {binding.maintenance?.close(); delete binding.maintenance}
    return {...binding.record,maintenance:enabled}
  }

  function maintenance(sessionId,target,bindingId) {
    const binding=sessions.get(sessionId)?.get(target)
    if(!binding) throw Error('请先在当前会话登记该 POC 评测机。')
    if(bindingId!==undefined&&binding.record.bindingId!==bindingId)throw Error('评测机绑定已变更。')
    if(!binding.maintenance) throw Error('请由用户在「POC 测试 → 评测机」为该机器开启运维，无需接入部署工作台。')
    return binding.maintenance
  }

  function remove(sessionId,target) {
    const rows = sessions.get(sessionId), binding = rows?.get(target)
    if (!binding) throw Error('评测机不属于当前会话。')
    binding.maintenance?.close()
    rows.delete(target)
    if (!rows.size) sessions.delete(sessionId)
    ssh.revoke(binding.connection)
    logins?.forget(sessionId,target)
  }

  async function run(target,script,payload,{sessionId,port,signal,kind,tracking,bindingId,interpreter='python3'} = {}) {
    const binding = sessions.get(sessionId)?.get(validateTarget(target))
    if (!binding || binding.record.port !== port || (bindingId && bindingId!==binding.record.bindingId)) throw Error('当前会话未授权该评测机或端口。')
    const python = interpreterFor(kind)
    if (interpreter!==python || !Object.hasOwn(workers,kind) || script!==await readFile(workers[kind],'utf8')) throw Error('仅允许内置评测 worker 和受信解释器。')
    if (sessions.get(sessionId)?.get(target)!==binding) throw Error('评测机授权已变更。')
    if(kind==='evalscope'&&python==='python3'&&!payload.discoverModels)script=evalscopeLauncher(script)
    if(tracking)script=trackedWorker(script,payload,tracking)
    return ssh.runWorker(binding.connection,{script,payload,interpreter,inspectOnly:kind.startsWith('inspect_')},{signal})
  }
  return {targets,register,savedLogins,loginAction,remove,run,requestStabilityStop,setMaintenance,maintenance,dispose(){
    disposed=true
    for(const rows of sessions.values()) for(const binding of rows.values()) binding.maintenance?.close()
    sessions.clear(); ssh.dispose()
  }}
}
