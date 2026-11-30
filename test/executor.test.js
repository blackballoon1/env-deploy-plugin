/**
 * 执行器缝的测试。
 *
 * 这里不连任何机器：转义、截断、结果规范化、错误归因都是纯函数，
 * 假执行器负责证明"编排层可以不碰真机"。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  capText,
  describeConnectError,
  normalizeResult,
  shellQuote,
} from '../host/executor.js'
import { createFakeExecutor } from './fake-executor.js'

test('shellQuote 用单引号包裹，并正确逃逸内部单引号', () => {
  assert.equal(shellQuote('abc'), `'abc'`)
  assert.equal(shellQuote('/data/models'), `'/data/models'`)
  assert.equal(shellQuote("a'b"), `'a'\\''b'`)
  assert.equal(shellQuote(''), `''`)
  assert.equal(shellQuote('a b; rm -rf /'), `'a b; rm -rf /'`)
  assert.equal(shellQuote('$HOME `id`'), `'$HOME \`id\`'`)
  assert.equal(shellQuote('line1\nline2'), `'line1\nline2'`)
})

test('shellQuote 拒绝 NUL 字节', () => {
  assert.throws(() => shellQuote('a\u0000b'), /NUL/)
})

test('capText 在限额内原样返回，超出时截断并标记', () => {
  const short = capText('hello', 100)
  assert.deepEqual(short, { text: 'hello', truncated: false })

  const long = capText('x'.repeat(200), 50)
  assert.equal(long.truncated, true)
  assert.match(long.text, /已截断/)
  assert.ok(Buffer.byteLength(long.text, 'utf8') < 200 + 64)
})

test('normalizeResult 把非零退出码标成失败', () => {
  assert.deepEqual(normalizeResult({ code: 0, stdout: 'ok', stderr: '' }), {
    exitCode: 0,
    stdout: 'ok',
    stderr: '',
    ok: true,
  })
  assert.equal(normalizeResult({ code: 3 }).ok, false)
  // 通道没给退出码（例如被信号杀掉）按失败处理，不能默认成功。
  assert.equal(normalizeResult({ code: null }).exitCode, -1)
  assert.equal(normalizeResult({ code: null }).ok, false)
})

test('describeConnectError 把底层错误翻译成用户能行动的结论', () => {
  const auth = describeConnectError(Object.assign(new Error('All configured authentication methods failed'), {
    level: 'client-authentication',
  }))
  assert.match(auth.message, /认证失败/)

  const refused = describeConnectError(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }))
  assert.match(refused.message, /端口不通/)

  const timeout = describeConnectError(Object.assign(new Error('Timed out while waiting for handshake'), { code: 'ETIMEDOUT' }))
  assert.match(timeout.message, /超时/)

  const dns = describeConnectError(Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }))
  assert.match(dns.message, /主机名解析失败/)

  // 未知错误也要给出原始信息，不能吞掉。
  const other = describeConnectError(new Error('something odd'))
  assert.match(other.message, /连接失败/)
  assert.match(other.message, /something odd/)
  // 保留 cause，便于证据包记录。
  assert.equal(other.cause instanceof Error, true)
})

test('假执行器记录命令并回放脚本化结果', async () => {
  const fake = createFakeExecutor({
    handle: (command) => (command.includes('npu-smi') ? { stdout: 'device 0 ok' } : { exitCode: 2, stderr: 'boom' }),
  })

  const npu = await fake.exec('npu-smi info')
  assert.equal(npu.ok, true)
  assert.equal(npu.stdout, 'device 0 ok')

  const failed = await fake.exec('docker ps')
  assert.equal(failed.ok, false)
  assert.equal(failed.exitCode, 2)
  assert.equal(failed.stderr, 'boom')

  assert.deepEqual(fake.commands(), ['npu-smi info', 'docker ps'])
})

test('假执行器支持错误注入、文件读写与幂等断开', async () => {
  const fake = createFakeExecutor({
    handle: (command) => (command.includes('explode') ? new Error('炸了') : undefined),
    files: { '/data/logs/vllm.log': 'a\nb\nc' },
  })

  await assert.rejects(() => fake.exec('explode now'), /炸了/)

  await fake.upload('script', '/tmp/run.sh')
  assert.equal(fake.file('/tmp/run.sh'), 'script')
  assert.equal(fake.uploads.length, 1)

  assert.equal(await fake.tail('/data/logs/vllm.log', 2), 'b\nc')
  assert.equal(await fake.tail('/nope.log'), '')
  assert.equal(await fake.exists('/tmp/run.sh'), true)

  await fake.dispose()
  await fake.dispose()
  assert.equal(fake.counters.disposed, 2)
})
