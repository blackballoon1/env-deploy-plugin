import assert from 'node:assert/strict'
import {test} from 'node:test'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {EventEmitter,once} from 'node:events'
import {PassThrough} from 'node:stream'
import {metricStore} from '../packages/shared/metric-store.js'
import {nodePoint,checkTrend} from '../packages/shared/node-metrics.js'
import {createSoak} from '../packages/testing/dsh/soak.js'
import {serviceAlerts,soakConfig} from '../packages/testing/dsh/domain/soak.js'

const fixture=readFileSync(new URL('./fixtures/npu-smi-info-a3.txt',import.meta.url),'utf8')
const raw='cpu  10 0 0 90 0 0 0 0\nMemTotal: 100 kB\nMemAvailable: 60 kB\n'+fixture
const config={target:'load',nodes:[{target:'p',role:'P'},{target:'d',role:'D'}],url:'http://10.0.0.10:8000',
  model:'model',parallel:512,output:1024,seconds:0,file:'small.jsonl'}
const bindings=()=>['p','d','load'].map(target=>({target,port:22,bindingId:target+'-id'}))
function setup(t,missing=false){
  const root=mkdtempSync(join(tmpdir(),'poc-soak-'))
  const rows=bindings(),events=new EventEmitter(),samples=[]
  let stream
  function send(point){stream.stdout.write(JSON.stringify(point)+'\n')}
  const evaluator={targets:{get:()=>rows},async run(target,script,payload,opts){
    const handle=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stderr:new PassThrough(),kill(){this.emit('close',null)}})
    opts.signal.addEventListener('abort',()=>handle.kill(),{once:true})
    setImmediate(()=>{
      if(payload.action==='sample'){
        samples.push(target)
        handle.stdout.end(JSON.stringify({raw:missing&&target==='p'?'':raw})+'\n')
        handle.emit('close',0)
        if(samples.length===3)events.emit('checked')
      }else{
        stream=handle
        send({at:Date.now(),completed:2,failed:0,health:100,round:1})
        events.emit('ready',opts.tracking)
      }
    })
    return handle
  },requestStabilityStop(){
    send({at:Date.now(),end:'stopped'})
    stream.emit('close',0)
  }}
  const make=()=>createSoak({store:metricStore(root),evaluator})
  let service=make()
  t.after(()=>{service.dispose();rmSync(root,{recursive:true,force:true})})
  return {events,rows,samples,reload(){service.dispose();service=make()},
    act:(action,params={},session='s')=>service.action(session,{action,...params})}
}

test('shared resource counters, HBM and anomaly signals',()=>{
  const first=nodePoint(raw)
  const second=nodePoint(raw.replace('10 0 0 90','85 0 0 115').replace('60 kB','45 kB'),first.counter)
  assert.equal(second.point.cpu,75)
  assert.ok(second.point.devices[0].hbm>90)
  checkTrend(second.point,first.point)
  assert.equal(second.point.alerts.length,1)
  const state={},cfg=soakConfig(config,bindings())
  serviceAlerts({qps:10,ttft:100,errorRate:0},state,cfg)
  assert.equal(serviceAlerts({qps:3,ttft:300,errorRate:0,stalled:true},state,cfg).length,2)
  for(const file of ['../x.jsonl','a.jsonl/b','/etc/passwd'])assert.throws(()=>soakConfig({...config,file},bindings()))
  assert.throws(()=>soakConfig({...config,nodes:config.nodes.slice(0,1)},bindings()))
})
test('preflight covers P/D and load, stop requires receipt, recovery only attaches',async t=>{
  const {events,act,samples,reload}=setup(t)
  const {planId}=await act('plan',{config})
  const start={planId,confirmed:true}
  await assert.rejects(act('start',start,'other'))
  const ready=once(events,'ready')
  const {id}=await act('start',start)
  assert.deepEqual(await ready,['start'])
  assert.deepEqual(samples.slice(0,3),['p','d','load'])
  await assert.rejects(act('start',start))
  await assert.rejects(act('status',{id},'other'))
  reload()
  assert.equal((await act('status',{id})).job.status,'unknown')
  const attached=once(events,'ready')
  await act('attach',{id})
  assert.deepEqual(await attached,['attach'])
  await assert.rejects(act('stop',{id}))
  await act('stop',{id,confirmed:true})
  const {history,job,jobs}=await act('status',{id})
  assert.deepEqual(await act('status',{listOnly:true}),{jobs})
  assert.deepEqual(await act('status',{listOnly:true},'other'),{jobs:[]})
  assert.equal(jobs[0].parallel,config.parallel)
  assert.equal(jobs[0].file,config.file)
  assert.equal(jobs[0].completed,job.completed)
  assert.equal(jobs[0].config,undefined)
  assert.equal(job.status,'stopped')
  assert.equal(history['服务'].length,1)
  assert.equal(history['P · p'][0].devices.length,16)
  assert.equal(job.completed,2)
})
test('no load when a node fails or is rebound after plan',async t=>{
  const {events,act,rows}=setup(t,true)
  const {planId}=await act('plan',{config})
  rows[0].bindingId='new'
  await assert.rejects(act('start',{planId,confirmed:true}))
  const plan=await act('plan',{config})
  const checked=once(events,'checked')
  await act('start',{planId:plan.planId,confirmed:true})
  await checked
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal((await act('status')).job.status,'preflight_failed')
})
