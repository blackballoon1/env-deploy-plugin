import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { apply } from '../index.js'
import { parseDocument } from '../host/docs.js'
import { createFakeContext, createFakeStorage, toolNamed } from './fake-ctx.js'

test('已注册工具的方案、面板确认、资产失败共用同一次部署记录（不执行 SSH）', async t => {
  const cache = await mkdtemp(join(tmpdir(), 'winch-flow-'))
  const previousCache = process.env.WINCH_DOCS_CACHE
  t.after(async () => {
    if (previousCache === undefined) delete process.env.WINCH_DOCS_CACHE
    else process.env.WINCH_DOCS_CACHE = previousCache
    await rm(cache, { recursive: true, force: true })
  })
  process.env.WINCH_DOCS_CACHE = cache
  const doc = '# Deployment\n\n## 1 Single-Node Deployment\n\n```shell\nexport MODEL_PATH=/before\n```\n'
  await mkdir(join(cache, 'main'))
  await writeFile(join(cache, 'main', 'GLM5.2.md'), doc)
  const block = parseDocument(doc, { file: 'GLM5.2.md', tag: 'main' }).blocks[0]
  const peer = { id: 'browser' }
  const { ctx, tools, routes } = createFakeContext({ connection: { browserPeer: peer, admit: () => ({ peer }) }, storageDomain: createFakeStorage().facility })
  apply(ctx)
  const route = routes.find(r => r.path === '/winch/api/deployment')
  const exec = { agent: { id: 'flow' } }
  const asset = { action: 'image', machine_ids: ['not-registered'], image: 'registry/image:1' }
  async function panel(payload) {
    const req = Readable.from(payload ? [Buffer.from(JSON.stringify(payload))] : [])
    Object.assign(req, { method: payload ? 'POST' : 'GET', url: route.path + '?sessionId=flow', headers: { host: 'localhost', origin: 'http://localhost', 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' } })
    const res = { setHeader() {}, end(body) { this.body = JSON.parse(body) } }
    await route.handler(req, res)
    assert.equal(res.statusCode, 200)
    return res.body.deployment
  }
  const result = await toolNamed(tools, 'plan_render').execute({ model: 'GLM-5.3', block_ids: [block.id], bindings: { MODEL_PATH: '/after' }, check_syntax: false, assets: [asset] }, exec)
  assert.equal(result.status, 'ok')
  const plan = await panel()
  assert.equal(plan.phase, 'awaiting_confirmation'); assert.match(plan.changes.join('\n'), /\/after/)
  const prepare = () => toolNamed(tools, 'assets_prepare').execute(asset, exec)
  await assert.rejects(prepare, /确认/)
  assert.equal((await panel({ action: 'confirm', sessionId: 'flow', id: plan.id })).phase, 'confirmed')
  await assert.rejects(prepare, /没有 id 为/)
  const after = await panel(); assert.equal(after.phase, 'assets_failed'); assert.match(after.tasks[0].results[0].note, /not-registered/)
})
