/**
 * 资产准备：镜像与权重。
 *
 * 纯函数部分负责"该跑什么命令"和"输出说明了什么"，编排部分（连接、后台任务、
 * 进度）在工具层。这样绝大部分风险可以在本地测掉。
 *
 * 镜像 tag 的硬件后缀来自真实文档（见 docs/s0-spike.md）：
 *   A3 → `-a3`，950DT → `-a5`，**A2 无后缀**——规则是三元的，不是二元。
 */

import { shellQuote } from './executor.js'

/** 默认镜像仓库。 */
export const DEFAULT_REGISTRY = 'quay.io'
/** 默认镜像仓库路径。 */
export const DEFAULT_REPOSITORY = 'ascend/vllm-ascend'

/** 硬件 → 镜像 tag 后缀。A2 是空串，这是文档实证的三元规则。 */
const HARDWARE_SUFFIX = [
  { pattern: /^(a3|a3\s*series|a3[-_ ]?series)$/i, suffix: 'a3' },
  { pattern: /^(950dt|950[-_ ]?dt|950dt\s*products)$/i, suffix: 'a5' },
  { pattern: /^(a2|a2\s*series)$/i, suffix: '' },
]

/**
 * 由硬件名推导镜像 tag 后缀。
 * @param {string} hardware 例如 `A3`、`950DT`、`A2`。
 * @returns {string | undefined} `a3` / `a5` / 空串；无法识别时 undefined。
 */
export function hardwareSuffix(hardware) {
  if (hardware === undefined) return undefined
  const value = String(hardware).trim()
  for (const entry of HARDWARE_SUFFIX) {
    if (entry.pattern.test(value)) return entry.suffix
  }
  return undefined
}

/**
 * 推导完整镜像名。
 * @param {{ version: string, hardware?: string, registry?: string, repository?: string }} options 参数。
 * @returns {string} 例如 `quay.io/ascend/vllm-ascend:0.30.0-a3`。
 */
export function deriveImage(options) {
  const version = String(options.version ?? '').trim()
  if (version.length === 0) throw new Error('需要版本号（例如 0.30.0）')
  if (!/^[A-Za-z0-9._-]+$/.test(version)) throw new Error(`版本号含非法字符：${version}`)
  const suffix = hardwareSuffix(options.hardware)
  if (options.hardware !== undefined && suffix === undefined) {
    throw new Error(`无法识别的硬件型号：${options.hardware}（支持 A3 / 950DT / A2）`)
  }
  const registry = options.registry ?? DEFAULT_REGISTRY
  const repository = options.repository ?? DEFAULT_REPOSITORY
  if (!/^[A-Za-z0-9._-]+$/.test(registry) || !/^[A-Za-z0-9._/-]+$/.test(repository)) {
    throw new Error('registry 或 repository 含非法字符')
  }
  return `${registry}/${repository}:${version}${suffix ? `-${suffix}` : ''}`
}

/**
 * 构造拉镜像命令。
 * @param {string} image 镜像名。
 * @returns {string} shell 命令。
 */
export function buildPullCommand(image) {
  return `docker pull ${shellQuote(image)}`
}

/**
 * 判断镜像是否已在本地。
 * @param {string} image 镜像名。
 * @returns {string} shell 命令；输出 `yes` / `no`。
 */
export function buildImagePresenceCommand(image) {
  return `docker image inspect ${shellQuote(image)} >/dev/null 2>&1 && echo yes || echo no`
}

/**
 * 解析 `docker images --format '{{.Size}}' <image>` 的大小文本。
 * @param {string} text 例如 `12.4GB`。
 * @returns {number} 字节数；无法解析时为 0。
 */
export function parseImageSize(text) {
  const match = String(text).trim().match(/^([\d.]+)\s*([KMGT]?B)$/i)
  if (match === null) return 0
  const value = Number(match[1])
  if (!Number.isFinite(value)) return 0
  const unit = match[2].toUpperCase()
  const factor = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 }[unit] ?? 1
  return Math.round(value * factor)
}

/**
 * 从 `docker pull` 的输出行里提取可展示的进度。
 * @param {string} line 一行输出。
 * @returns {string | undefined} 形如 `Pulling fs layer 3/8 (45%)`；无法识别时 undefined。
 */
export function parsePullProgress(line) {
  const text = String(line).trim()
  if (text.length === 0) return undefined
  const layer = text.match(/^([0-9a-f]{12}):\s*(.+)$/)
  if (layer !== null) return `${layer[2].trim()} (${layer[1]})`
  const percent = text.match(/(\d+(?:\.\d+)?)\s*%/)
  const status = text.match(/^([A-Za-z][A-Za-z ]+?)(?::|$)/)
  if (percent !== null && status !== null) return `${status[1].trim()} ${percent[1]}%`
  if (/^Status: /i.test(text)) return text.slice(8)
  return text.length <= 120 ? text : `${text.slice(0, 117)}…`
}

/**
 * 磁盘余量判断。
 * @param {{ availBytes: number, requiredBytes: number, marginRatio?: number }} input 参数。
 * @returns {{ enough: boolean, reason: string }} 结论与理由。
 */
export function assessDisk(input) {
  const margin = input.marginRatio ?? 0.2
  const required = Math.ceil(input.requiredBytes * (1 + margin))
  if (input.availBytes <= 0) return { enough: false, reason: '读不到剩余空间' }
  if (input.availBytes >= required) {
    return { enough: true, reason: `需要 ${(required / 1024 ** 3).toFixed(1)} GB，剩余 ${(input.availBytes / 1024 ** 3).toFixed(1)} GB` }
  }
  return {
    enough: false,
    reason: `空间不足：需要 ${(required / 1024 ** 3).toFixed(1)} GB（含 ${Math.round(margin * 100)}% 余量），剩余 ${(input.availBytes / 1024 ** 3).toFixed(1)} GB`,
  }
}

/**
 * 构造权重下载命令。
 *
 * 默认用 modelscope；也接受调用方给出完整命令模板（含 `{path}` 占位），
 * 因为不同环境的下载器不统一，硬编码一种容易在真机上翻车。
 * @param {{ tool?: string, repo: string, path: string, template?: string }} options 参数。
 * @returns {string} shell 命令。
 */
export function buildWeightCommand(options) {
  const path = shellQuote(options.path)
  if (typeof options.template === 'string' && options.template.length > 0) {
    if (!options.template.includes('{path}')) throw new Error('自定义模板必须包含 {path} 占位符')
    return options.template.replaceAll('{path}', path)
  }
  const repo = String(options.repo ?? '').trim()
  if (!/^[A-Za-z0-9._/-]+$/.test(repo)) throw new Error(`仓库名含非法字符：${repo}`)
  const tool = options.tool ?? 'modelscope'
  if (tool === 'modelscope') return `modelscope download --model ${shellQuote(repo)} --local_dir ${path}`
  if (tool === 'hf') return `hf download ${shellQuote(repo)} --local-dir ${path}`
  throw new Error(`不支持的下载工具：${tool}（可用 modelscope / hf，或用 template 指定完整命令）`)
}

/**
 * 判断权重目录里是否已经有内容。
 * @param {string} path 远端目录。
 * @returns {string} shell 命令；输出字节数。
 */
export function buildWeightSizeCommand(path) {
  return `du -sb ${shellQuote(path)} 2>/dev/null | cut -f1 || echo 0`
}

/**
 * 解析 `du -sb` 的输出。
 * @param {string} text 命令输出。
 * @returns {number} 字节数。
 */
export function parseBytes(text) {
  const value = Number.parseInt(String(text).trim().split(/\s+/)[0] ?? '0', 10)
  return Number.isFinite(value) && value > 0 ? value : 0
}
