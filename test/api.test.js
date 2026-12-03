/**
 * 设置页数据通道的测试。
 *
 * 两层：
 *   1. 路由逻辑本身（方法、同源判断、请求体、错误透出）——用假操作；
 *   2. 与工具共用同一套操作——通过 HTTP 添加的机器，`machine` 工具能立刻看到。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { API_PATH, apply } from '../index.js'
import { createMachinesApi } from '../host/api.js'
import { createFakeContext, createFakeCredentials, createFakeStorage, toolNamed } from './fake-ctx.js'

/**
 * 用假的 node:http 请求/响应驱动真实的路由处理器。
 * 这样测到的是插件真正注册的那条路由，而不是另造一个。
 */
async function invokeRoute(route, { method = 'GET', headers = {}, body } = {}) {
  const listeners = {}
  const req = {
    method,
    headers,
    on(event, listener) {
      ;(listeners[event] ??= []).push(listener)
      return req
    },
    destroy() {},
  }
  let settle
  const response = new Promise((resolve) => { settle = resolve })
  const res = {
    statusCode: 200,
    headersSent: {},
    setHeader(key, value) { this.headersSent[key] = value },
    end(chunk) {
      settle({ status: this.statusCode, headers: this.headersSent, json: chunk ? JSON.parse(chunk) : undefined })
    },
  }
  const running = route.handler(req, res)
  if (body !== undefined) for (const listener of listeners.data ?? []) listener(Buffer.from(body))
  for (const listener of listeners.end ?? []) listener()
  await running
  return response
}

/** 用记录调用的假操作构造 api，便于断言"路由把什么交给了业务层"。 */
function apiWithFakes() {
  const calls = []
  const api = createMachinesApi({
    async list() {
      calls.push(['list'])
      return [{ id: 'm-1', host: '10.0.0.1', user: 'root', port: 22, label: '', authMethod: 'password', addedAt: 1 }]
    },
    async add(input) {
      calls.push(['add', input])
      return { created: true, machine: { id: 'm-2' } }
    },
    async drop(id) {
      calls.push(['drop', id])
      return { existed: true, id }
    },
  })
  return { api, calls }
}

test('GET 返回机器列表', async () => {
  const { api } = apiWithFakes()
  const result = await api({ method: 'GET', headers: {} })
  assert.equal(result.status, 200)
  assert.equal(result.json.machines.length, 1)
})

test('POST add 把 payload 原样交给业务层，且不回传密钥', async () => {
  const { api, calls } = apiWithFakes()
  const result = await api({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'add', host: '10.0.0.9', user: 'root', password: 'topsecret' }),
  })
  assert.equal(result.status, 200)
  assert.equal(calls[0][0], 'add')
  assert.equal(calls[0][1].password, 'topsecret')
  assert.equal(JSON.stringify(result.json).includes('topsecret'), false)
  // 旧实现/未验证的 add 不带 connect 字段，页面不用判空两种形态。
  assert.equal('connect' in result.json, false)
})

test('add 的连接验证结果原样回传页面', async () => {
  const api = createMachinesApi({
    async add() {
      return {
        created: true,
        machine: { id: 'm-9' },
        connect: { ok: false, detail: '认证失败：用户名、密码或私钥不被接受。', hint: 'ssh -v root@10.0.0.9' },
      }
    },
  })
  const result = await api({
    method: 'POST',
    headers: {},
    body: JSON.stringify({ action: 'add', host: '10.0.0.9', user: 'root', password: 'x' }),
  })
  assert.equal(result.status, 200)
  assert.equal(result.json.connect.ok, false)
  assert.match(result.json.connect.hint, /ssh -v root@10\.0\.0\.9/)
})

test('POST drop 转发 id', async () => {
  const { api, calls } = apiWithFakes()
  const result = await api({ method: 'POST', headers: {}, body: JSON.stringify({ action: 'drop', id: 'm-1' }) })
  assert.equal(result.status, 200)
  assert.deepEqual(calls[0], ['drop', 'm-1'])
})

test('未知 action、坏 JSON、不支持的方法都被拒', async () => {
  const { api } = apiWithFakes()

  const unknown = await api({ method: 'POST', headers: {}, body: JSON.stringify({ action: 'nope' }) })
  assert.equal(unknown.status, 400)
  assert.match(unknown.json.error, /add 或 drop/)

  const broken = await api({ method: 'POST', headers: {}, body: '{not json' })
  assert.equal(broken.status, 400)
  assert.match(broken.json.error, /JSON/)

  const notObject = await api({ method: 'POST', headers: {}, body: '"str"' })
  assert.equal(notObject.status, 400)

  const put = await api({ method: 'PUT', headers: {}, body: '' })
  assert.equal(put.status, 405)
})

test('跨站 Origin 被拒，同源 Origin 放行', async () => {
  const { api } = apiWithFakes()

  const cross = await api({ method: 'GET', headers: { origin: 'https://evil.example', host: '127.0.0.1:52984' } })
  assert.equal(cross.status, 403)

  const same = await api({ method: 'GET', headers: { origin: 'http://127.0.0.1:52984', host: '127.0.0.1:52984' } })
  assert.equal(same.status, 200)

  const none = await api({ method: 'GET', headers: { host: '127.0.0.1:52984' } })
  assert.equal(none.status, 200, '同源 fetch 通常不带 Origin')
})

test('业务层抛错时，原因原样回到 400，供页面显示', async () => {
  const api = createMachinesApi({
    async list() { return [] },
    async add() { throw new Error('必须且只能提供 password 或 privateKey 其中之一') },
    async drop() { return { existed: false, id: 'x' } },
  })
  const result = await api({ method: 'POST', headers: {}, body: JSON.stringify({ action: 'add' }) })
  assert.equal(result.status, 400)
  assert.match(result.json.error, /password 或 privateKey/)
})

test('插件把路由注册在固定路径上，且是精确匹配', () => {
  const { ctx, routes } = createFakeContext({
    storageDomain: createFakeStorage().facility,
    credentials: createFakeCredentials(),
  })
  apply(ctx)

  assert.equal(routes.length, 2)
  assert.equal(routes[1].kind, 'exact')
  assert.equal(routes[1].path, '/winch/api/deployment')
  assert.equal(routes[0].kind, 'exact')
  assert.equal(routes[0].path, API_PATH)
  assert.equal(typeof routes[0].handler, 'function')
})

test('通过 HTTP 登记的机器，工具能立刻看到（同一套操作）', async () => {
  const storage = createFakeStorage()
  const credentials = createFakeCredentials()
  const { ctx, tools, routes } = createFakeContext({ storageDomain: storage.facility, credentials })
  apply(ctx)
  const [route] = routes

  const added = await invokeRoute(route, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'add', host: '10.0.0.9', user: 'root', password: 'pw', label: '来自页面', verify: false }),
  })
  assert.equal(added.status, 200)
  assert.equal(added.json.created, true)

  const tool = toolNamed(tools, 'machine')
  const listed = await tool.execute({ action: 'list' }, {})
  assert.equal(listed.machines.length, 1)
  assert.equal(listed.machines[0].host, '10.0.0.9')
  assert.equal(listed.machines[0].label, '来自页面')

  // 反向：工具删掉，页面再查就空了。
  await tool.execute({ action: 'drop', id: listed.machines[0].id }, {})
  const after = await invokeRoute(route, { method: 'GET' })
  assert.deepEqual(after.json.machines, [])
})

test('页面与工具走的是同一条路由数据，密码不出现在 GET 响应里', async () => {
  const { ctx, routes } = createFakeContext({
    storageDomain: createFakeStorage().facility,
    credentials: createFakeCredentials(),
  })
  apply(ctx)
  const [route] = routes

  await invokeRoute(route, {
    method: 'POST',
    headers: {},
    body: JSON.stringify({ action: 'add', host: '10.0.0.8', user: 'root', password: 'plaintext-secret', verify: false }),
  })
  const listed = await invokeRoute(route, { method: 'GET' })
  assert.equal(JSON.stringify(listed.json).includes('plaintext-secret'), false)
  assert.equal(listed.json.machines[0].authMethod, 'password')
})
