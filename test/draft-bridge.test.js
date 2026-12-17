import test from 'node:test'
import assert from 'node:assert/strict'
import {appendDraft} from '../packages/deployment/src/client/draft-bridge.ts'

test('draft bridge appends only after a correlated acknowledgement from the embedding host', async t=>{
  const frame=new EventTarget(),origin='https://workbench.test';let sent,timer
  const parent={postMessage:(message,targetOrigin)=>{sent=message;assert.equal(targetOrigin,origin)}}
  Object.assign(frame,{location:{origin},parent,setTimeout:fn=>{timer=fn;return 1},clearTimeout:()=>{timer=null}})
  const old=Object.getOwnPropertyDescriptor(globalThis,'window');Object.defineProperty(globalThis,'window',{configurable:true,value:frame});t.after(()=>old?Object.defineProperty(globalThis,'window',old):delete globalThis.window)
  const pending=appendDraft('s','草稿');assert.equal(sent.text,'草稿');assert.equal(sent.type,'model-deployment:append-draft')
  function ack(source,ackOrigin,id,ok){frame.dispatchEvent(Object.assign(new Event('message'),{source,origin:ackOrigin,data:{type:'model-deployment:append-draft-result',requestId:id,ok}}))}
  ack({},origin,sent.requestId,true);ack(parent,'https://unrelated.test',sent.requestId,true);ack(parent,origin,'wrong-id',true);assert.equal(typeof timer,'function')
  ack(parent,origin,sent.requestId,true);await pending;assert.equal(timer,null)
  const timeout=appendDraft('s','next');timer();await assert.rejects(timeout,/未收到/)
  frame.parent=frame;await assert.rejects(appendDraft('s','next'),/DSH/)
})
