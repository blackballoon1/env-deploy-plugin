import {execFile} from 'node:child_process'
import {createHash,randomUUID} from 'node:crypto'
import {existsSync,mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {validateSshEndpoint,validateSshCredential} from '../../domain/ssh-target.js'
import {workbenchTargetId} from '../ssh/ssh-workbench-store.js'

// Only fixed code is passed on the command line. Both pipes carry base64 so
// Windows PowerShell's console encoding cannot change a password or key.
function dpapi(protect,bytes,signal){
  const script=`$ErrorActionPreference='Stop'
    Add-Type -AssemblyName System.Security
    $data=[Convert]::FromBase64String([Console]::In.ReadToEnd())
    $purpose=[Text.Encoding]::UTF8.GetBytes('DSH.POC.Evaluator.v1')
    $result=[Security.Cryptography.ProtectedData]::${protect?'Protect':'Unprotect'}($data,$purpose,[Security.Cryptography.DataProtectionScope]::CurrentUser)
    [Console]::Out.Write([Convert]::ToBase64String($result))`
  return new Promise((resolve,reject)=>{
    const failure=()=>reject(Error('Windows 登录保护不可用。'))
    const exe=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
    const child=execFile(exe,['-NoLogo','-NoProfile','-NonInteractive','-Command',script],
      {windowsHide:true,timeout:15000,signal,maxBuffer:1024*1024},(error,out)=>{
        if(error||!out||!/^[A-Za-z0-9+/]+=*$/.test(out))return failure()
        resolve(Buffer.from(out,'base64'))
      })
    child.stdin.on('error',failure)
    child.stdin.end(bytes.toString('base64'))
  })
}

export function evaluatorLogins(profileDir){
  if(process.platform!=='win32'||!profileDir)return
  const path=join(profileDir,'poc-evaluator-logins.sqlite')
  const scope=id=>createHash('sha256').update(id).digest('hex')
  function access(fn){
    mkdirSync(profileDir,{recursive:true})
    const db=new DatabaseSync(path)
    try{
      db.exec('PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS logins (scope TEXT,target TEXT,endpoint TEXT,revision TEXT,protected BLOB,PRIMARY KEY(scope,target))')
      return fn(db)
    }finally{db.close()}
  }
  function list(session){
    if(!existsSync(path))return []
    return access(db=>db.prepare('SELECT target,endpoint,revision FROM logins WHERE scope=?').all(scope(session)))
      .map(({target,endpoint,revision})=>({target,...validateSshEndpoint(JSON.parse(endpoint)),revision}))
  }
  async function save(session,record,credential,fingerprint,check,signal){
    const endpoint=validateSshEndpoint(record),revision=randomUUID()
    const data=Buffer.from(JSON.stringify({scope:scope(session),revision,endpoint,credential,fingerprint}))
    try{
      const encrypted=await dpapi(true,data,signal)
      signal?.throwIfAborted()
      check()
      access(db=>db.prepare('INSERT OR REPLACE INTO logins VALUES (?,?,?,?,?)')
        .run(scope(session),record.target,JSON.stringify(endpoint),revision,encrypted))
    }finally{data.fill(0)}
  }
  async function read(session,target,revision,signal){
    const row=access(db=>db.prepare('SELECT endpoint,protected FROM logins WHERE scope=? AND target=? AND revision=?').get(scope(session),target,revision))
    if(!row)throw Error('请刷新已保存的登录。')
    const data=await dpapi(false,Buffer.from(row.protected),signal)
    try{
      const saved=JSON.parse(data.toString()),endpoint=validateSshEndpoint(saved.endpoint)
      if(saved.scope!==scope(session)||saved.revision!==revision||JSON.stringify(endpoint)!==row.endpoint||
        workbenchTargetId(endpoint)!==target||!/^[a-f0-9]{64}$/.test(saved.fingerprint))throw Error('登录记录不匹配。')
      return {request:{...endpoint,...validateSshCredential(saved.credential)},fingerprint:saved.fingerprint}
    }finally{data.fill(0)}
  }
  function forget(session,target,revision){
    if(!existsSync(path))return
    const result=access(db=>db.prepare('DELETE FROM logins WHERE scope=? AND target=?'+(revision?' AND revision=?':''))
      .run(scope(session),target,...(revision?[revision]:[])))
    if(revision&&!result.changes)throw Error('登录记录已更新。')
  }
  return {list,save,read,forget}
}
