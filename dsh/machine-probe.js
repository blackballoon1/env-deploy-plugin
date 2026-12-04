import { parseNpuSmi } from './metrics-sampler.js'
import { detectAskpass, parseRouteDev, runOn, sshEffective, validateTarget } from './remote.js'

/**
 * 真机只读探测：一次 SSH 取回主机名、地址、NPU 型号与数量、Docker 版本。
 * 只执行 hostname / hostname -I / npu-smi info / docker version，不写任何远端状态。
 * 用户名缺省时由调用方给出；这里不猜测 root。
 */
export function sshTargetFor({ target, username }) {
  const raw = String(target ?? '').trim()
  if (raw.includes('@')) return validateTarget(raw)
  if (!username) throw new Error('请提供登录用户名（如 root），否则会退化成本机账号。')
  return validateTarget(`${username}@${raw}`)
}

export async function probeMachine({ target, username, role }, { run = runOn, askpass = detectAskpass(), timeout = 25000, effective = sshEffective } = {}) {
  const ssh = sshTargetFor({ target, username })
  const [host, addresses, npu, docker, route, config] = await Promise.allSettled([
    run(ssh, ['hostname'], { timeout, askpass }),
    run(ssh, ['hostname', '-I'], { timeout, askpass }),
    run(ssh, ['npu-smi', 'info'], { timeout, askpass }),
    run(ssh, ['docker', 'version', '--format', '{{.Server.Version}}'], { timeout, askpass }),
    // 出口网卡：业务 IP 所在的默认路由接口。
    run(ssh, ['ip', '-o', '-4', 'route', 'get', '1.1.1.1'], { timeout, askpass }),
    effective(ssh),
  ])

  if (host.status === 'rejected' && npu.status === 'rejected') {
    return { target, username, ssh, role, reachable: false, error: host.reason?.message ?? 'SSH 探测失败' }
  }

  const record = {
    target,
    username,
    role,
    ssh,
    reachable: host.status === 'fulfilled',
    hostname: host.status === 'fulfilled' ? host.value.trim().split('\n')[0].slice(0, 253) : undefined,
  }
  if (addresses.status === 'fulfilled') {
    const [first] = addresses.value.trim().split(/\s+/).filter((value) => /^\d+\.\d+\.\d+\.\d+$/.test(value))
    if (first) record.address = first
  }
  if (npu.status === 'fulfilled') {
    const { devices, npuCount, names } = parseNpuSmi(npu.value)
    record.npuCount = devices.length
    record.npuCards = npuCount
    if (names.length) record.npuModel = names[0].slice(0, 64)
  }
  if (docker.status === 'fulfilled') {
    record.docker = docker.value.trim().split('\n')[0].slice(0, 64) || 'unknown'
  } else {
    record.docker = 'unavailable'
  }
  if (route.status === 'fulfilled') {
    const device = parseRouteDev(route.value)
    if (device) record.networkInterface = device.slice(0, 64)
  }
  const sshConfig = config.status === 'fulfilled' ? config.value : { port: 22 }
  record.port = sshConfig.port
  return record
}

const field = { type: 'string', minLength: 1, maxLength: 253 }

export function registerMachineProbeTool(ctx) {
  return ctx.tools.register({
    name: 'probe_ascend_machines',
    description: '通过 SSH 只读探测目标机器：主机名、IP、NPU 型号与设备数、Docker 版本。用于把用户给出的地址变成可核对的机器清单；不写远端、不改配置。',
    parameters: {
      type: 'object', required: ['machines'], additionalProperties: false,
      properties: {
        machines: {
          type: 'array', minItems: 1, maxItems: 16, items: {
            type: 'object', required: ['target', 'username'], additionalProperties: false,
            properties: {
              target: { ...field, description: 'SSH 别名、主机名或 IP；也可直接给 user@host。' },
              username: { ...field, maxLength: 64, description: '登录账号，例如 root。' },
              role: { type: 'string', enum: ['prefill', 'decode', 'colocated', 'support'] },
            },
          },
        },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }],
    },
    async execute({ machines }) {
      const records = []
      for (const machine of machines) records.push(await probeMachine(machine))
      return {
        mode: 'probe',
        machines: records,
        failed: records.filter((record) => record.reachable === false).length,
      }
    },
  })
}
