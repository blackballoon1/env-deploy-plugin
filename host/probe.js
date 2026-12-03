/**
 * 环境体检：一组只读命令 + 纯函数解析。
 *
 * 设计原则（对应用户旅程阶段 2）：**这一阶段最重要的不是通过，而是拦住**。
 * 所以每条检查都产出明确的三态结论（ok / warn / fail），红项即停，
 * 并且失败要能说清"是驱动缺失、NPU 不可见、磁盘不够，还是出不了网"。
 *
 * 所有解析都是纯函数，命令通过 `Executor` 抽象注入，因此可以用假执行器测。
 */

import { shellQuote } from './executor.js'

/** 磁盘剩余空间的默认下限（GB）。低于它判失败，低于两倍判警告。 */
export const DEFAULT_MIN_AVAIL_GB = 100

const GB = 1024 ** 3

/** 单条检查的结论。 */
export const STATUS = {
  ok: { icon: '✅', label: '通过' },
  warn: { icon: '⚠️', label: '警告' },
  fail: { icon: '❌', label: '不通过' },
  skip: { icon: '⏭️', label: '跳过' },
}

/**
 * 解析 `/etc/os-release`。
 * @param {string} text 文件内容。
 * @returns {{ name: string, version: string } | undefined}
 */
export function parseOsRelease(text) {
  const read = (key) => {
    const match = text.match(new RegExp(`^${key}=(.*)$`, 'm'))
    if (match === null) return undefined
    return match[1].trim().replace(/^"(.*)"$/, '$1')
  }
  const name = read('PRETTY_NAME') ?? [read('NAME'), read('VERSION')].filter(Boolean).join(' ')
  if (name === undefined || name.length === 0) return undefined
  return { name, version: read('VERSION_ID') ?? '' }
}

/**
 * 解析 `uname -r`。
 * @param {string} text 命令输出。
 * @returns {string} 内核版本，去空白。
 */
export function parseKernel(text) {
  return text.trim()
}

/**
 * 解析 `ls -1 /dev/davinci* | wc -l` 的设备数量。
 * @param {string} text 命令输出。
 * @returns {number} 设备数量；无法解析时为 0。
 */
export function countDevices(text) {
  const value = Number.parseInt(text.trim(), 10)
  return Number.isFinite(value) && value > 0 ? value : 0
}

/**
 * 解析 `docker --version`。
 * @param {string} text 命令输出。
 * @returns {string | undefined} 版本号，例如 `24.0.7`。
 */
export function parseDockerVersion(text) {
  const match = text.match(/Docker version ([0-9][^\s,]*)/i)
  return match === null ? undefined : match[1]
}

/**
 * 判断 Docker 运行时里是否有 Ascend 运行时。
 * @param {string} text `docker info --format '{{json .Runtimes}}'` 的输出。
 * @returns {boolean} 是否包含 ascend。
 */
export function hasAscendRuntime(text) {
  return /"ascend"/i.test(text) || /\bascend\b/i.test(text)
}

/**
 * 解析 `df -P <path> | tail -1`。
 * @param {string} text 命令输出。
 * @returns {{ size: number, used: number, avail: number, mount: string } | undefined} 字节数。
 */
export function parseDf(text) {
  const line = text.trim().split('\n').filter((row) => row.trim().length > 0).pop()
  if (line === undefined) return undefined
  // 格式：Filesystem 1024-blocks Used Available Capacity Mounted-on
  const parts = line.split(/\s+/)
  if (parts.length < 6) return undefined
  const [, blocks, used, avail] = parts
  if (!/^\d+$/.test(blocks ?? '')) return undefined
  return {
    size: Number(blocks) * 1024,
    used: Number(used) * 1024,
    avail: Number(avail) * 1024,
    mount: parts.slice(5).join(' '),
  }
}

/**
 * 解析 `curl -w '%{http_code}'` 的输出。
 * @param {string} text 命令输出。
 * @returns {number} HTTP 状态码；拿不到时为 0。
 */
export function parseHttpCode(text) {
  const match = text.match(/\b(\d{3})\b/)
  return match === null ? 0 : Number(match[1])
}

/**
 * 从体检结论里抽一行给面板看的摘要（系统 · NPU 数 · 剩余空间）。
 * detail 文本由本文件产出，所以在这里做反解是可控的。
 * @param {object[]} findings 结论列表。
 * @returns {{ status: string, summary: string }}
 */
export function panelHealth(findings) {
  const byId = Object.fromEntries(findings.map((finding) => [finding.id, finding]))
  const parts = []

  const os = byId.os?.detail?.split(' · ')[0]
  if (os !== undefined && os.length > 0) parts.push(os)

  const npu = byId.npu?.detail?.match(/(\d+)\s*个设备/)
  if (npu !== null && npu !== undefined) parts.push(`${npu[1]} NPU`)

  const disk = byId.disk?.detail?.match(/剩余\s+([0-9.]+\s*[KMGT]?B)/)
  if (disk !== null && disk !== undefined) parts.push(`剩 ${disk[1]}`)

  const { fail, warn } = summarize(findings)
  return {
    status: fail > 0 ? 'fail' : warn > 0 ? 'warn' : 'ok',
    summary: parts.join(' · '),
  }
}
/** 把字节数说成人话。 */
export function humanBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
}

/**
 * 跑一遍体检。
 *
 * 单条命令失败不会中断整体：诊断工具必须**尽量多给出信息**，
 * 一条超时不应该让其余结论一起丢失。
 * @param {object} executor `host/executor.js` 的执行器。
 * @param {{ storagePath?: string, minAvailGb?: number }} [options] 体检参数。
 * @returns {Promise<object[]>} 结论列表。
 */
export async function runProbe(executor, options = {}) {
  const storagePath = options.storagePath ?? '/'
  const minAvailGb = options.minAvailGb ?? DEFAULT_MIN_AVAIL_GB
  const findings = []

  /** 跑一条命令，吞掉异常并记下原因。 */
  const run = async (command, timeoutMs = 15_000) => {
    try {
      return await executor.exec(command, { timeoutMs })
    } catch (error) {
      return { ok: false, exitCode: -1, stdout: '', stderr: error instanceof Error ? error.message : String(error) }
    }
  }

  // 1) 系统与内核
  const osText = (await run('cat /etc/os-release 2>/dev/null || true')).stdout
  const kernel = parseKernel((await run('uname -r 2>/dev/null || true')).stdout)
  const os = parseOsRelease(osText)
  findings.push(os === undefined
    ? { id: 'os', label: '系统', status: 'fail', detail: '读不到 /etc/os-release，无法确认发行版' }
    : {
        id: 'os',
        label: '系统',
        status: kernel.length > 0 ? 'ok' : 'warn',
        detail: `${os.name}${kernel.length > 0 ? ` · 内核 ${kernel}` : ' · 读不到内核版本'}`,
      })

  // 2) NPU 设备可见性
  const deviceCount = countDevices((await run('ls -1 /dev/davinci* 2>/dev/null | wc -l')).stdout)
  const npuSmi = await run('npu-smi info 2>&1 | head -20')
  if (deviceCount === 0) {
    findings.push({
      id: 'npu',
      label: 'NPU',
      status: 'fail',
      detail: '主机上看不到 /dev/davinci* 设备：驱动未装或未加载。插件不做系统级安装，请按厂商文档装驱动后重试',
    })
  } else if (!npuSmi.ok) {
    findings.push({
      id: 'npu',
      label: 'NPU',
      status: 'warn',
      detail: `可见 ${deviceCount} 个设备，但 npu-smi 不可用（${npuSmi.stderr.trim().split('\n')[0] || '无输出'}）`,
    })
  } else {
    const driver = npuSmi.stdout.match(/Driver\s*Version\s*[:：]?\s*([0-9][^\s,]*)/i)
    findings.push({
      id: 'npu',
      label: 'NPU',
      status: 'ok',
      detail: `可见 ${deviceCount} 个设备${driver === null ? '' : `，驱动 ${driver[1]}`}`,
    })
  }

  // 3) Docker
  const dockerVersionOut = await run('docker --version 2>&1')
  const dockerVersion = parseDockerVersion(dockerVersionOut.stdout)
  if (dockerVersion === undefined) {
    const raw = (dockerVersionOut.stdout + dockerVersionOut.stderr).trim()
    const denied = /permission denied/i.test(raw)
    findings.push({
      id: 'docker',
      label: 'Docker',
      status: 'fail',
      detail: denied
        ? '当前用户不在 docker 组，无法访问 docker daemon：加组或换 root'
        : `docker 不可用：${raw.split('\n')[0] || '命令不存在'}`,
    })
  } else {
    const runtimes = await run(`docker info --format '{{json .Runtimes}}' 2>&1 | head -3`)
    const ascend = hasAscendRuntime(runtimes.stdout)
    findings.push({
      id: 'docker',
      label: 'Docker',
      status: ascend ? 'ok' : 'warn',
      detail: `Docker ${dockerVersion}${ascend ? ' · 有 Ascend 运行时' : ' · 未发现 Ascend 运行时，容器里可能看不到 NPU'}`,
    })
  }

  // 4) 存储路径
  const writable = (await run(`test -w ${shellQuote(storagePath)} && echo yes || echo no`)).stdout.trim() === 'yes'
  const df = parseDf((await run(`df -P ${storagePath} 2>/dev/null | tail -1`)).stdout)
  if (!writable) {
    findings.push({
      id: 'disk',
      label: '存储',
      status: 'fail',
      detail: `${storagePath} 不可写：路径不存在、权限不足，或共享盘没挂上`,
    })
  } else if (df === undefined) {
    findings.push({ id: 'disk', label: '存储', status: 'warn', detail: `${storagePath} 可写，但读不到剩余空间` })
  } else {
    const availGb = df.avail / GB
    const enough = availGb >= minAvailGb
    findings.push({
      id: 'disk',
      label: '存储',
      status: enough ? 'ok' : availGb >= minAvailGb / 2 ? 'warn' : 'fail',
      detail: `${storagePath} 可写，剩余 ${humanBytes(df.avail)}${enough ? '' : `（低于建议的 ${minAvailGb} GB）`}`,
    })
  }

  // 5) 出网（镜像源与权重源）
  const probes = [
    { id: 'quay', label: 'quay.io', url: 'https://quay.io/v2/' },
    { id: 'modelscope', label: 'modelscope.cn', url: 'https://www.modelscope.cn/' },
  ]
  const results = []
  for (const probe of probes) {
    const out = await run(`curl -sS -m 8 -o /dev/null -w '%{http_code}' ${probe.url} 2>/dev/null || echo 000`, 12_000)
    results.push({ ...probe, code: parseHttpCode(out.stdout) })
  }
  const reachable = results.filter((item) => item.code >= 200 && item.code < 500)
  if (reachable.length === probes.length) {
    findings.push({ id: 'net', label: '出网', status: 'ok', detail: probes.map((p) => p.label).join(' / ') + ' 可达' })
  } else if (reachable.length === 0) {
    findings.push({
      id: 'net',
      label: '出网',
      status: 'warn',
      detail: '镜像源与权重源都不可达：需要离线包流程，或先配好代理',
    })
  } else {
    const missing = results.filter((item) => !reachable.includes(item)).map((item) => item.label)
    findings.push({ id: 'net', label: '出网', status: 'warn', detail: `不可达：${missing.join('、')}` })
  }

  return findings
}

/**
 * 汇总结论。
 * @param {object[]} findings 结论列表。
 * @returns {{ fail: number, warn: number, ok: number, verdict: string }}
 */
export function summarize(findings) {
  const fail = findings.filter((item) => item.status === 'fail').length
  const warn = findings.filter((item) => item.status === 'warn').length
  const ok = findings.filter((item) => item.status === 'ok').length
  const verdict = fail > 0
    ? `有 ${fail} 项红项，不能继续部署，先处理上面的问题`
    : warn > 0
      ? `${warn} 项警告，可以继续，但建议先看清警告内容`
      : '全部通过，可以继续'
  return { fail, warn, ok, verdict }
}

/**
 * 把结论渲染成模型可见的 Markdown 表。
 * @param {string} target 机器标识，例如 `root@10.0.0.5:22`。
 * @param {object[]} findings 结论列表。
 * @returns {string} Markdown 文本。
 */
export function renderFindings(target, findings) {
  const rows = findings
    .map((item) => `| ${STATUS[item.status].icon} | ${item.label} | ${item.detail} |`)
    .join('\n')
  const { verdict } = summarize(findings)
  return [`体检：${target}`, '', '| 结果 | 检查项 | 说明 |', '|---|---|---|', rows, '', verdict].join('\n')
}
