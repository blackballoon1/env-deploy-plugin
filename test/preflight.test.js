/**
 * 预检的纯函数测试：命令构造、结果解析、判定与放行闸门。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  assessConsistency,
  assessMachine,
  buildImageIdCommand,
  buildPathCommand,
  buildPeerCommand,
  buildPortCommand,
  gate,
  normalizePort,
  parseImageId,
  parsePortState,
} from '../host/preflight.js'

test('端口默认 8000，非法值直接抛', () => {
  assert.equal(normalizePort(undefined), 8000)
  assert.equal(normalizePort(9000), 9000)
  assert.throws(() => normalizePort(0), /端口非法/)
  assert.throws(() => normalizePort(70000), /端口非法/)
  assert.throws(() => normalizePort('8000; rm -rf /'), /端口非法/)
})

test('命令里的镜像与路径都被引号包住', () => {
  assert.match(buildImageIdCommand('quay.io/a/b:1'), /quay\.io\/a\/b:1' 2>\/dev\/null \|\| echo missing/)
  assert.match(buildPathCommand("/data/models/x's"), /test -d '\/data\/models\/x'\\''s'/)
  assert.match(buildPeerCommand('10.0.1.6'), /ping -c 1 -W 2 '10\.0\.1\.6'/)
  // 端口检查同时兼容 ss 与 netstat，两者都没有时回 unknown。
  const port = buildPortCommand(8000)
  assert.match(port, /command -v ss/)
  assert.match(port, /command -v netstat/)
  assert.match(port, /echo unknown/)
  assert.match(port, /:8000\$/)
})

test('解析镜像 ID：只有 sha256 才算存在', () => {
  assert.equal(parseImageId('sha256:abc123\n'), 'sha256:abc123')
  assert.equal(parseImageId('missing\n'), undefined)
  assert.equal(parseImageId(''), undefined)
  assert.equal(parseImageId('docker: Error\n'), undefined)
})

test('解析端口状态', () => {
  assert.equal(parsePortState('free'), 'free')
  assert.equal(parsePortState('busy\n'), 'busy')
  assert.equal(parsePortState('unknown'), 'unknown')
  // 多行输出取最后一行，避免把前面的日志当成结论。
  assert.equal(parsePortState('warning: something\nbusy'), 'busy')
})

test('单机判定：镜像缺失是红项，并且指向 assets_prepare', () => {
  const findings = assessMachine({ machineId: 'm1', image: 'quay.io/a/b:1', imageId: undefined, pathOk: true, portState: 'free' })
  assert.equal(findings[0].status, 'fail')
  assert.match(findings[0].detail, /assets_prepare/)
  assert.equal(findings[1].status, 'ok')
  assert.equal(findings[2].status, 'ok')
})

test('单机判定：路径不可读、端口被占都是红项；工具缺失是警告', () => {
  const findings = assessMachine({
    machineId: 'm1',
    image: 'img',
    imageId: 'sha256:deadbeef',
    pathOk: false,
    portState: 'busy',
    storagePath: '/data/models/x',
  })
  const byId = Object.fromEntries(findings.map((finding) => [finding.id, finding]))
  assert.equal(byId.path.status, 'fail')
  assert.match(byId.path.detail, /不存在或不可读/)
  assert.equal(byId.port.status, 'fail')

  const unknownPort = assessMachine({ machineId: 'm1', imageId: 'sha256:x', portState: 'unknown' })
  assert.equal(unknownPort.find((f) => f.id === 'port').status, 'warn')
})

test('数据网不通只算警告——ICMP 被挡不代表故障', () => {
  const findings = assessMachine({
    machineId: 'm1',
    imageId: 'sha256:x',
    peers: [{ ip: '10.0.1.6', ok: false }, { ip: '10.0.1.7', ok: true }],
  })
  const peer = findings.filter((finding) => finding.id.startsWith('peer:'))
  assert.equal(peer.length, 2)
  assert.equal(peer[0].status, 'warn')
  assert.match(peer[0].detail, /HCCL/)
  assert.equal(peer[1].status, 'ok')
})

test('跨机一致性：镜像不同是红项，相同时给确认', () => {
  const same = assessConsistency([
    { machineId: 'm1', imageId: 'sha256:aaa' },
    { machineId: 'm2', imageId: 'sha256:aaa' },
  ])
  assert.equal(same[0].status, 'ok')

  const differ = assessConsistency([
    { machineId: 'm1', imageId: 'sha256:aaa' },
    { machineId: 'm2', imageId: 'sha256:bbb' },
  ])
  assert.equal(differ[0].status, 'fail')
  assert.match(differ[0].detail, /不一致/)

  // 缺镜像时不重复报错（各自的条目里已经报过）。
  assert.deepEqual(assessConsistency([{ machineId: 'm1', imageId: 'sha256:a' }, { machineId: 'm2' }]), [])
})

test('放行闸门：有红项就不进入启动', () => {
  const blocked = gate([
    { id: 'a', label: '端口', status: 'fail', detail: '' },
    { id: 'b', label: '镜像', status: 'ok', detail: '' },
  ])
  assert.equal(blocked.ready, false)
  assert.match(blocked.verdict, /不进入启动/)
  assert.match(blocked.verdict, /端口/)
  assert.equal(blocked.blocking.length, 1)

  const passed = gate([{ id: 'a', label: 'x', status: 'ok', detail: '' }])
  assert.equal(passed.ready, true)
  assert.match(passed.verdict, /可以启动/)

  const warned = gate([
    { id: 'a', label: 'x', status: 'ok', detail: '' },
    { id: 'b', label: 'y', status: 'warn', detail: '' },
  ])
  assert.equal(warned.ready, true)
  assert.match(warned.verdict, /1 项警告/)
})
