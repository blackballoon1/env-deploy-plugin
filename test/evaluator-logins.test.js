import {test} from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createTestEvaluator} from '../packages/testing/dsh/test-evaluator.js'

const input={username:'tester',hostname:'example.invalid',port:2222,password:'模拟-login-only-abc123'}
function fixture(t,credential={password:input.password}){
  const profileDir=mkdtempSync(join(tmpdir(),'poc-logins-'))
  let key='a'.repeat(64),evaluator
  class Client extends EventEmitter{
    connect(options){
      assert.equal(options.hostHash,'sha256')
      if(!options.hostVerifier(key))return this.emit('error',Error('host changed'))
      for(const [key,value] of Object.entries(credential))assert.equal(options[key],value)
      this.emit('ready')
    }
    destroy(){this.emit('close')}
  }
  function restart(){
    evaluator?.dispose()
    return evaluator=createTestEvaluator({profileDir,createClient:async()=>new Client()})
  }
  t.after(()=>{evaluator?.dispose();rmSync(profileDir,{recursive:true,force:true})})
  return {profileDir,restart,rotate(){key='b'.repeat(64)}}
}

test('registration is memory-only by default, stale save requests are rejected',async t=>{
  const {restart}=fixture(t)
  const e=restart(),record=await e.register(input,'A')
  await assert.rejects(e.loginAction('A',{action:'remember',target:record.target,bindingId:'wrong'}))
  assert.deepEqual(restart().savedLogins('A').saved,[])
})

test('Windows protected login survives restart only in its session and pins the SSH host',{skip:process.platform!=='win32'},async t=>{
  const {restart,profileDir,rotate}=fixture(t)
  let e=restart()
  const {target,bindingId}=await e.register(input,'A')
  e.setMaintenance('A',target,bindingId,true)
  await e.loginAction('A',{action:'remember',target,bindingId})
  assert.ok(!readFileSync(join(profileDir,'poc-evaluator-logins.sqlite')).includes(Buffer.from(input.password)))
  e=restart()
  assert.deepEqual(e.targets.get('A'),[])
  assert.deepEqual(e.savedLogins('B').saved,[])
  const [saved]=e.savedLogins('A').saved
  assert.deepEqual(Object.keys(saved).sort(),['hostname','port','revision','target','username'])
  const action={action:'restore',target,revision:saved.revision}
  await assert.rejects(e.loginAction('B',action))
  await assert.rejects(e.loginAction('A',{...action,revision:'stale'}))
  const {machine}=await e.loginAction('A',{...action,hostname:'other.invalid'})
  assert.equal(machine.target,target)
  assert.notEqual(machine.bindingId,bindingId)
  assert.equal(e.targets.get('A')[0].maintenance,false)
  e=restart()
  rotate()
  await assert.rejects(e.loginAction('A',action))
  assert.deepEqual(e.targets.get('A'),[])
  await e.loginAction('A',{...action,action:'forget'})
  assert.deepEqual(e.savedLogins('A').saved,[])
  await assert.rejects(e.loginAction('A',action))
})

test('cancelled saves and revoked bindings do not leave reusable logins',{skip:process.platform!=='win32'},async t=>{
  const {restart}=fixture(t),e=restart()
  const {target,bindingId}=await e.register(input,'A')
  const save={action:'remember',target,bindingId}
  await assert.rejects(e.loginAction('A',save,AbortSignal.abort()))
  const pending=e.loginAction('A',save)
  e.remove('A',target)
  await assert.rejects(pending)
  const next=await e.register(input,'A')
  await e.loginAction('A',{...save,bindingId:next.bindingId})
  e.remove('A',target)
  assert.deepEqual(restart().savedLogins('A').saved,[])
})

test('multiline private keys round trip through Windows protection without entering the public list',{skip:process.platform!=='win32'},async t=>{
  const credential={privateKey:'fixture key only\r\n模拟内容\n'+'x'.repeat(64000)}
  const {restart}=fixture(t,credential)
  const e=restart()
  const {target,bindingId}=await e.register({...input,password:undefined,...credential},'A')
  await e.loginAction('A',{action:'remember',target,bindingId})
  const next=restart()
  const [saved]=next.savedLogins('A').saved
  assert.equal('privateKey' in saved,false)
  await next.loginAction('A',{...saved,action:'restore'})
  await next.loginAction('A',{...saved,action:'forget'})
  assert.equal(next.targets.get('A').length,1)
  assert.deepEqual(next.savedLogins('A').saved,[])
})
