/**
 * 检索：在解析出的索引上按 (模型, 拓扑, 台数, 硬件) 找候选节，并按 block id 取原文。
 *
 * 全部是纯函数，不碰网络、不碰磁盘——网络与缓存属于 `host/docs-source.js`。
 *
 * 一条纪律（用户旅程的信任支点）：**找不到就说找不到**，并给出最接近的两个选项。
 * 拼一份"看起来像"的脚本，比直接说"没有"糟糕一百倍。
 */

/** 拓扑关键词。命中标题即认为是这类部署方式。 */
const TOPOLOGY_PATTERNS = {
  single: [/single[- ]?node/i, /单机/i],
  multi: [/multi[- ]?node/i, /\bPP\b/, /多机/i],
  pd: [/prefill[-\s]?decode/i, /disaggregat/i, /\bPD\b/],
  memcache: [/memcache/i, /kv[-\s]?cache[-\s]?pool/i, /缓存池/i],
}

/** 硬件名的常见写法 → 文档里的 tab 标签。 */
const HARDWARE_ALIASES = [
  { pattern: /^(a3|a3\s*series|a3[-_ ]?series)$/i, label: 'A3 series' },
  { pattern: /^(a2|a2\s*series)$/i, label: 'A2 series' },
  { pattern: /^(950dt|950[-_ ]?dt|950dt\s*products)$/i, label: '950DT products' },
]

/**
 * 把用户/模型给的硬件名映射到文档里的 tab 标签。
 * @param {string | undefined} hardware 例如 `A3`、`950DT products`。
 * @param {string[]} knownLabels 索引里实际出现的 tab。
 * @returns {string | undefined} 匹配到的标签；未匹配时 undefined。
 */
export function normalizeHardware(hardware, knownLabels) {
  if (hardware === undefined || String(hardware).trim().length === 0) return undefined
  const value = String(hardware).trim()
  for (const alias of HARDWARE_ALIASES) {
    if (alias.pattern.test(value)) {
      return knownLabels.includes(alias.label) ? alias.label : alias.label
    }
  }
  const exact = knownLabels.find((label) => label.toLowerCase() === value.toLowerCase())
  if (exact !== undefined) return exact
  const partial = knownLabels.find((label) => label.toLowerCase().includes(value.toLowerCase()))
  return partial
}

/** 该节（含祖先）是否命中某种拓扑。 */
function topologyHit(section, parentOf, topology) {
  if (topology === undefined) return false
  const patterns = TOPOLOGY_PATTERNS[topology]
  if (patterns === undefined) return false
  let cursor = section
  const titles = []
  for (let depth = 0; depth < 8 && cursor !== undefined; depth += 1) {
    titles.push(cursor.title)
    cursor = parentOf.get(cursor.id)
  }
  const haystack = titles.join(' ')
  return patterns.some((pattern) => pattern.test(haystack))
}

/** 一组块的形态：脚本驱动、命令驱动，还是混合。 */
export function blockKinds(blocks) {
  const withScript = blocks.filter((block) => block.scripts.length > 0).length
  if (withScript === 0) return 'command'
  if (withScript === blocks.length) return 'script'
  return 'mixed'
}

/**
 * 检索候选节。
 * @param {object} index `parseDocument` 的输出。
 * @param {{ topology?: string, nodes?: number, hardware?: string, limit?: number }} query 检索条件。
 * @returns {{ matched: boolean, candidates: object[], note: string, hardware?: string }}
 */
export function searchSections(index, query = {}) {
  const limit = query.limit ?? 5
  let hardware = normalizeHardware(query.hardware, index.stats.tabLabels)
  let hardwareNote = ''
  // 请求了文档里不存在的硬件 tab：忽略该条件并说清楚，而不是让所有候选消失。
  if (hardware !== undefined && !index.stats.tabLabels.includes(hardware)) {
    hardwareNote = `文档里没有「${hardware}」这个硬件 tab（可用：${index.stats.tabLabels.join('、') || '无'}），已忽略硬件条件。`
    hardware = undefined
  }
  const parentOf = new Map(index.sections.map((section) => [section.id, section.parent]))
  const byId = new Map(index.sections.map((section) => [section.id, section]))

  /** 块是否落在该节或其任一后代里。 */
  const inSection = (block, sectionId) => {
    let cursor = block.section
    for (let depth = 0; depth < 32 && cursor !== undefined; depth += 1) {
      if (cursor === sectionId) return true
      cursor = parentOf.get(cursor)
    }
    return false
  }

  /** 该节及其后代里、属于所请求硬件的块。 */
  const blocksUnder = (sectionId) => index.blocks.filter((block) => inSection(block, sectionId)
    && (hardware === undefined || block.tab === hardware))

  const depthOf = (id) => {
    let depth = 0
    let cursor = parentOf.get(id)
    while (cursor !== undefined && depth < 32) {
      depth += 1
      cursor = parentOf.get(cursor)
    }
    return depth
  }

  const scored = []
  for (const section of index.sections) {
    // 关键：候选按「子树里的块」算，而不是「自己直接挂的块」。
    // 真实文档里 Single-Node Deployment 这类节的块，全在它下面的硬件子节里。
    const blocks = blocksUnder(section.id)
    if (blocks.length === 0) continue
    const topo = topologyHit(section, parentOf, query.topology)

    let score = 0
    if (topo) score += 10
    if (hardware !== undefined) score += 5
    score += Math.min(blocks.length, 4)
    if (query.nodes === 1 && /single/i.test(section.title)) score += 3
    if ((query.nodes ?? 0) > 1 && /(multi|prefill|disaggregat)/i.test(section.title)) score += 3

    scored.push({
      sectionId: section.id,
      title: section.title,
      subtitle: byId.get(parentOf.get(section.id) ?? '')?.title ?? '',
      line: section.line,
      depth: depthOf(section.id),
      tab: hardware ?? (blocks[0]?.tab ?? ''),
      tabsAvailable: [...new Set(blocks.map((block) => block.tab).filter((tab) => tab.length > 0))],
      blockIds: blocks.map((block) => block.id),
      blockCount: blocks.length,
      kind: blockKinds(blocks),
      scripts: [...new Set(blocks.flatMap((block) => block.scripts))].sort(),
      score,
      topologyMatched: topo,
    })
  }

  const matchedCandidates = query.topology === undefined
    ? scored.slice()
    : scored.filter((candidate) => candidate.topologyMatched)

  if (matchedCandidates.length === 0) {
    scored.sort((left, right) => right.score - left.score || left.line - right.line)
    const closest = scored.slice(0, 2)
    const wanted = [query.topology ?? '（未给拓扑）', query.hardware ?? '（未给硬件）'].join(' / ')
    return {
      matched: false,
      hardware,
      candidates: closest,
      note: [hardwareNote, closest.length === 0
        ? '文档里没有任何可执行的代码块，无法给出方案。'
        : `文档里没有匹配 ${wanted} 的精确章节。下面是最近的 ${closest.length} 个选项，最接近的是「${closest[0].title}」——**不要拼一份看起来像的方案**，请把这两个选项交给用户选。`].filter((part) => part.length > 0).join('\n'),
    }
  }

  // 给了拓扑：先给**最上层的那个命中节**（"MemCache 部署"胜过它的"准备脚本"子节），
  // 子节继续排在后面，方便模型自己往下挖。没给拓扑：先给最具体的。
  matchedCandidates.sort((left, right) => (query.topology === undefined
    ? right.depth - left.depth || right.score - left.score || left.line - right.line
    : right.score - left.score || left.depth - right.depth || left.line - right.line))

  return {
    matched: true,
    hardware,
    candidates: matchedCandidates.slice(0, limit),
    note: hardwareNote,
  }
}

/** 去掉代码块共同缩进，让渲染出来的脚本可以直接读。 */
function dedent(lines) {
  const indents = lines
    .filter((line) => line.trim().length > 0)
    .map((line) => line.length - line.trimStart().length)
  const common = indents.length === 0 ? 0 : Math.min(...indents)
  return lines.map((line) => line.slice(common))
}

/**
 * 按 block id 取出代码原文。
 * @param {string} text 文档原文。
 * @param {object[]} blocks 索引里的块。
 * @returns {object[]} 带 code 的块。
 */
export function extractBlockText(text, blocks) {
  const lines = text.split(/\r?\n/)
  return blocks.map((block) => {
    const body = lines.slice(block.lines[0], block.lines[1] - 1)
    return { ...block, code: dedent(body).join('\n') }
  })
}

/**
 * 按块 id 或节 id 选块。
 *
 * 两种 id 都接受：模型经常把候选表里的**节 id** 当成块 id 传回来，
 * 与其报错，不如把节 id 展开成本节及其子节的块——这条路径本来也是需要的。
 * @param {object} index `parseDocument` 的输出。
 * @param {{ blockIds?: string[], sectionId?: string, hardware?: string }} request 选择条件。
 * @returns {{ blocks: object[], missing: string[] }}
 */
export function selectBlocks(index, request) {
  const parentOf = new Map(index.sections.map((section) => [section.id, section.parent]))
  const hardware = normalizeHardware(request.hardware, index.stats.tabLabels)
  const tabOk = (block) => hardware === undefined || block.tab === hardware

  /** 块是否落在该节或其任一后代里。 */
  const inSection = (block, sectionId) => {
    let cursor = block.section
    for (let depth = 0; depth < 32 && cursor !== undefined; depth += 1) {
      if (cursor === sectionId) return true
      cursor = parentOf.get(cursor)
    }
    return false
  }

  const blocks = []
  const missing = []
  const wanted = request.blockIds ?? []

  for (const id of wanted) {
    const direct = index.blocks.filter((block) => block.id === id && tabOk(block))
    if (direct.length > 0) {
      blocks.push(...direct)
      continue
    }
    const expanded = index.blocks.filter((block) => inSection(block, id) && tabOk(block))
    if (expanded.length > 0) {
      blocks.push(...expanded)
      continue
    }
    missing.push(id)
  }

  if (wanted.length === 0 && request.sectionId !== undefined) {
    const expanded = index.blocks.filter((block) => inSection(block, request.sectionId) && tabOk(block))
    if (expanded.length === 0) missing.push(request.sectionId)
    blocks.push(...expanded)
  }

  // 去重（节 id 与其块 id 同时传入时会发生），保持原文顺序。
  const seen = new Set()
  const unique = blocks.filter((block) => {
    if (seen.has(block.id)) return false
    seen.add(block.id)
    return true
  })
  return { blocks: unique, missing }
}

/**
 * 渲染取回的代码块。
 * @param {object[]} blocks `extractBlockText` 的输出。
 * @param {{ maxChars?: number }} [options] 上限，防止一次塞爆上下文。
 * @returns {{ text: string, truncated: boolean }}
 */
export function renderBlocks(blocks, options = {}) {
  const maxChars = options.maxChars ?? 24_000
  const parts = []
  let used = 0
  let truncated = false

  for (const block of blocks) {
    const header = `### ${block.id}${block.tab ? ` · ${block.tab}` : ''}（${block.lang || 'text'}，原文第 ${block.lines[0]}-${block.lines[1]} 行）`
    const needs = [...block.includes.map((name) => `{{ ${name} }}`), ...block.angle.map((name) => `<${name}>`)]
    const footer = needs.length === 0
      ? ''
      : `\n> 需要绑定：${needs.join('、')}`
    const chunk = [header, '```' + (block.lang || ''), block.code, '```', footer].filter((line) => line !== '').join('\n')
    if (used + chunk.length > maxChars) {
      truncated = true
      break
    }
    used += chunk.length
    parts.push(chunk)
  }

  const body = parts.join('\n\n')
  return {
    text: truncated ? `${body}\n\n…（还有块未展示，已超出 ${maxChars} 字符上限，请缩小请求范围）` : body,
    truncated,
  }
}
