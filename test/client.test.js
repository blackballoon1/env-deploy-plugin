import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { createDeployments, deploymentApi } from '../host/deployment.js'

// Load the browser factory's pure data contract only. No React renderer or simulated UI.
let factory
runInNewContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'), {
  window: { __ModuleLoader__: { load: entry => { factory = entry.factory } } },
})
const { deploymentUrl, decisionRequest, parseDeployment, parseMachines, statusLabels } = factory(() => ({})).deploymentContracts
const sid = 'session /a'
function proposal() {
  const store = createDeployments()
  store.propose(sid, store.invalidate(sid), { model: 'my-model', assets: [{ action: 'image', machine_ids: ['x'], image: 'img:1' }], changes: ['source:2 原值 → 新值'] })
  return store
}
for (const [action, phase] of [['confirm', 'confirmed'], ['cancel', 'cancelled']]) {
  test(`client ${action} contract agrees with the real deployment API`, () => {
    const store = proposal(), url = deploymentUrl(sid)
    assert.equal(url, '/winch/api/deployment?sessionId=session%20%2Fa')
    const plan = parseDeployment(deploymentApi(store, { method: 'GET', url }).json)
    assert.equal(plan.assets[0].image, 'img:1'); assert.match(plan.changes[0], /原值 → 新值/)
    const request = decisionRequest(sid, plan, action)
    assert.equal(request.url, url)
    const result = deploymentApi(store, { method: 'POST', url, headers: { host: 'localhost', origin: 'http://localhost', 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }, body: JSON.stringify(request.payload) })
    assert.equal(result.status, 200)
    const after = parseDeployment(result.json)
    assert.equal(after.phase, phase)
    assert.equal(decisionRequest(sid, after, action), null)
    assert.equal(parseDeployment(deploymentApi(store, { method: 'GET', url: deploymentUrl('other') }).json), null)
  })
}
test('a missing session, stale phase, or unrecognized decision cannot create an action request', () => {
  const plan = proposal().get(sid)
  for (const id of ['', ' ', null, undefined]) {
    assert.equal(deploymentUrl(id), null); assert.equal(decisionRequest(id, plan, 'confirm'), null)
  }
  assert.equal(decisionRequest(sid, plan, 'other'), null)
  assert.equal(decisionRequest(sid, { ...plan, phase: 'assets_running' }, 'cancel'), null)
})
test('valid empty responses differ from malformed records and actual probe data is retained', () => {
  assert.equal(parseDeployment({ deployment: null }), null); assert.throws(() => parseDeployment({}), /不完整/)
  assert.throws(() => parseDeployment({ deployment: { ...proposal().get(sid), changes: [{}] } }), /不完整/)
  assert.throws(() => parseMachines({}), /无效/); assert.deepEqual(parseMachines({ machines: [] }), [])
  const machines = [{ id: 'm', health: { at: 999, summary: '磁盘不足' } }]
  assert.equal(parseMachines({ machines }), machines)
  assert.deepEqual(Object.keys(statusLabels).sort(), ['completed', 'failed', 'killed', 'pending', 'running'])
})
