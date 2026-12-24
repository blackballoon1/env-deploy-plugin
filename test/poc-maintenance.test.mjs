import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter,once} from 'node:events'
import {PassThrough} from 'node:stream'
import {createHash} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createTestEvaluator} from '../packages/testing/dsh/test-evaluator.js'
import {registerTestMachineTool} from '../packages/testing/dsh/tools/test-machine.js'

const login={hostname:'example.test',port:2222,username:'bench',password:'test-fixture'}
async function setup(t){
  const calls=new EventEmitter(),tools=new Map()
  let clients=0
  const evaluator=createTestEvaluator({createClient(){
    clients++
    return Object.assign(new EventEmitter(),{
      connect(){queueMicrotask(()=>this.emit('ready'))},destroy(){},
      exec(command,callback){
        const ch=new PassThrough({autoDestroy:false})
        ch.stderr=new PassThrough()
        ch.close=()=>ch.emit('close',null)
        ch.end=()=>{}
        callback(null,ch)
        calls.emit('command',command,ch)
      },
    })
  }})
  const dispose=registerTestMachineTool({tools:{register(tool){tools.set(tool.name,tool);return ()=>tools.delete(tool.name)}}},evaluator)
  t.after(()=>{dispose();evaluator.dispose()})
  const {target,bindingId}=await evaluator.register({...login,maintenance:true},'s')
  const toggle=enabled=>evaluator.setMaintenance('s',target,bindingId,enabled)
  const call=async(name,args,id='s')=>tools.get(name).execute({target,...args},{agent:{session:{id,header:{cwd:process.cwd()}}}})
  return {evaluator,call,toggle,calls,target,clients:()=>clients}
}

test('maintenance is opt-in per binding, does not relax workers, and stale grants cannot follow re-registration',async t=>{
  const {evaluator,call,toggle,target}=await setup(t)
  assert.equal(evaluator.targets.get('s')[0].maintenance,false)
  for(const name of ['poc_ssh_exec','poc_ssh_scp','run_poc_script'])await assert.rejects(call(name,{}),/开启运维/)
  toggle(true)
  await assert.rejects(evaluator.run(target,'other',{}, {sessionId:'s',port:2222,kind:'other'}),/仅允许内置/)
  await evaluator.register(login,'other')
  await assert.rejects(call('poc_ssh_exec',{command:'hostname'},'other'),/开启运维/)
  const old=evaluator.maintenance('s',target)
  evaluator.remove('s',target)
  await evaluator.register(login,'s')
  assert.throws(()=>toggle(true),/绑定已变更/)
  await assert.rejects(old.exec({command:'hostname'}),{name:'AbortError'})
  await assert.rejects(call('poc_ssh_exec',{command:'hostname'}),/开启运维/)
})

test('commands reuse login, bound output, report errors and revoke active channels',async t=>{
  const {call,toggle,calls,clients}=await setup(t)
  toggle(true)
  await assert.rejects(call('poc_ssh_exec',{command:' ',timeoutMs:1}))
  const next=once(calls,'command'),result=call('poc_ssh_exec',{command:'python3 -V'})
  const [command,ch]=await next
  assert.equal(command,'python3 -V')
  ch.write('token=hidden\n'+'x'.repeat(20000));ch.stderr.write('failure');ch.emit('close',2)
  const output=await result
  assert.equal(output.exitCode,2);assert.equal(output.truncated,true);assert.equal(output.stderr,'failure')
  assert.doesNotMatch(output.stdout,/hidden/)
  const pending=once(calls,'command'),active=call('poc_ssh_exec',{command:'hostname'})
  await pending;toggle(false)
  await assert.rejects(active,{name:'AbortError'})
  assert.equal(clients(),1)
})

test('async script requires confirmation, prevents overlap and returns scoped status',async t=>{
  const {call,toggle,calls}=await setup(t)
  toggle(true)
  const args={action:'start',path:'/tmp/check.sh',sha256:'a'.repeat(64)}
  await assert.rejects(call('run_poc_script',args),/confirmed/)
  const next=once(calls,'command')
  const {runId}=await call('run_poc_script',{...args,confirmed:true})
  const [,ch]=await next
  await assert.rejects(call('run_poc_script',{...args,confirmed:true}),/正在执行/)
  const status=()=>call('run_poc_script',{action:'status',runId})
  assert.equal((await status()).status,'running')
  ch.write('ok');ch.emit('close',0)
  assert.equal((await status()).status,'succeeded');assert.equal((await status()).stdout,'ok')
  toggle(false);toggle(true)
  await assert.rejects(status(),/没有该脚本记录/)
})

const bash=process.env.POC_TEST_BASH||'bash'
test('real Bash checks digest and quoted paths before running reviewed bytes',{skip:spawnSync(bash,['--version']).status!==0},async t=>{
  const {call,toggle,calls}=await setup(t)
  toggle(true)
  const cwd=await mkdtemp(join(tmpdir(),'poc-run-'))
  t.after(()=>rm(cwd,{recursive:true,force:true}))
  const body='printf verified',name="a ' b.sh"
  await writeFile(join(cwd,name),body)
  const shell=script=>spawnSync(bash,['-c',script],{cwd,encoding:'utf8',timeout:8000})
  const path=shell('pwd').stdout.trim()+'/'+name
  for(const valid of [false,true]){
    const next=once(calls,'command')
    const sha256=createHash('sha256').update(valid?body:'different').digest('hex')
    const {runId}=await call('run_poc_script',{action:'start',path,sha256,confirmed:true})
    const [command,ch]=await next
    const result=shell(command)
    ch.emit('close',result.status)
    assert.equal(result.status,valid?0:66,result.stderr)
    assert.equal(result.stdout,valid?'verified':'')
    assert.equal((await call('run_poc_script',{action:'status',runId})).status,valid?'succeeded':'failed')
  }
})

test('EvalScope setup requires current maintenance grant and explicit confirmation, runs only the bundled installer',async t=>{
  const {evaluator,target,toggle,calls}=await setup(t)
  const {bindingId}=evaluator.targets.get('s')[0]
  const prepare=input=>evaluator.maintenance('s',target,bindingId).prepareEvalScope(input)
  assert.throws(()=>prepare({confirmed:true}),/运维/)
  toggle(true)
  assert.throws(()=>evaluator.maintenance('s',target,'stale'),/变更/)
  assert.throws(()=>prepare({}),/确认/)
  const next=once(calls,'command')
  const {runId}=prepare({confirmed:true,command:'unexpected-input'})
  const [command,ch]=await next
  assert.match(command,/evalscope\[perf\]==1\.16\.0/)
  assert.doesNotMatch(command,/unexpected-input/)
  assert.throws(()=>prepare({confirmed:true}),/正在执行/)
  ch.write('private install logs')
  ch.emit('close',0)
  assert.deepEqual(prepare({runId}),{runId,status:'succeeded'})
})
