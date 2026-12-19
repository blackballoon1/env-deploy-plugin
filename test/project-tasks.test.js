import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {evaluationBindings} from '../packages/testing/dsh/evaluation-api.js'
import {projectTasks} from '../packages/testing/dsh/domain/project-tasks.js'

const row=(patch={})=>({runId:randomUUID(),sessionId:'hidden-session',projectKey:'p',testType:'accuracy',dataset:'gsm8k',createdAt:'2026-01-01T00:00:00Z',modelConfig:'demo',caseCoverage:{catalogVersion:'v'},phase:'evaluating',status:'running',target:'hidden-target',logs:['hidden-log'],artifactDir:'hidden-path',error:'hidden-error',...patch})
test('tool and HTTP share project-bound read-only summaries without foreign session metadata',async()=>{
  const mine=row({sessionId:'s',modelConfig:'different'}),peer=row(),foreign=row({projectKey:'other'})
  const service={list:async id=>id==='s'?[mine]:[peer,foreign]}
  const projects={resolve:async()=>({key:'p',session:{id:'s'}}),members:async()=>['s','hidden-session']}
  const api=evaluationBindings(service,new Map(),{projects,catalogs:{active:async()=>({version:'v'})}})
  const tool=api.tool({tools:{register:t=>t}})
  const action='project_tasks',call=params=>tool.execute({action,...params},{agent:{session:{id:'s'}}})
  const page=await call({})
  assert.equal(page.total,2);assert.equal(page.running,2);assert.equal(page.executes,false)
  assert.equal(page.items.find(r=>r.runId===mine.runId).currentSession,true)
  assert.equal(page.items.find(r=>r.runId===peer.runId).currentSession,false)
  assert.doesNotMatch(JSON.stringify(page),/hidden|projectKey|sessionId|artifactDir/)
  const res=await api.resource(new Request('http://localhost/evaluations',{method:'POST',headers:{origin:'http://localhost','content-type':'application/json'},body:JSON.stringify({sessionId:'s',action})}))
  assert.deepEqual(await res.json(),JSON.parse(JSON.stringify(page)))
  assert.equal((await call({modelConfig:'demo'})).total,1)
  await assert.rejects(call({projectKey:'other'}));await assert.rejects(call({cursor:foreign.runId}));await assert.rejects(call({confirmed:true}))
})
test('cursor stays stable for equal timestamps, excludes duplicate records and detects stale catalog',()=>{
  const runs=Array.from({length:37},()=>row({catalogVersion:'past'}))
  const read=input=>projectTasks([...runs,runs[0]],'p','s','v',input)
  const page=read({});assert.equal(page.items.length,30)
  const end=read({cursor:page.nextCursor});assert.equal(end.items.length,7);assert.equal(end.nextCursor,undefined)
  assert.equal(new Set([...page.items,...end.items].map(r=>r.runId)).size,37)
  assert.ok(end.items.every(r=>!r.currentCatalog))
  assert.throws(()=>read({cursor:'../invalid'}))
})
test('project task summary includes stopping and manually stopped stability runs',()=>{
  const input=row({runId:randomUUID(),projectKey:'p',status:'stopping',testType:'stability',stability:{durationSeconds:20},stopReason:'manual'})
  const out=projectTasks([input],'p','hidden-session','v',{})
  assert.equal(out.running,1);assert.equal(out.items[0].status,'stopping');assert.equal(out.items[0].testType,'stability')
  const done=projectTasks([{...input,status:'cancelled'}],'p','hidden-session','v',{})
  assert.equal(done.running,0);assert.equal(done.items[0].status,'cancelled')
})
