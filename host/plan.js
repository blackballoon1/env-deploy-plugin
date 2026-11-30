/**
 * 方案渲染：把文档里的代码块 + 用户/推导出的参数，渲染成可执行脚本。
 *
 * 三条纪律（对应用户旅程的体验红线）：
 *   1. **每一处偏离原文的改动都要能指出来**——渲染结果是原文 + 绑定，不是重新生成；
 *   2. **残留占位符就是失败**，不能带着 `<proxy_ip>` 进预检；
 *   3. 校验走 `bash -n`，不是"看起来对"。
 *
 * 这里全是纯函数（语法检查通过注入的 runner 执行），因此可以脱离 DSH 测。
 */

import { shellQuote } from './executor.js'

/** 认得出 `export NAME=value` 与 `NAME=value` 两种赋值形式。 */
const ASSIGN_RE = /^(\s*)(export\s+)?([A-Z][A-Z0-9_]*)=(.*)$/

/** 渲染后仍残留的占位符。 */
const LEFTOVER_PATTERNS = [
  { kind: 'angle', pattern: /<([A-Za-z_][A-Za-z0-9_-]*)>/g },
  { kind: 'mustache', pattern: /\{\{\s*([^}]+?)\s*\}\}/g },
]

/** 值里不允许出现的东西：换行会让"改一行"变成"改结构"。 */
function assertSafeValue(name, value) {
  if (typeof value !== 'string') throw new Error(`绑定 ${name} 的值必须是字符串`)
  if (value.includes('\n') || value.includes('\r')) throw new Error(`绑定 ${name} 的值不能包含换行`)
  if (value.includes('\u0000')) throw new Error(`绑定 ${name} 的值不能包含 NUL`)
}

/** 决定一个值放进 shell 时要不要加引号。 */
export function shellValue(value) {
  return /^[A-Za-z0-9_./:@%+=,-]+$/.test(value) ? value : shellQuote(value)
}

/**
 * 汇总一组块里出现的全部"可绑定项"。
 * @param {object[]} blocks 索引里的块。
 * @returns {{ exports: string[], angle: string[], includes: string[] }}
 */
export function collectBindings(blocks) {
  return {
    exports: [...new Set(blocks.flatMap((block) => block.exports))].sort(),
    angle: [...new Set(blocks.flatMap((block) => block.angle))].sort(),
    includes: [...new Set(blocks.flatMap((block) => block.includes))].sort(),
  }
}

/**
 * 渲染一个块。
 * @param {object} block 带 `code` 的块。
 * @param {Record<string, string>} bindings 绑定表。
 * @returns {{ code: string, changes: object[], missing: string[], applied: string[] }}
 */
export function renderBlock(block, bindings = {}) {
  for (const [name, value] of Object.entries(bindings)) assertSafeValue(name, value)

  const changes = []
  const missing = []
  const applied = new Set()

  const lines = block.code.split('\n').map((line, index) => {
    let next = line

    // 1) 赋值行：只在给了绑定时替换右值，没给就保持文档原样。
    const assign = next.match(ASSIGN_RE)
    if (assign !== null) {
      const [, indent, exported, name, rest] = assign
      if (Object.hasOwn(bindings, name)) {
        // 保留行尾注释，避免把说明吃掉。
        const comment = rest.match(/\s+#.*$/)?.[0] ?? ''
        next = `${indent}${exported ?? ''}${name}=${shellValue(bindings[name])}${comment}`
        applied.add(name)
      }
    }

    // 2) mustache 与尖括号占位符：必须在渲染时消掉。
    for (const [name, value] of Object.entries(bindings)) {
      const mustache = new RegExp(`\\{\\{\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\}\\}`, 'g')
      if (mustache.test(next)) {
        next = next.replace(mustache, value)
        applied.add(name)
      }
      const angle = new RegExp(`<${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}>`, 'g')
      if (angle.test(next)) {
        next = next.replace(angle, value)
        applied.add(name)
      }
    }

    if (next !== line) {
      changes.push({ line: index + 1, before: line, after: next })
    }
    return next
  })

  // 3) 残留占位符：算失败，不能进入下一步。
  const rendered = lines.join('\n')
  for (const { pattern } of LEFTOVER_PATTERNS) {
    for (const match of rendered.matchAll(pattern)) {
      const name = match[1].trim()
      if (!missing.includes(name)) missing.push(name)
    }
  }

  return { code: rendered, changes, missing, applied: [...applied].sort() }
}

/**
 * 渲染一组块，产出脚本清单与改动清单。
 * @param {object[]} blocks 带 `code` 的块。
 * @param {Record<string, string>} bindings 绑定表。
 * @returns {{ scripts: object[], changes: object[], missing: string[], usedBindings: string[], unusedBindings: string[] }}
 */
export function renderPlan(blocks, bindings = {}) {
  const scripts = []
  const changes = []
  const missing = []
  const usedBindings = new Set()

  for (const block of blocks) {
    const rendered = renderBlock(block, bindings)
    for (const change of rendered.changes) changes.push({ blockId: block.id, ...change })
    for (const name of rendered.missing) if (!missing.includes(name)) missing.push(name)
    // 只按"实际应用过"来算，不用子串匹配——短值会误命中。
    for (const name of rendered.applied) usedBindings.add(name)
    scripts.push({
      id: block.id,
      tab: block.tab ?? '',
      lang: block.lang ?? '',
      lines: block.lines,
      code: rendered.code,
      changed: rendered.changes.length,
      scripts: block.scripts ?? [],
      exports: block.exports ?? [],
    })
  }

  return {
    scripts,
    changes,
    missing,
    usedBindings: [...usedBindings].sort(),
    // 没用上的绑定通常是拼写错误，值得提示。
    unusedBindings: Object.keys(bindings).filter((name) => !usedBindings.has(name)).sort(),
  }
}

/**
 * 静态校验：不碰机器就能查的问题。
 * @param {{ scripts: object[], bindings: Record<string,string> }} plan 渲染结果与绑定。
 * @returns {{ errors: string[], warnings: string[] }}
 */
export function validatePlan(plan) {
  const errors = []
  const warnings = []

  if (plan.scripts.length === 0) errors.push('没有可渲染的代码块')

  for (const script of plan.scripts) {
    if (script.code.trim().length === 0) errors.push(`${script.id} 渲染后是空的`)
    // 只查模型权重路径。PATH / PYTHONPATH / LD_LIBRARY_PATH 天然含 `$PATH` 与冒号，
    // 拿"绝对路径"去要求它们只会产生噪音。
    for (const name of script.exports) {
      if (name !== 'MODEL' && !/MODEL_PATH$/.test(name)) continue
      const match = script.code.match(new RegExp(`(?:export\\s+)?${name}=("[^"]*"|'[^']*'|\\S+)`))
      if (match === null) continue
      const raw = match[1]
      const value = raw.replace(/^["']|["']$/g, '')
      if (value.startsWith('/') || value.startsWith('$')) continue
      if (value.includes('<') || value.includes('{{')) continue // 占位符未绑定已单独报错
      warnings.push(`${script.id}: ${name} 不是绝对路径（${value}）`)
    }
  }

  const missing = plan.missing ?? []
  if (missing.length > 0) {
    errors.push(`还有占位符没绑定：${missing.join('、')}`)
  }
  if ((plan.unusedBindings ?? []).length > 0) {
    warnings.push(`这些绑定没有用到：${plan.unusedBindings.join('、')}`)
  }
  return { errors, warnings }
}

/**
 * 默认的语法检查：调用本地 `bash -n`；没有 bash 就如实说"跳过"，而不是判成失败。
 *
 * 注意 `execFile` 遇到可执行文件不存在时把 ENOENT 交给 callback（不是 reject），
 * 所以必须显式看 `code`，否则"没有 bash"会被误判成"语法错误"。
 */
export function createBashSyntaxChecker(runner) {
  /** 判断这次失败是不是"根本没有 bash"。 */
  const looksMissing = (result) => {
    if (result?.code === 'ENOENT') return true
    const text = `${result?.stderr ?? ''} ${result?.message ?? ''}`
    return /ENOENT|no such file or directory|not recognized|不是内部或外部命令/i.test(text)
  }

  return async function check(code) {
    if (runner === undefined) return { status: 'skipped', detail: '当前环境没有提供 bash 检查器' }
    try {
      const result = await runner(code)
      if (result.ok) return { status: 'ok', detail: '' }
      if (looksMissing(result)) return { status: 'skipped', detail: '本机没有 bash，跳过语法检查' }
      const detail = String(result.stderr || result.message || '').trim().slice(0, 400)
      return { status: 'failed', detail: detail.length > 0 ? detail : 'bash 返回非零退出码，但没有输出错误信息' }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const code2 = error?.code
      if (code2 === 'ENOENT' || /ENOENT|not found/i.test(message)) {
        return { status: 'skipped', detail: '本机没有 bash，跳过语法检查' }
      }
      return { status: 'failed', detail: message.slice(0, 400) }
    }
  }
}
