import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { createEvaluationService, listEvaluationModelConfigs, readEvaluationWorker } from '../packages/testing/dsh/evaluation.js'

const request = {location:'local', dataset:'gsm8k', modelConfig:'verified_chat', confirmed:true}
async function fixture(t, options = {}) {
  const rootDir = await mkdtemp(join(tmpdir(), 'dsh-eval-test-'))
  const before = process.env.DSH_AISBENCH_MODEL_CONFIGS
  const beforeImage = process.env.DSH_AISBENCH_LCB_SCORER_IMAGE
  delete process.env.DSH_AISBENCH_LCB_SCORER_IMAGE
  process.env.DSH_AISBENCH_MODEL_CONFIGS = 'verified_chat,../../bad, --flag,verified_chat'
  t.after(async () => {
    if (before === undefined) delete process.env.DSH_AISBENCH_MODEL_CONFIGS
    else process.env.DSH_AISBENCH_MODEL_CONFIGS = before
    if (beforeImage === undefined) delete process.env.DSH_AISBENCH_LCB_SCORER_IMAGE
    else process.env.DSH_AISBENCH_LCB_SCORER_IMAGE = beforeImage
    await rm(rootDir, {recursive:true, force:true})
  })
  return {rootDir, service:createEvaluationService({rootDir, platform:'linux', ...options})}
}

test('rejects missing authorization, shell/code injection and unregistered hosts before creating a run', async t => {
  const {service} = await fixture(t, {executeRun:assert.fail})
  assert.deepEqual(listEvaluationModelConfigs(), ['verified_chat'])
  for (const patch of [{confirmed:false}, {modelConfig:'../../x.py'}, {modelConfig:'v; touch /tmp/foo'},
    {dataset:'__proto__'}, {dataset:'textvqa'}, {dataset:'livecodebench'}, {location:'ssh',target:'-oProxyCommand=test'},
    {location:'ssh',target:'unregistered'}, {command:'id'}, {location:'local',target:'other'}]) {
    await assert.rejects(service.start('A', {...request, ...patch}, {allowedTargets:['node-a']}))
  }
  assert.deepEqual(await service.list('A'), [])
})

test('background record isolated by session, survives restart, and never upgrades unverified results', async t => {
  let release, finished
  const gate = new Promise(r => {release=r}), done = new Promise(r => {finished=r})
  const metric = {dataset:'gsm8k', metric:'accuracy', value:0, source:'outputs/stamp/results/model/gsm8k.json'}
  const {rootDir, service} = await fixture(t,{executeRun:async (_run, progress) => {
    progress('preflight'); progress('evaluating'); progress('evaluating'); progress('secret raw log');
    await gate; progress('collecting'); return {metrics:[metric]}
  },
    onUpdate:(_, run) => {if (run.status !== 'running') finished(run)}})
  const started = await service.start('../userA', {...request, location:'ssh',target:'node-a'}, {allowedTargets:['node-a']})
  assert.equal(started.status, 'running')
  assert.equal(started.phase, 'submitted')
  const live = await service.get('../userA', started.runId)
  assert.equal(live.phase, 'evaluating')
  assert.equal(live.logs.length, 3)
  assert.doesNotMatch(live.logs.join(), /secret/)
  await assert.rejects(service.start('../userA',request), /已有任务/)
  assert.equal(await service.get('B', started.runId), null)
  assert.deepEqual(await service.list('B'), [])
  assert.equal(await service.get('../userA', '../userB'), null)
  const afterRestart = createEvaluationService({rootDir})
  assert.equal((await afterRestart.get('../userA', started.runId)).status,'incomplete')
  release(); const result = await done
  assert.equal(result.status, 'incomplete'); assert.deepEqual(result.metrics, [metric])
  assert.deepEqual((await afterRestart.list('../userA'))[0], result)
})

test('worker protocol captures phases and discards large stderr; excessive stdout stops tracking', async () => {
  function worker() {
    return Object.assign(new EventEmitter(), {stdout:new PassThrough(), stderr:new PassThrough(), kill() {this.killed = true}})
  }
  const child = worker(), phases = []
  const report = readEvaluationWorker(child, phase => phases.push(phase), new AbortController().signal)
  child.stdout.write('{"phase":"eval')
  child.stdout.write('uating"}\n')
  child.stderr.write(Buffer.alloc(1024 * 1024, 'x'))
  child.stdout.write('{"result":{"metrics":[]}}\n')
  child.emit('close', 0)
  assert.deepEqual(await report, {metrics:[]})
  assert.deepEqual(phases, ['evaluating'])
  const noisy = worker()
  const rejected = readEvaluationWorker(noisy, assert.fail, new AbortController().signal)
  noisy.stdout.write(Buffer.alloc(1024 * 1024))
  await assert.rejects(rejected, /超过上限/)
  assert.equal(noisy.killed, true)
})

test('verified GSM8K completion requires a matching aggregate and correct split', async t => {
  const source = 'outputs/stamp/results/chat/gsm8k.json'
  const evidence = {correct:0,expected:1319,valid:1319,source,splitBlob:'e4c2ff4942b9a78bd74f04141224c11e28d12dc9'}
  let resolveFinal
  const {service} = await fixture(t, {executeRun:async () => ({evidence, metrics:[{dataset:'gsm8k', source, metric:'accuracy', value:0}]}),
    onUpdate:(_,r) => {if(r.status !== 'running') resolveFinal(r)}})
  for (const [index, [patch, expected]] of [[{}, 'completed'], [{valid:1318}, 'incomplete'], [{valid:1319, correct:100}, 'incomplete']].entries()) {
    Object.assign(evidence, patch)
    const done = new Promise(r => {resolveFinal=r})
    await service.start('verify-' + index, request)
    assert.equal((await done).status, expected)
  }
})

for (const [label, result, status] of [['exit zero without result',{metrics:[]},'incomplete'], ['cli failure',{failure:'cli-exit', code:7},'failed'], ['transport failure',null,'failed']]) {
  test(`${label}: no fabricated score`, async t => {
    let finished
    const done = new Promise(r => {finished=r})
    const {service} = await fixture(t,{executeRun: async () => {if (result) return result; throw Error('credential should not leak')}, onUpdate:(_,r) => {if(r.status !== 'running') finished(r)}})
    await service.start('A', request)
    const final = await done
    assert.equal(final.status, status); assert.deepEqual(final.metrics, []); assert.doesNotMatch(JSON.stringify(final), /credential should not leak/)
  })
}


test('new datasets register; LiveCodeBench needs an administrator-pinned image', async t => {
  let resolveFinal
  const {service} = await fixture(t, {executeRun:async run => ({metrics: run.dataset === 'livecodebench' ? [
    {dataset:'lcb_code_generation_v4_v5_v6', metric:'pass@1', value:71, source:'outputs/stamp/results/chat/lcb_code_generation_v4_v5_v6.json'},
  ] : []}), onUpdate:(_,run) => {if (run.status !== 'running') resolveFinal(run)}})
  assert.ok(service.datasets().includes('aime2026'))
  assert.ok(!service.datasets().includes('livecodebench'))
  await assert.rejects(service.start('lcb', {...request, dataset:'livecodebench'}), /离线评分镜像/)
  process.env.DSH_AISBENCH_LCB_SCORER_IMAGE = 'example/scorer:latest'
  assert.ok(!service.datasets().includes('livecodebench'))
  process.env.DSH_AISBENCH_LCB_SCORER_IMAGE = 'example/scorer@sha256:' + 'a'.repeat(64)
  assert.ok(service.datasets().includes('livecodebench'))
  for (const dataset of ['livecodebench', 'aime2026']) {
    const done = new Promise(r => {resolveFinal=r})
    const row = await service.start(dataset, {...request, dataset})
    assert.equal(row.dataset, dataset)
    const result = await done
    assert.equal(result.status, 'incomplete')
    assert.equal(result.metrics[0]?.value, dataset === 'livecodebench' ? 71 : undefined)
  }
})
