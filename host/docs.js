/**
 * 文档解析：把 vLLM-Ascend 的部署文档切成"节 + 硬件 tab + 代码块"。
 *
 * 为什么需要它：设计文档假设"文档里有可检索的章节与脚本"。真实文档的形态是
 * mkdocs 风格的 **content tabs**（`=== "950DT products"`），代码块与子标题
 * 都**缩进在 tab 里**，所以朴素的 `^```/"^#"` 匹配几乎抓不到东西。
 *
 * 这里的输出是**索引**，不是原文：模型拿它做选择（"哪一节、哪个 tab、几个块"），
 * 真要内容时再按 block id 取。索引必须小、稳定、可复现。
 */

/** 节标题，允许缩进（tab 内的标题是缩进的）。 */
const HEADING_RE = /^(\s*)(#{1,6})\s+(.+?)\s*$/

/** mkdocs content tab：`=== "950DT products"`，可能缩进。 */
const TAB_RE = /^(\s*)===\s+"(.+)"\s*$/

/** 代码围栏，允许缩进；`~~~` 与 ``` 都认。 */
const FENCE_RE = /^(\s*)(`{3,}|~{3,})(.*)$/

/** 标题尾部可能的锚点声明：`{: #511-single-node-deployment }`。 */
const ANCHOR_SUFFIX_RE = /\s*\{:[^}]*\}\s*$/

/** 代码里需要人改的占位符。 */
const ANGLE_RE = /<([A-Za-z_][A-Za-z0-9_-]*)>/g
const DOLLAR_RE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g
const INCLUDE_RE = /\{\{\s*([^}]+?)\s*\}\}/g

/** 代码里出现的脚本文件名。 */
const SCRIPT_RE = /[\w./-]+\.(?:sh|py)\b/g

/** 从标题里取出编号（"5.1.1 Single-Node" → "5.1.1"）。 */
function numberOf(title) {
  const match = title.match(/^(\d+(?:\.\d+)*)\s/)
  return match === null ? '' : match[1]
}

/** 生成稳定的 slug，用于不过度依赖标题文本。 */
function slugify(title) {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
}

/**
 * 收集一段代码里的占位符与脚本名（去重、排序，保证可复现）。
 * @param {string} code 代码块内容。
 */
function inspectCode(code) {
  const angle = [...new Set([...code.matchAll(ANGLE_RE)].map((match) => match[1]))].sort()
  const env = [...new Set([...code.matchAll(DOLLAR_RE)].map((match) => match[1]))].sort()
  const includes = [...new Set([...code.matchAll(INCLUDE_RE)].map((match) => match[1]))].sort()
  const scripts = [...new Set([...code.matchAll(SCRIPT_RE)].map((match) => match[0]))].sort()
  // 大写环境变量名（export MODEL_PATH=...）是另一类"必须改的绑定"。
  const exports = [...new Set([...code.matchAll(/^\s*export\s+([A-Z][A-Z0-9_]+)=/gm)].map((match) => match[1]))].sort()
  return { angle, env, includes, scripts, exports }
}

/**
 * 解析一份文档。
 * @param {string} text Markdown 原文。
 * @param {{ file?: string, tag?: string }} [meta] 来源信息。
 * @returns {object} 索引：sections / tabs / blocks / stats。
 */
export function parseDocument(text, meta = {}) {
  const lines = text.split(/\r?\n/)
  /** @type {object[]} */
  const sections = []
  /** @type {object[]} */
  const tabs = []
  /** @type {object[]} */
  const blocks = []

  /** 当前标题栈：{ level, id }。 */
  let headingStack = []
  /** 已经用过的节 id，用来给重复的 slug 加后缀（tab 下同名的子标题很常见）。 */
  const usedIds = new Set()
  /** 当前 tab（没有就是 undefined）。 */
  let activeTab
  /** 正在读取的围栏：{ marker, indent, lang, startLine, body }。 */
  let fence

  const currentSectionId = () => (headingStack.length === 0 ? 'root' : headingStack[headingStack.length - 1].id)

  const closeFence = (endLine) => {
    if (fence === undefined) return
    const code = fence.body.join('\n')
    const index = blocks.length
    blocks.push({
      id: `${currentSectionId()}#${index}`,
      section: currentSectionId(),
      sectionNumber: headingStack.length === 0 ? '' : headingStack[headingStack.length - 1].number,
      tab: activeTab?.label ?? '',
      lang: fence.lang,
      lines: [fence.startLine, endLine],
      lineCount: fence.body.length,
      indented: fence.indent > 0,
      ...inspectCode(code),
      preview: fence.body.find((line) => line.trim().length > 0)?.trim().slice(0, 120) ?? '',
    })
    fence = undefined
  }

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]

    // 围栏内部：只找闭合，其余原样收进 body。
    if (fence !== undefined) {
      const close = line.match(/^(\s*)(`{3,}|~{3,})\s*$/)
      if (close !== null && close[2][0] === fence.marker[0]) {
        closeFence(i + 1)
        continue
      }
      fence.body.push(line)
      continue
    }

    const openFence = line.match(FENCE_RE)
    if (openFence !== null) {
      fence = {
        marker: openFence[2],
        indent: openFence[1].length,
        lang: (openFence[3] ?? '').trim().split(/\s+/)[0] ?? '',
        startLine: i + 1,
        body: [],
      }
      continue
    }

    const tab = line.match(TAB_RE)
    if (tab !== null) {
      activeTab = { label: tab[2].trim(), section: currentSectionId(), line: i + 1, indent: tab[1].length }
      tabs.push(activeTab)
      continue
    }

    const heading = line.match(HEADING_RE)
    if (heading !== null) {
      const level = heading[2].length
      const title = heading[3].replace(ANCHOR_SUFFIX_RE, '').trim()
      // 标题里夹带 shell 注释的情况（例如 "# Replace with the API server URL"）不算标题。
      if (!title.startsWith('#') && title.length > 0) {
        const number = numberOf(title)
        let id = number.length > 0 ? number : `${level}-${slugify(title) || 'section'}`
        // 同一个 slug 会在不同硬件 tab 里重复出现（"Start the Engine" 在 A3 与 950DT 各有一次），
        // 必须去重，否则按 id 取内容会取错。
        if (usedIds.has(id)) {
          let attempt = 2
          while (usedIds.has(`${id}~${attempt}`)) attempt += 1
          id = `${id}~${attempt}`
        }
        usedIds.add(id)
        while (headingStack.length > 0 && headingStack[headingStack.length - 1].level >= level) {
          headingStack.pop()
        }
        const parent = headingStack.length === 0 ? undefined : headingStack[headingStack.length - 1].id
        const section = {
          id,
          level,
          number,
          title,
          line: i + 1,
          parent,
          tab: activeTab?.label ?? '',
          indented: heading[1].length > 0,
        }
        sections.push(section)
        headingStack.push(section)
        continue
      }
    }
  }
  // 文件末尾仍未闭合的围栏：按最后一行收尾，避免丢块。
  if (fence !== undefined) closeFence(lines.length)

  const stats = {
    lines: lines.length,
    sections: sections.length,
    tabs: tabs.length,
    blocks: blocks.length,
    languages: [...new Set(blocks.map((block) => block.lang).filter((lang) => lang.length > 0))].sort(),
    tabLabels: [...new Set(tabs.map((tab) => tab.label))].sort(),
  }

  return {
    source: {
      file: meta.file ?? '',
      tag: meta.tag ?? '',
      bytes: Buffer.byteLength(text, 'utf8'),
      lines: lines.length,
    },
    sections,
    tabs,
    blocks,
    stats,
  }
}

/**
 * 把索引压成给模型看的摘要（**不进原文**）。
 * @param {object} index `parseDocument` 的输出。
 * @returns {string} Markdown 摘要。
 */
export function renderIndexSummary(index) {
  const parentOf = new Map(index.sections.map((section) => [section.id, section.parent]))
  /** 该节自身或其后代里的代码块。 */
  const blocksUnder = (id) => index.blocks.filter((block) => {
    let cursor = block.section
    for (let depth = 0; depth < 32 && cursor !== undefined; depth += 1) {
      if (cursor === id) return true
      cursor = parentOf.get(cursor)
    }
    return false
  })

  const top = index.sections.filter((section) => section.level <= 3)
  const rows = top.map((section) => {
    const own = blocksUnder(section.id)
    const tabNames = [...new Set(own.map((block) => block.tab).filter((tab) => tab.length > 0))]
    return `| ${section.id} | ${section.title} | ${own.length} | ${tabNames.join(' / ') || '—'} |`
  })
  return [
    `文档：${index.source.file || '(未命名)'}${index.source.tag ? ` @ ${index.source.tag}` : ''}`,
    `${index.stats.lines} 行 / ${index.stats.sections} 节 / ${index.stats.blocks} 个代码块 / tab：${index.stats.tabLabels.join('、') || '无'}`,
    '',
    '| 节 | 标题 | 代码块（含子节） | 硬件 tab |',
    '|---|---|---|---|',
    ...rows,
  ].join('\n')
}
