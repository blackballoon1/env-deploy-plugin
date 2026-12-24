import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'
import {execStream} from '../packages/testing/dsh/infrastructure/ssh/ssh2-exec-channel.js'
import {createEvaluationService,readEvaluationWorker} from '../packages/testing/dsh/evaluation.js'

const machine={target:'eval',hostname:'machine',username:'user',port:22,bindingId:'first'}
const input={modelConfig:'demo',target:'eval',location:'ssh',catalogVersion:'v1',suites:[{
  serviceUrl:'http://113.46.2.168/v2/infer/11111111-1111-4111-8111-111111111111',
  strategy:'curve',source:'gsm8k',weights:[100],exact:true,thinking:false,
  scenario:'none',levels:[64,128],lengths:[512],output:20,countMultiplier:3
}]}
async function fixture(t,interrupt){
  const rootDir=await mkdtemp(join(tmpdir(),'batch-restart-')),calls=[],hosts=[]
  t.after(async()=>{
    for(const host of hosts)await host.dispose()
    await rm(rootDir,{recursive:true,force:true,maxRetries:3})
  })
  const opts={projectKey:'p',catalog:{version:'v1',cases:[]},sshTargets:[{...machine}],currentOptions:async()=>opts}
  const open=()=>{
    const service=createEvaluationService({rootDir,sshStream(target,script,payload,{tracking}){
      const {point:p}=payload.performance
      calls.push([tracking,p.c,p.warm,payload.runId])
      const child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),kill(){}})
      setImmediate(()=>{
        if(interrupt(child,calls.length))return
        const stats={avg:6,p50:5,p90:8,p95:10,p99:12}
        const point={ttft:stats,tpot:stats,e2e:stats,identity:'a'.repeat(64),count:p.count,concurrency:p.c,success:p.count,
          input:512,buckets:[{tokens:512,n:p.count,ttft:stats,tpot:stats}],output:20,rps:4,throughput:400,totalRate:1424,cache:null}
        child.stdout.write(JSON.stringify({phase:'evaluating',progress:{maxPromptLength:700+p.index,thinkingKey:'enable_thinking',extra:'ignored'}})+'\n')
        child.stdout.write(JSON.stringify({result:{point}})+'\n')
        child.emit('close',0)
      })
      return child
    }})
    hosts.push(service)
    return service
  }
  const first=open()
  const {planId}=await first.batch('s',{...input,action:'batch_plan'},opts)
  const {batch}=await first.batch('s',{...input,action:'batch_start',confirmed:true,planId},opts)
  async function finish(service,status='completed'){
    await t.waitFor(async()=>assert.equal((await service.batch('s',{action:'batch_list'},opts)).batches[0].status,status),{interval:10,timeout:3000})
  }
  return {open,first,calls,opts,batch,finish}
}

test('SSH disconnect attaches to the same point, then continues serially',async t=>{
  const {first,calls,finish}=await fixture(t,(child,n)=>{
    if(n===1){child.stdout.write('{"res');child.emit('close',null);return true}
  })
  await finish(first)
  assert.deepEqual(calls.map(c=>c.slice(0,3)),[['start',64,false],['attach',64,false],['start',128,false]])
  assert.equal(calls[0][3],calls[1][3])
})

for(const stop of [false,true])test('Host restart during native warmup and measurement preserves evidence and stop='+stop,async t=>{
  const entered=Promise.withResolvers()
  const {first,open,calls,opts,batch,finish}=await fixture(t,(_,n)=>{if(n===1){entered.resolve();return true}})
  await entered.promise
  if(stop)await first.batch('s',{action:'batch_stop',batchId:batch.batchId,confirmed:true},opts)
  await first.dispose()
  const next=open()
  opts.sshTargets[0].bindingId='fresh'
  await next.recover('s',{...opts,projectKey:'other'})
  await next.recover('s',{...opts,sshTargets:[{...machine,port:2222}]})
  assert.equal(calls.length,1)
  await Promise.all([next.recover('s',opts),next.recover('s',opts)])
  await finish(next,stop?'stopped':'completed')
  assert.deepEqual(calls[1],['attach',64,false,calls[0][3]])
  assert.equal(calls.length,stop?2:3)
  const saved=await next.get('s',calls[1][3])
  assert.equal(saved.suiteResult.rows.length,1)
  assert.deepEqual(saved.commandInputs,{'0':{maxPromptLength:700,thinkingKey:'enable_thinking'}})
})

test('missing remote receipt stops the batch without replay',async t=>{
  const {first,calls,finish}=await fixture(t,(child,n)=>{child.emit('close',n===1?null:66);return true})
  await finish(first,'failed')
  assert.deepEqual(calls.map(c=>c[0]),['start','attach'])
})

test('loss of the SSH connection wakes a reader even without channel close',async()=>{
  const opened=Promise.withResolvers()
  let lost
  const stream=execStream(()=>({
    onLost(fn){lost=fn},release(){},
    client:Promise.resolve({exec(command,cb){
      const channel=Object.assign(new PassThrough(),{stderr:new PassThrough(),end(){},close(){}})
      cb(null,channel)
      opened.resolve()
    }})
  }),'worker')
  const reading=readEvaluationWorker(stream,()=>{},new AbortController().signal,1000)
  await opened.promise
  lost(new Error('transport lost'))
  await assert.rejects(reading,{disconnected:true})
})
