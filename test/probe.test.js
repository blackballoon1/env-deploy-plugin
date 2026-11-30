/**
 * 环境体检的测试。
 *
 * 解析是纯函数，直接喂真实命令输出；`runProbe` 用假执行器跑完整的五条检查，
 * 覆盖三种最典型的环境：健康、NPU 不可见、磁盘/权限不对。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  countDevices,
  hasAscendRuntime,
  humanBytes,
  parseDf,
  parseDockerVersion,
  parseHttpCode,
  parseKernel,
  parseOsRelease,
  renderFindings,
  runProbe,
  summarize,
} from '../host/probe.js'
import { createFakeExecutor } from './fake-executor.js'

/** 一台健康机器的命令回放。 */
function healthy(overrides = {}) {
  const base = {
    os: 'NAME="CentOS Linux"\nVERSION="7 (Core)"\nPRETTY_NAME="CentOS Linux 7.9.2009 (Core)"\nVERSION_ID="7"\n',
    kernel: '4.19.90-52.22\n',
    devices: '16\n',
    npu: { stdout: 'Driver Version: 25.0.rc2\n', exitCode: 0 },
    dockerVersion: { stdout: 'Docker version 24.0.7, build afdd53b\n', exitCode: 0 },
    runtimes: { stdout: '{"runc":"/usr/bin/runc","ascend":"/usr/local/bin/ascend-docker-runtime"}\n', exitCode: 0 },
    writable: 'yes\n',
    df: 'overlay 209715200 0 209715200 0% /data/models\n',
    quay: '200',
    modelscope: '200',
    ...overrides,
  }
  return createFakeExecutor({
    handle: (command) => {
      if (command.includes('/etc/os-release')) return { stdout: base.os }
      if (command.includes('uname -r')) return { stdout: base.kernel }
      if (command.includes('davinci')) return { stdout: base.devices }
      if (command.includes('npu-smi')) return base.npu
      if (command.includes('docker --version')) return base.dockerVersion
      if (command.includes('docker info')) return base.runtimes
      if (command.includes('test -w')) return { stdout: base.writable }
      if (command.includes('df -P')) return { stdout: base.df }
      if (command.includes('quay.io')) return { stdout: base.quay }
      if (command.includes('modelscope')) return { stdout: base.modelscope }
      return { stdout: '' }
    },
  })
}

const byId = (findings, id) => findings.find((item) => item.id === id)

test('解析 os-release，优先 PRETTY_NAME，缺失时拼 NAME + VERSION', () => {
  assert.equal(
    parseOsRelease('NAME="CentOS Linux"\nVERSION="7 (Core)"\nPRETTY_NAME="CentOS Linux 7.9"').name,
    'CentOS Linux 7.9',
  )
  assert.equal(parseOsRelease('NAME="Ubuntu"\nVERSION="22.04.3 LTS"').name, 'Ubuntu 22.04.3 LTS')
  assert.equal(parseOsRelease(''), undefined)
})

test('解析内核、设备数、Docker 版本、运行时与 HTTP 码', () => {
  assert.equal(parseKernel('  5.10.0-136  \n'), '5.10.0-136')
  assert.equal(countDevices('16\n'), 16)
  assert.equal(countDevices(''), 0)
  assert.equal(countDevices('ls: cannot access'), 0)
  assert.equal(parseDockerVersion('Docker version 24.0.7, build afdd53b'), '24.0.7')
  assert.equal(parseDockerVersion('permission denied while trying to connect'), undefined)
  assert.equal(hasAscendRuntime('{"runc":"/usr/bin/runc","ascend":"/x/ascend"}'), true)
  assert.equal(hasAscendRuntime('{"runc":"/usr/bin/runc"}'), false)
  assert.equal(parseHttpCode('200'), 200)
  assert.equal(parseHttpCode('000'), 0)
})

test('解析 df，字节数来自 1024 块', () => {
  const parsed = parseDf('Filesystem 1024-blocks Used Available Capacity Mounted on\noverlay 104857600 5242880 99614720 5% /data/models')
  assert.equal(parsed.size, 100 * 1024 ** 3)
  assert.equal(parsed.avail, 95 * 1024 ** 3)
  assert.equal(parsed.mount, '/data/models')
  assert.equal(parseDf('garbage'), undefined)
})

test('人类可读的容量', () => {
  assert.equal(humanBytes(3.2 * 1024 ** 4), '3.2 TB')
  assert.equal(humanBytes(512 * 1024 ** 2), '512 MB')
  assert.equal(humanBytes(0), '0 B')
})

test('健康机器五项全过', async () => {
  const findings = await runProbe(healthy(), { storagePath: '/data/models' })
  assert.equal(findings.length, 5)
  assert.deepEqual(findings.map((item) => item.status), ['ok', 'ok', 'ok', 'ok', 'ok'])
  assert.match(byId(findings, 'os').detail, /CentOS Linux 7.9/)
  assert.match(byId(findings, 'npu').detail, /16 个设备/)
  assert.match(byId(findings, 'npu').detail, /驱动 25\.0/)
  assert.match(byId(findings, 'disk').detail, /剩余 200 GB/)
  assert.equal(summarize(findings).verdict, '全部通过，可以继续')
})

test('NPU 不可见是红项，并且说清不是插件能修的', async () => {
  const findings = await runProbe(healthy({ devices: '0\n' }), {})
  const npu = byId(findings, 'npu')
  assert.equal(npu.status, 'fail')
  assert.match(npu.detail, /\/dev\/davinci/)
  assert.match(npu.detail, /插件不做系统级安装/)
  assert.equal(summarize(findings).fail, 1)
  assert.match(summarize(findings).verdict, /不能继续部署/)
})

test('npu-smi 不可用但设备可见，是警告不是红项', async () => {
  const findings = await runProbe(healthy({ npu: { exitCode: 127, stderr: 'npu-smi: command not found' } }), {})
  const npu = byId(findings, 'npu')
  assert.equal(npu.status, 'warn')
  assert.match(npu.detail, /npu-smi 不可用/)
})

test('Docker 权限不足时给出加组或换 root 的结论', async () => {
  const findings = await runProbe(healthy({
    dockerVersion: { exitCode: 1, stderr: 'permission denied while trying to connect to the Docker daemon socket' },
  }), {})
  const docker = byId(findings, 'docker')
  assert.equal(docker.status, 'fail')
  assert.match(docker.detail, /不在 docker 组/)
})

test('没有 Ascend 运行时是警告', async () => {
  const findings = await runProbe(healthy({ runtimes: { stdout: '{"runc":"/usr/bin/runc"}' } }), {})
  assert.equal(byId(findings, 'docker').status, 'warn')
  assert.match(byId(findings, 'docker').detail, /未发现 Ascend 运行时/)
})

test('存储路径不可写时判红项，并指向共享盘', async () => {
  const findings = await runProbe(healthy({ writable: 'no\n' }), { storagePath: '/data/models' })
  const disk = byId(findings, 'disk')
  assert.equal(disk.status, 'fail')
  assert.match(disk.detail, /共享盘没挂上/)
})

test('剩余空间不足时降级：低于下限红项，低于两倍下限警告', async () => {
  // 1 GB 剩余，远低于 100 GB 下限。
  const tight = await runProbe(healthy({ df: 'overlay 209715200 0 1048576 99% /data\n' }), { minAvailGb: 100 })
  assert.equal(byId(tight, 'disk').status, 'fail')

  // 75 GB 剩余：够不下限（100），但在两倍下限以内 → 警告。
  const warn = await runProbe(healthy({ df: 'overlay 209715200 0 78643200 60% /data\n' }), { minAvailGb: 100 })
  assert.equal(byId(warn, 'disk').status, 'warn')
})

test('出网：全通为 ok，全不通与部分不通都是警告', async () => {
  const all = await runProbe(healthy(), {})
  assert.equal(byId(all, 'net').status, 'ok')

  const none = await runProbe(healthy({ quay: '000', modelscope: '000' }), {})
  assert.equal(byId(none, 'net').status, 'warn')
  assert.match(byId(none, 'net').detail, /离线包/)

  const partial = await runProbe(healthy({ modelscope: '000' }), {})
  assert.equal(byId(partial, 'net').status, 'warn')
  assert.match(byId(partial, 'net').detail, /不可达：modelscope\.cn/)
})

test('单条命令抛错不影响其余检查', async () => {
  const executor = createFakeExecutor({
    handle: (command) => {
      if (command.includes('npu-smi')) throw new Error('命令超时（15000 毫秒）')
      if (command.includes('/etc/os-release')) return { stdout: 'PRETTY_NAME="openEuler 22.03"' }
      if (command.includes('davinci')) return { stdout: '8\n' }
      return { stdout: '' }
    },
  })
  const findings = await runProbe(executor, {})
  assert.equal(findings.length, 5)
  assert.equal(byId(findings, 'npu').status, 'warn')
  assert.match(byId(findings, 'npu').detail, /命令超时/)
})

test('渲染出带图标的 Markdown 表与结论', async () => {
  const findings = await runProbe(healthy({ devices: '0\n' }), {})
  const text = renderFindings('root@10.0.0.5:22', findings)
  assert.match(text, /体检：root@10\.0\.0\.5:22/)
  assert.match(text, /\| ❌ \| NPU \|/)
  assert.match(text, /\| ✅ \| 系统 \|/)
  assert.match(text, /不能继续部署/)
})

test('存储路径进命令前被转义', async () => {
  const executor = healthy()
  await runProbe(executor, { storagePath: "/data/models'; rm -rf /" })
  const command = executor.commands().find((item) => item.includes('test -w'))
  // 单引号被转成 '\''，整段仍然只是一个参数，分号不会变成命令分隔符。
  assert.equal(command, `test -w '/data/models'\\''; rm -rf /' && echo yes || echo no`)
})
