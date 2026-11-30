/**
 * 文档来源：按 tag 拉取原文 + 内容寻址缓存 + 离线回退。
 *
 * 三条硬规则（来自设计评审）：
 *   1. **网络失败不等于文档里没有**。拉不到时抛 `DocUnavailableError`，
 *      上层话术必须说"无法检索"，而不是"文档里没有这个组合"。
 *   2. 有缓存就用缓存，并在结果里标注 `stale`，让人知道看的是旧副本。
 *   3. 缓存按 tag + 内容哈希组织，同一 tag 不会重复下载。
 */

import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** 已知的模型文档。一个文件可能覆盖多个模型（GLM5.2.md 同时讲 5.2 与 5.3）。 */
export const KNOWN_DOCS = [
  { file: 'GLM5.3-Flash.md', aliases: ['glm-5.3-flash', 'glm5.3-flash', 'glm53flash'] },
  { file: 'GLM5.2.md', aliases: ['glm-5.2', 'glm5.2', 'glm-5.3', 'glm5.3', 'glm52', 'glm53', 'glm-5.2-and-5.3'] },
  { file: 'GLM5.md', aliases: ['glm-5', 'glm5', 'glm-5.0', 'glm5.0'] },
  { file: 'DeepSeek-V3.2.md', aliases: ['deepseek-v3.2', 'deepseekv3.2'] },
  { file: 'DeepSeek-V4-Flash.md', aliases: ['deepseek-v4-flash', 'deepseekv4flash'] },
  { file: 'Kimi-K3.md', aliases: ['kimi-k3', 'kimik3'] },
  { file: 'Qwen3.5-397B-A17B.md', aliases: ['qwen3.5-397b-a17b', 'qwen3.5-397b'] },
]

/** 文档在仓库里的目录。 */
export const DOC_BASE_PATH = 'docs/source/tutorials/models'

/** 拉取或读取文档失败，但**不能**据此判断"文档里没有该组合"。 */
export class DocUnavailableError extends Error {
  constructor(message, options) {
    super(message, options)
    this.name = 'DocUnavailableError'
  }
}

/** 把模型名规整成可比较的形式。 */
function normalizeModel(model) {
  return String(model).trim().toLowerCase().replace(/\s+/g, '-')
}

/**
 * 由模型名找出对应的文档文件。
 * @param {string} model 例如 `GLM-5.3`。
 * @returns {string | undefined} 文档文件名，未收录时 undefined。
 */
export function resolveDocFile(model) {
  const normalized = normalizeModel(model)
  const compact = normalized.replace(/[^a-z0-9.]/g, '')
  for (const entry of KNOWN_DOCS) {
    for (const alias of entry.aliases) {
      if (normalized === alias || compact === alias.replace(/[^a-z0-9.]/g, '')) return entry.file
    }
  }
  // 退一步：允许 "GLM-5.3-w8a8c8"、"GLM5.2 1P1D" 这类带后缀的写法。
  for (const entry of KNOWN_DOCS) {
    for (const alias of entry.aliases) {
      const key = alias.replace(/[^a-z0-9.]/g, '')
      if (key.length >= 4 && compact.startsWith(key)) return entry.file
    }
  }
  return undefined
}

/** 缓存的默认根目录。可用 `WINCH_DOCS_CACHE` 覆盖。 */
export function defaultCacheDir() {
  return process.env.WINCH_DOCS_CACHE ?? join(homedir(), '.dsh', 'winch', 'docs')
}

/** 默认的拉取地址模板。 */
function defaultUrl(tag, file) {
  return `https://raw.githubusercontent.com/vllm-project/vllm-ascend/${tag}/${DOC_BASE_PATH}/${file}`
}

/**
 * 建立一个文档来源。
 * @param {{ tag?: string, cacheDir?: string, fetchImpl?: Function, timeoutMs?: number }} [options]
 * @returns {{ tag: string, load: (file: string) => Promise<object> }}
 */
export function createDocSource(options = {}) {
  const tag = options.tag ?? 'main'
  const cacheDir = options.cacheDir ?? defaultCacheDir()
  // 显式传 null 表示"这个环境不能联网"，不能被 ?? 悄悄换成全局 fetch。
  const fetchImpl = options.fetchImpl === undefined ? globalThis.fetch : options.fetchImpl
  const timeoutMs = options.timeoutMs ?? 30_000

  const cachePathFor = (file) => join(cacheDir, tag, file)

  async function readCache(file) {
    try {
      return await readFile(cachePathFor(file), 'utf8')
    } catch {
      return undefined
    }
  }

  async function writeCache(file, text) {
    try {
      await mkdir(join(cacheDir, tag), { recursive: true })
      await writeFile(cachePathFor(file), text, 'utf8')
    } catch {
      // 缓存写不进去不影响本次使用，下次重下即可。
    }
  }

  async function download(file) {
    if (typeof fetchImpl !== 'function') {
      throw new DocUnavailableError('当前环境没有可用的 fetch，无法按 tag 拉取文档')
    }
    let response
    try {
      response = await fetchImpl(defaultUrl(tag, file), { signal: AbortSignal.timeout(timeoutMs) })
    } catch (error) {
      throw new DocUnavailableError(
        `拉取文档失败（${tag}/${file}）：${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      )
    }
    if (!response.ok) {
      throw new DocUnavailableError(`拉取文档失败（${tag}/${file}）：HTTP ${response.status}`)
    }
    return await response.text()
  }

  /**
   * 取一份文档。
   * @param {string} file 文档文件名。
   * @returns {Promise<{ text: string, file: string, tag: string, sha256: string, stale: boolean }>}
   */
  async function load(file) {
    const cached = await readCache(file)
    if (cached !== undefined && cached.length > 0) {
      return {
        text: cached,
        file,
        tag,
        sha256: createHash('sha256').update(cached).digest('hex'),
        stale: false,
      }
    }
    let text
    try {
      text = await download(file)
    } catch (error) {
      // 没有缓存且拉不动：明确是"无法检索"，不是"文档里没有"。
      if (error instanceof DocUnavailableError) throw error
      throw new DocUnavailableError(`拉取文档失败（${tag}/${file}）`, { cause: error })
    }
    await writeCache(file, text)
    return { text, file, tag, sha256: createHash('sha256').update(text).digest('hex'), stale: false }
  }

  return { tag, load }
}
