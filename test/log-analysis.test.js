import test from 'node:test'
import assert from 'node:assert/strict'
import {analysisDraft} from '../packages/deployment/src/client/log-analysis.ts'
import {formatLogEvidence} from '../packages/deployment/src/client/model.ts'
const log=message=>({time:'03:14',machineId:'node-A',level:'ERROR',message})
test('analysis keeps selected evidence and requests diagnosis only, masking common secrets',()=>{
 const {text,clipped}=analysisDraft({realScriptLogs:true,logs:[log('password="private value"\nAuthorization: Bearer secret-value\napi_key=abc123\nconnection failed')]},formatLogEvidence)
 assert.equal(clipped,false);assert.match(text,/只读分析/);assert.match(text,/node-A/);assert.match(text,/connection failed/);assert.doesNotMatch(text,/private value|secret-value|abc123/)
})
test('service log analysis fits draft bridge and marks omitted content',()=>{
 const {text,clipped}=analysisDraft({realTaskId:'test',logs:[log('first failure'),log('x'.repeat(16000)),log('last failure')]},formatLogEvidence)
 assert.ok(clipped&&text.length<=8192);assert.match(text,/服务日志/);assert.match(text,/first failure/);assert.match(text,/last failure/);assert.match(text,/已省略/)
})
