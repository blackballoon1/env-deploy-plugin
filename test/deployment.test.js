import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createDeployments, deploymentApi, DEPLOYMENT_PATH } from '../host/deployment.js'
import { apply } from '../index.js'
import { createFakeContext, toolNamed } from './fake-ctx.js'

const image = { action: 'image', machine_ids: ['b', 'a'], image: 'registry/x:v1' }
const weights = { action: 'weights', machine_ids: ['a', 'b'], repo: 'org/weights', storage_path: '/data/model', download_tool: 'hf' }
const spec = { model: 'M', assets: [image, weights], changes: ['MODEL_PATH → /data/model'], source: 'test', blockIds: ['B1'] }
const scope = { machine_ids: image.machine_ids, image: image.image, storage_path: weights.storage_path }
const headers = { host: 'localhost', origin: 'http://localhost', 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }
function plan(store) { return store.propose('s', store.invalidate('s'), spec) }
function decision(store, id, extra = {}) { return deploymentApi(store, { method: 'POST', body: JSON.stringify({ action: 'confirm', id, sessionId: 's' }), headers, ...extra }) }

test('confirmation is exact, session-bound, current, browser-only and cannot be replayed', () => {
  const store = createDeployments()
  assert.equal(deploymentApi(store, { method: 'GET', url: `${DEPLOYMENT_PATH}?sessionId=s` }).json.deployment, null)
  const stale = store.invalidate('s')
  const id = plan(store)
  assert.throws(() => store.propose('s', stale, spec), /取代/)
  assert.throws(() => store.startAsset('s', image), /确认/)
  assert.throws(() => store.decide('another', id, 'confirm'), /没有部署方案/)
  assert.equal(decision(store, id, { headers: {} }).status, 403)
  assert.equal(decision(store, id, { headers: { ...headers, origin: 'https://other' } }).status, 403)
  assert.equal(decision(store, 'stale').status, 409)
  assert.equal(decision(store, id).json.deployment.phase, 'confirmed')
  assert.equal(decision(store, id).status, 409)
  for (const modified of [{ ...image, image: 'wrong' }, { ...image, machine_ids: ['a'] }, { ...weights, storage_path: '/tmp' }, { ...weights, repo: 'other' }, { ...weights, download_command: 'echo {path}' }]) {
    assert.throws(() => store.startAsset('s', modified), /不一致/)
  }
  const next = plan(store)
  assert.notEqual(next, id)
  store.decide('s', next, 'cancel')
  assert.throws(() => store.startAsset('s', image), /确认/)
  assert.equal(store.get('s').phase, 'cancelled')
})

test('asset/preflight phases track real completions; failures and running prevent progression', () => {
  const store = createDeployments()
  decision(store, plan(store))
  const t = store.startAsset('s', { ...image, machine_ids: ['a','b'] })
  t.setJob('j1')
  assert.throws(() => store.invalidate('s'), /正在执行/)
  assert.throws(() => store.startAsset('s', image), /正在执行/)
  assert.throws(() => store.startPreflight('s', scope), /全部资产/)
  t.finish('completed', [{ machine: 'a', ok: true, note: '镜像已存在' }])
  assert.equal(store.get('s').phase, 'assets_waiting')
  store.startAsset('s', weights).finish('failed', [{ machine: 'b', ok: false, note: '磁盘空间不足' }])
  assert.equal(store.get('s').phase, 'assets_failed')
  assert.equal(store.get('s').tasks[1].results[0].note, '磁盘空间不足')
  assert.throws(() => store.startPreflight('s', scope), /全部资产/)
  store.startAsset('s', weights).finish('completed', [])
  assert.equal(store.get('s').phase, 'assets_ready')
  assert.throws(() => store.startPreflight('s', { ...scope, image: 'other' }), /不一致/)
  assert.throws(() => store.startPreflight('s', { ...scope, storage_path: '/wrong' }), /不一致/)
  const finish = store.startPreflight('s', scope)
  assert.equal(store.get('s').phase, 'preflight_running')
  finish(false, '红项', [{ status: 'fail' }])
  assert.equal(store.get('s').phase, 'preflight_failed')
  store.startPreflight('s', scope)(true, '预检通过（未启动）')
  assert.equal(store.get('s').phase, 'preflight_passed')
})

test('registered download and preflight tools fail before storage/SSH/jobs without authority', async () => {
  const { ctx, tools } = createFakeContext()
  apply(ctx)
  for (const [name, args] of [['assets_prepare', image], ['plan_preflight', scope]]) {
    await assert.rejects(toolNamed(tools, name).execute(args, { agent: { id: 's' } }), /没有部署方案/)
    await assert.rejects(toolNamed(tools, name).execute({ ...args, sessionId: 's' }, {}), /会话 id/)
  }
})

test('deployment route admits only the authenticated browser, not API peers or forged browser headers', async () => {
  for (const [admission, expected] of [[{ rejection: 401 }, 401], [{ peer: { id: 'api' } }, 403], [{ peer: { id: 'browser' } }, 200]]) {
    const { ctx, routes } = createFakeContext({ connection: { browserPeer: { id: 'browser' }, admit: () => admission } })
    apply(ctx)
    const route = routes.find(r => r.path === DEPLOYMENT_PATH)
    const res = { statusCode: 200, setHeader() {}, end(chunk) { this.json = JSON.parse(chunk) } }
    await route.handler({ method: 'GET', url: `${DEPLOYMENT_PATH}?sessionId=s`, headers }, res)
    assert.equal(res.statusCode, expected)
    if (expected === 200) assert.deepEqual(res.json, { deployment: null })
  }
})
