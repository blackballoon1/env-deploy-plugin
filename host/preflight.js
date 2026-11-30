/**
 * 启动前预检：镜像、路径、端口、数据网、磁盘。
 *
 * 分工和体检一样：这里的纯函数负责"命令该问什么"与"答案说明什么"，
 * SSH 与并发由工具层承担。这样判定逻辑可以在本地测透。
 *
 * 一条纪律（用户旅程阶段 6）：**任何红项都停在这里，不进入启动。**
 */

import { shellQuote } from './executor.js'

/** 默认服务端口。 */
export const DEFAULT_PORT = 8000

/** 把端口校验成合法值，非法直接抛——别把坏端口拼进命令。 */
export function normalizePort(value) {
  const port = value === undefined ? DEFAULT_PORT : Number(value)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`端口非法：${String(value)}`)
  return port
}

/** 取镜像 ID 的命令。 */
export function buildImageIdCommand(image) {
  return `docker image inspect --format '{{.Id}}' ${shellQuote(image)} 2>/dev/null || echo missing`
}

/**
 * 解析镜像 ID 命令的输出。
 * @param {string} text 命令输出。
 * @returns {string | undefined} 镜像 ID；缺失时 undefined。
 */
export function parseImageId(text) {
  const value = String(text).trim().split('\n')[0] ?? ''
  if (value.length === 0 || value === 'missing' || !value.startsWith('sha256:')) return undefined
  return value
}

/** 路径是否可读可进（目录存在且可读）。 */
export function buildPathCommand(path) {
  return `test -d ${shellQuote(path)} && test -r ${shellQuote(path)} && echo yes || echo no`
}

/** 端口是否已被占用；输出 `free` / `busy` / `unknown`。 */
export function buildPortCommand(port) {
  const pattern = `:${port}$`
  // ss 与 netstat 都试一遍：不同发行版装的工具不一样。
  return [
    `if command -v ss >/dev/null 2>&1; then`,
    `  ss -ltn 2>/dev/null | awk 'NR>1 {print $4}' | grep -q '${pattern}' && echo busy || echo free;`,
    `elif command -v netstat >/dev/null 2>&1; then`,
    `  netstat -ltn 2>/dev/null | awk 'NR>2 {print $4}' | grep -q '${pattern}' && echo busy || echo free;`,
    `else echo unknown; fi`,
  ].join('\n')
}

/**
 * 解析端口检查结果。
 * @param {string} text 命令输出。
 * @returns {'free' | 'busy' | 'unknown'}
 */
export function parsePortState(text) {
  const value = String(text).trim().split('\n').pop() ?? ''
  if (value === 'busy') return 'busy'
  if (value === 'free') return 'free'
  return 'unknown'
}

/** 数据网卡互通：ping 一次即可，ICMP 被挡也说明不了什么，所以只做警告。 */
export function buildPeerCommand(peerIp) {
  return `ping -c 1 -W 2 ${shellQuote(peerIp)} >/dev/null 2>&1 && echo ok || echo fail`
}

/**
 * 把一台机器的检查结果变成结论。
 * @param {{ machineId: string, image?: string, imageId?: string, pathOk?: boolean, portState?: string, peers?: object[], storagePath?: string }} input 检查结果。
 * @returns {object[]} 结论列表。
 */
export function assessMachine(input) {
  const findings = []
  const label = input.machineId

  if (input.image === undefined) {
    findings.push({ id: 'image', label: `${label} 镜像`, status: 'fail', detail: '没有指定镜像' })
  } else if (input.imageId === undefined) {
    findings.push({ id: 'image', label: `${label} 镜像`, status: 'fail', detail: `镜像不存在：${input.image}（先用 assets_prepare 拉取）` })
  } else {
    findings.push({ id: 'image', label: `${label} 镜像`, status: 'ok', detail: `${input.image}（${input.imageId.slice(0, 19)}…）` })
  }

  if (input.pathOk === false) {
    findings.push({ id: 'path', label: `${label} 模型路径`, status: 'fail', detail: `${input.storagePath ?? '模型路径'} 不存在或不可读` })
  } else if (input.pathOk === true) {
    findings.push({ id: 'path', label: `${label} 模型路径`, status: 'ok', detail: `${input.storagePath ?? '模型路径'} 可读` })
  }

  if (input.portState === 'busy') {
    findings.push({ id: 'port', label: `${label} 端口`, status: 'fail', detail: `端口已被占用：换端口，或停掉占用进程` })
  } else if (input.portState === 'free') {
    findings.push({ id: 'port', label: `${label} 端口`, status: 'ok', detail: '端口空闲' })
  } else if (input.portState === 'unknown') {
    findings.push({ id: 'port', label: `${label} 端口`, status: 'warn', detail: '目标机上没有 ss / netstat，无法确认端口状态' })
  }

  for (const peer of input.peers ?? []) {
    findings.push({
      id: `peer:${peer.ip}`,
      label: `${label} → ${peer.ip}`,
      status: peer.ok ? 'ok' : 'warn',
      detail: peer.ok ? '数据网可达' : 'ICMP 不通（可能是被防火墙拦了，不一定是故障；启动后看 HCCL 日志）',
    })
  }

  return findings
}

/**
 * 跨机一致性：同组机器的镜像必须完全一致，否则起不来也查不出原因。
 * @param {object[]} machines 每台的结果，含 machineId 与 imageId。
 * @returns {object[]} 结论列表。
 */
export function assessConsistency(machines) {
  const findings = []
  const ids = machines.map((machine) => machine.imageId).filter((id) => id !== undefined)
  if (ids.length !== machines.length) return findings // 缺镜像已在各自条目里报过
  const unique = [...new Set(ids)]
  if (unique.length > 1) {
    findings.push({
      id: 'image-consistency',
      label: '镜像一致性',
      status: 'fail',
      detail: `同组机器镜像不一致：${machines.map((machine) => `${machine.machineId}=${machine.imageId?.slice(0, 19)}…`).join('，')}`,
    })
  } else if (unique.length === 1) {
    findings.push({ id: 'image-consistency', label: '镜像一致性', status: 'ok', detail: '同组机器镜像一致' })
  }
  return findings
}

/**
 * 启动前必须没有红项。
 * @param {object[]} findings 全部结论。
 * @returns {{ ready: boolean, blocking: object[], verdict: string }} 是否放行。
 */
export function gate(findings) {
  const blocking = findings.filter((finding) => finding.status === 'fail')
  if (blocking.length === 0) {
    const warnings = findings.filter((finding) => finding.status === 'warn').length
    return {
      ready: true,
      blocking,
      verdict: warnings === 0 ? '预检通过，可以启动' : `预检通过（${warnings} 项警告），可以启动`,
    }
  }
  return {
    ready: false,
    blocking,
    verdict: `有 ${blocking.length} 项红项，不进入启动：${blocking.map((finding) => finding.label).join('、')}`,
  }
}
