/**
 * `machine` 工具的端到端逻辑测试（假 ctx，不碰网络与真机）。
 *
 * 覆盖的是最容易被改坏、也最贵的三件事：
 *   1. 输入校验（host / user / 凭据二选一）；
 *   2. 幂等（同一台机器重复登记是覆盖，不是新增）；
 *   3. 密钥不外泄（域记录里没有密钥，工具返回值里也没有）。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { apply } from '../index.js'
import { withAddConnectionCheck } from '../host/machines-ops.js'
import { createFakeContext, createFakeCredentials, createFakeStorage, toolNamed } from './fake-ctx.js'

/** 挂载插件并返回 `machine` 工具与它背后的假服务。 */
function setup() {
  const storage = createFakeStorage()
  const credentials = createFakeCredentials()
  const { ctx, tools } = createFakeContext({ storageDomain: storage.facility, credentials })
  apply(ctx)
  return {
    machine: toolNamed(tools, 'machine'),
    storage,
    credentials,
    machinesTable: () => storage.tables.get('machines'),
  }
}

// verify:false —— 逻辑层测试不碰网络；登记即验连的包装有自己独立的假 verify 测试。
const ALICE = { action: 'add', host: '10.0.0.5', user: 'root', password: 's3cret', verify: false }

test('list 在空清单时给出可执行的下一步', async () => {
  const { machine } = setup()
  const value = await machine.execute({ action: 'list' }, {})
  assert.equal(value.action, 'list')
  assert.deepEqual(value.machines, [])
  assert.match(machine.output.render({}, value)[0].text, /还没有登记任何机器/)
})

test('add 后能 list 到，且 id 由 host 与 port 推导', async () => {
  const { machine } = setup()
  const added = await machine.execute(ALICE, {})
  assert.equal(added.message.includes('10.0.0.5'), true)

  const listed = await machine.execute({ action: 'list' }, {})
  assert.equal(listed.machines.length, 1)
  assert.deepEqual(listed.machines[0], {
    id: 'm-10-0-0-5-22',
    host: '10.0.0.5',
    user: 'root',
    port: 22,
    label: '',
    authMethod: 'password',
    addedAt: listed.machines[0].addedAt,
  })
  assert.equal(typeof listed.machines[0].addedAt, 'number')
})

test('同一台机器重复登记是覆盖，不是新增', async () => {
  const { machine, machinesTable } = setup()
  await machine.execute(ALICE, {})
  const first = machinesTable().get('m-10-0-0-5-22')
  await machine.execute({ ...ALICE, label: '第二批' }, {})
  const second = machinesTable().get('m-10-0-0-5-22')

  assert.equal(machinesTable().size, 1)
  assert.equal(second.label, '第二批')
  assert.equal(second.addedAt, first.addedAt, '覆盖时必须保留首次登记时间')
})

test('密钥只进凭据存储，域记录与返回值里都没有', async () => {
  const { machine, machinesTable, credentials } = setup()
  const value = await machine.execute(ALICE, {})

  const record = machinesTable().get('m-10-0-0-5-22')
  const serialized = JSON.stringify(record)
  assert.equal(serialized.includes('s3cret'), false, '域记录里不能出现密钥')
  assert.equal(record.authMethod, 'password')
  assert.equal(JSON.stringify(value).includes('s3cret'), false, '工具返回值里不能出现密钥')

  const grant = credentials.records.get('winch/m-10-0-0-5-22')
  assert.equal(grant.kind, 'grant')
  assert.deepEqual(grant.payload, { method: 'password', secret: 's3cret' })
})

test('私钥登记走 privateKey 分支', async () => {
  const { machine, credentials } = setup()
  await machine.execute({ action: 'add', host: '10.0.0.6', user: 'root', verify: false, privateKey: '-----BEGIN KEY-----\nx\n-----END KEY-----' }, {})
  const grant = credentials.records.get('winch/m-10-0-0-6-22')
  assert.equal(grant.payload.method, 'privateKey')
})

test('drop 同时移除记录与凭据', async () => {
  const { machine, machinesTable, credentials } = setup()
  await machine.execute(ALICE, {})
  const dropped = await machine.execute({ action: 'drop', id: 'm-10-0-0-5-22' }, {})

  assert.match(dropped.message, /已移除/)
  assert.equal(machinesTable().size, 0)
  assert.equal(credentials.records.has('winch/m-10-0-0-5-22'), false)
})

test('drop 不存在的 id 是幂等的', async () => {
  const { machine } = setup()
  const dropped = await machine.execute({ action: 'drop', id: 'm-1-2-3-4-22' }, {})
  assert.match(dropped.message, /不在清单里/)
})

test('凭据缺失或重复都被拒', async () => {
  const { machine } = setup()
  await assert.rejects(
    () => machine.execute({ action: 'add', host: '10.0.0.7', user: 'root' }, {}),
    /必须且只能提供 password 或 privateKey/,
  )
  await assert.rejects(
    () => machine.execute({ action: 'add', host: '10.0.0.7', user: 'root', password: 'a', privateKey: 'b' }, {}),
    /必须且只能提供 password 或 privateKey/,
  )
})

test('非法 host 与 user 被拒，避免进 shell 后被当成参数', async () => {
  const { machine } = setup()
  await assert.rejects(() => machine.execute({ ...ALICE, host: '-oProxyCommand=calc' }, {}), /host/)
  await assert.rejects(() => machine.execute({ ...ALICE, host: '10.0.0.5; rm -rf /' }, {}), /host/)
  await assert.rejects(() => machine.execute({ ...ALICE, user: 'root; id' }, {}), /user/)
})

test('端口必须是整数范围内', async () => {
  const { machine } = setup()
  await assert.rejects(() => machine.execute({ ...ALICE, port: 0 }, {}), /port/)
  await assert.rejects(() => machine.execute({ ...ALICE, port: 70000 }, {}), /port/)
})

test('域只被打开一次，多次调用复用同一句柄', async () => {
  const { machine, storage } = setup()
  await machine.execute({ action: 'list' }, {})
  await machine.execute(ALICE, {})
  await machine.execute({ action: 'list' }, {})
  assert.equal(storage.specs.length, 1, 'storageDomain.open 应该只发生一次')
  assert.equal(storage.specs[0].name, 'winch')
  assert.equal(storage.specs[0].version, 1)
})
test('withAddConnectionCheck：验证失败不回滚登记，connect 附在结果里', async () => {
  const wrapped = withAddConnectionCheck(
    { add: async () => ({ created: true, machine: { id: 'm-10-0-0-5-22' } }) },
    async () => ({ ok: false, detail: '认证失败：用户名、密码或私钥不被接受。', hint: 'ssh -v root@10.0.0.5' }),
  )
  const result = await wrapped.add({ action: 'add', host: '10.0.0.5', user: 'root', password: 'x' })
  assert.equal(result.created, true, '验证失败时登记必须保留')
  assert.equal(result.connect.ok, false)
  assert.match(result.connect.detail, /认证失败/)
  assert.match(result.connect.hint, /ssh -v root@10\.0\.0\.5/)
})

test('withAddConnectionCheck：验证通过时 connect.ok 为 true', async () => {
  const wrapped = withAddConnectionCheck(
    { add: async () => ({ created: true, machine: { id: 'm-1' } }) },
    async () => ({ ok: true, detail: 'SSH 可连，认证通过。', hint: '' }),
  )
  const result = await wrapped.add({ action: 'add', host: 'h', user: 'root', password: 'x' })
  assert.equal(result.connect.ok, true)
})

test('withAddConnectionCheck：verify:false 跳过验证，结果不带 connect 字段', async () => {
  let called = 0
  const wrapped = withAddConnectionCheck(
    { add: async () => ({ created: true, machine: { id: 'm-1' } }) },
    async () => { called += 1; return { ok: true, detail: '', hint: '' } },
  )
  const result = await wrapped.add({ action: 'add', host: 'h', user: 'root', password: 'x', verify: false })
  assert.equal(called, 0)
  assert.equal('connect' in result, false)
})

test('withAddConnectionCheck：verify 自己抛错也不让登记失败', async () => {
  const wrapped = withAddConnectionCheck(
    { add: async () => ({ created: true, machine: { id: 'm-1' } }) },
    async () => { throw new Error('ssh2 依赖缺失') },
  )
  const result = await wrapped.add({ action: 'add', host: 'h', user: 'root', password: 'x' })
  assert.equal(result.created, true)
  assert.equal(result.connect.ok, false)
  assert.match(result.connect.detail, /ssh2/)
})

test('工具 add 在 verify:false 时返回值里没有 connect 字段', async () => {
  const { machine } = setup()
  const value = await machine.execute(ALICE, {})
  assert.equal('connect' in value, false)
  const text = machine.output.render({}, value)[0].text
  assert.equal(text.includes('SSH'), false, '未验证时不应出现连接结论')
})
