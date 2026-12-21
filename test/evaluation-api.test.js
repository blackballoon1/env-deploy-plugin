import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluationBindings } from '../packages/testing/dsh/evaluation-api.js'
import { ownerResource } from '../packages/testing/dsh/infrastructure/http/workbench-access.js'
import { createTestEvaluator } from '../packages/testing/dsh/test-evaluator.js'
import { registerMachineInfoTool } from '../packages/deployment/dsh/tools/machine-info.js'
import { registerSshLoginTool } from '../packages/deployment/dsh/tools/ssh-login-tool.js'

const base = 'http://localhost/model-deployment/evaluations'
const caller = { agent: { session: { id: 's1' } } }
const ctx = { tools: { register: tool => tool } }

function post(origin = 'http://localhost') {
  return new Request(base, {method:'POST', headers:{origin,'content-type':'application/json'}, body:JSON.stringify({sessionId:'s1', confirmed:true})})
}

test('chat and workbench share session runs; only bounded phase logs reach the workbench', async () => {
  const records = new Map()
  const run = {runId:'one', status:'running', phase:'evaluating', modelConfig:'cfg', dataset:'gsm8k', logs:Array(20).fill('x'.repeat(1000)), metrics:[]}
  const targets = new Map([['s1', [{target:'eval', port:2222}]]])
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
  const receipt = tool.output.render({action:'start'}, submitted)[0].text
  assert.match(receipt,/精度测试已提交后台.*one.*任务中心/)
  assert.doesNotMatch(receipt,/\{|evaluating|完成|通过/)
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

test('chat acknowledges once and keeps plans and evidence separate from live progress', () => {
  const tool=evaluationBindings({},new Map()).tool(ctx)
  const render=(action,value)=>{
    const blocks=tool.output.render({action},value)
    assert.equal(blocks.length,1)
    return blocks[0].text
  }
  const run={runId:'run-1',modelConfig:'cfg',status:'running',phase:'preflight',caseCoverage:{cases:[{title:'long'.repeat(2000)}]}}
  for(const props of [{performance:{concurrency:1}},{performance:{},performanceMode:'fixed_prefix'},{stability:{durationSeconds:90}}]) {
    const receipt=render('start',{...run,...props})
    assert.match(receipt,props.stability?/长稳测试/:/性能测试/)
    assert.match(receipt,/run-1.*任务中心/)
    assert.ok(receipt.length<150)
  }
  assert.match(render('batch_start',{batch:{batchId:'batch-1',status:'running',items:[{},{}]}}),/batch-1.*2 项.*任务中心/)
  assert.match(render('status',{...run,progress:{completed:5,failed:1},stopRequestedAt:'time'}),/已尝试 5 次，失败 1 次.*尚未确认结束/)
  const plan={planId:'p',catalogVersion:'v',budget:{requests:5},executes:false}
  assert.deepEqual(JSON.parse(render('plan',plan)),plan)
  const finished={...run,status:'completed',metrics:[{metric:'accuracy',value:80}],samples:{valid:10,expected:10,correct:8},caseCoverage:{covered:1,cases:[{id:'C',title:'irrelevant',status:'failed',score:80,threshold:90}]}}
  const summary=JSON.parse(render('status',finished))
  assert.deepEqual(summary.samples,finished.samples)
  assert.deepEqual(summary.metrics,finished.metrics)
  assert.deepEqual(summary.caseCoverage.cases,[{id:'C',status:'failed',score:80,threshold:90}])
  assert.equal(finished.caseCoverage.cases[0].title,'irrelevant')
  const accuracy={...finished,dataset:'gsm8k',metrics:[{metric:'accuracy',value:80,unit:'%'}],reasoning_content:'hidden',logs:['raw output']}
  const answer=render('status',accuracy)
  assert.match(answer,/已完成.*准确率 80%.*有效样本 10\/10，答对 8.*C 未达标.*90%/)
  const cases=[...Array(5).fill({id:'ok',status:'passed'}),{id:'last',status:'failed'}]
  assert.match(render('status',{...accuracy,caseCoverage:{cases}}),/共 6 条，未达标 1 条/)
  assert.doesNotMatch(answer,/hidden|raw output|irrelevant|\{/)
  assert.match(render('status',{runId:'r',dataset:'gsm8k',status:'incomplete',note:'缺少证据'}),/结果待核验.*缺少证据/)
  assert.doesNotMatch(render('start',{status:'failed',note:'error'}),/已提交/)
})

test('deployment machine registration and login do not grant evaluator access', async t => {
  const evaluator = createTestEvaluator()
  t.after(() => evaluator.dispose())
  const machines = registerMachineInfoTool(ctx)
  const ssh = registerSshLoginTool(ctx, async () => ({target:'ssh-'+'a'.repeat(32), port:2200, username:'test'}))
  await machines.execute({machines:[{target:'eval', username:'ops', port:2222}]}, caller)
  await ssh.execute({hostname:'eval', username:'test', password:'secret'}, caller)
  assert.deepEqual(evaluator.targets.get('s1'), [])
  assert.deepEqual(evaluator.targets.get('s2'), [])
})

test('rejects cross-origin starts, missing session and non-owner requests', async () => {
  const api = evaluationBindings({}, new Map())
  assert.equal((await api.resource(new Request(base))).status, 400)
  assert.equal((await api.resource(post('https://elsewhere'))).status, 403)
  const guarded = ownerResource({admit:()=>({rejection:401})}, api.resource)
  assert.equal((await guarded(new Request(base))).status, 401)
  assert.equal((await guarded(new Request(base), {principal:{kind:'guest'}})).status, 403)
})
