import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluationBindings } from '../dsh/evaluation-api.js'
import { ownerResource } from '../dsh/infrastructure/http/workbench-access.js'
import { createEvaluationTargets } from '../dsh/tools/evaluation-targets.js'
import { registerMachineInfoTool } from '../dsh/tools/machine-info.js'
import { registerSshLoginTool } from '../dsh/tools/ssh-login-tool.js'

const base = 'http://localhost/model-deployment/evaluations'
const caller = { agent: { session: { id: 's1' } } }
const ctx = { tools: { register: tool => tool } }

function post(origin = 'http://localhost') {
  return new Request(base, {method:'POST', headers:{origin,'content-type':'application/json'}, body:JSON.stringify({sessionId:'s1', confirmed:true})})
}

test('chat and workbench share session runs; only bounded phase logs reach the workbench', async () => {
  const records = new Map()
  const run = {runId:'one', status:'running', phase:'evaluating', modelConfig:'cfg', dataset:'gsm8k', logs:Array(20).fill('x'.repeat(1000)), metrics:[]}
  const targets = createEvaluationTargets()
  targets.record('s1', [{target:'eval', port:2222}])
  const service = {configs:()=>['cfg'], async start(id,input,opts) {
    assert.equal(id,'s1'); assert.equal(input.confirmed,true)
    assert.deepEqual(opts.sshTargets,[{target:'eval', port:2222}])
    records.set(id,[run]); return run
  }, async list(id) { return records.get(id) ?? [] }}
  const api = evaluationBindings(service, targets)
  const tool = api.tool(ctx)
  assert.ok(tool.parameters.properties.dataset.enum.includes('aime2026'))
  assert.ok(tool.parameters.properties.dataset.enum.includes('livecodebench'))
  assert.ok(tool.parameters.properties.dataset.enum.includes('textvqa'))
  const submitted = await tool.execute({action:'start', modelConfig:'cfg', location:'ssh', target:'eval', dataset:'gsm8k', confirmed:true}, caller)
  assert.equal(submitted.runId, 'one')
  assert.equal(submitted.logs, undefined)
  const get = async id => (await api.resource(new Request(`${base}?sessionId=${id}`))).json()
  assert.deepEqual((await get('s2')).runs, [])
  const [listed] = (await get('s1')).runs
  assert.equal(listed.runId, submitted.runId)
  assert.equal(listed.phase, 'evaluating')
  assert.deepEqual(listed.logs, Array(5).fill('x'.repeat(300)))
  records.clear()
  assert.equal((await api.resource(post())).status, 202)
  const status = await tool.execute({action:'status'}, caller)
  assert.equal(status.runId, 'one'); assert.equal(status.logs, undefined)
})

test('performance runs keep measured metrics for the workbench and tolerate legacy records without metrics', async () => {
  const legacy = {runId:'old', status:'completed', modelConfig:'cfg', dataset:'gsm8k', logs:[]}
  const perf = {runId:'perf', testType:'performance', status:'completed', modelConfig:'cfg', dataset:'textvqa',
    performance:{concurrency:4, numPrompts:32}, performanceEvidence:{concurrency:4, numPrompts:32, successful:32, failed:0},
    metrics:[{dataset:'textvqa', metric:'request_throughput', value:1.3153, unit:'req/s', source:'outputs/a/performances/dsh_perf_x/textvqa.json'},
      {dataset:'textvqa', metric:'ttft_p95', value:8475, unit:'ms', source:'outputs/a/performances/dsh_perf_x/textvqa.csv'}], logs:['done']}
  const service = {configs:()=>['cfg'], async list() { return [perf, legacy] }, async get(id, runId) { return [perf, legacy].find(r => r.runId === runId) }}
  const api = evaluationBindings(service, new Map())
  const body = await (await api.resource(new Request(`${base}?sessionId=s1`))).json()
  const byId = Object.fromEntries(body.runs.map(r => [r.runId, r]))
  assert.deepEqual(byId.old.metrics, [])
  assert.equal(byId.perf.testType, 'performance')
  assert.deepEqual(byId.perf.metrics.map(m => m.metric), ['request_throughput','ttft_p95'])
  assert.deepEqual(byId.perf.performanceEvidence, {concurrency:4, numPrompts:32, successful:32, failed:0})
  const tool = api.tool(ctx)
  const status = await tool.execute({action:'status', runId:'perf'}, caller)
  assert.deepEqual(status.metrics, [{metric:'request_throughput', value:1.3153, unit:'req/s'},{metric:'ttft_p95', value:8475, unit:'ms'}])
})

test('targets come from same-session registration and successful SSH login', async () => {
  const targets = createEvaluationTargets()
  const machines = registerMachineInfoTool(ctx, undefined, targets.record)
  const ssh = registerSshLoginTool(ctx, async () => ({target:'ssh-'+'a'.repeat(32), port:2200, username:'test'}), undefined, targets.record)
  machines.execute({machines:[{target:'eval', username:'ops', port:2222}]}, caller)
  await ssh.execute({hostname:'eval', username:'test', password:'secret'}, caller)
  assert.deepEqual(targets.get('s1'), [{target:'ops@eval', port:2222},{target:'ssh-'+'a'.repeat(32), port:2200}])
  assert.deepEqual(targets.get('s2'), [])
  machines.execute({machines:[{target:'other'}]}, caller)
  assert.deepEqual(targets.get('s1'), [{target:'other'}])
})

test('rejects cross-origin starts, missing session and non-owner requests', async () => {
  const api = evaluationBindings({}, new Map())
  assert.equal((await api.resource(new Request(base))).status, 400)
  assert.equal((await api.resource(post('https://elsewhere'))).status, 403)
  const guarded = ownerResource({admit:()=>({rejection:401})}, api.resource)
  assert.equal((await guarded(new Request(base))).status, 401)
  assert.equal((await guarded(new Request(base), {principal:{kind:'guest'}})).status, 403)
})
