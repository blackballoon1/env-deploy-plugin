/**
 * 检索的测试：纯函数，喂一份合成文档即可覆盖四种拓扑与两个硬件 tab。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { parseDocument } from '../host/docs.js'
import { extractBlockText, normalizeHardware, renderBlocks, searchSections, selectBlocks } from '../host/docs-search.js'

const DOC = `# GLM-5.2 & GLM-5.3

## 5 Online Service Deployment

### 5.1 Context Below 1M

#### 5.1.1 Single-Node Deployment

=== "A3 series"

    \`\`\`shell
    vllm serve /models/glm --port 8000
    \`\`\`

=== "950DT products"

    \`\`\`shell
    vllm serve /models/glm --port 8000 --tensor-parallel-size 8
    \`\`\`

#### 5.1.2 Multi-node Deployment

=== "A3 series"

    \`\`\`shell
    export P0_IP=<master_ip>
    ./run_dp_template.sh
    \`\`\`

#### 5.1.3 Prefill-Decode Disaggregation

=== "A3 series"

    \`\`\`shell
    export P0_IP=<prefill_ip>
    ./start_p_engine.sh
    \`\`\`

=== "950DT products"

    \`\`\`shell
    export D0_IP=<decode_ip>
    ./start_d_engine.sh
    \`\`\`
`

const index = parseDocument(DOC, { file: 'GLM5.2.md', tag: 'main' })

test('硬件名映射到文档 tab', () => {
  assert.equal(normalizeHardware('A3', index.stats.tabLabels), 'A3 series')
  assert.equal(normalizeHardware('950dt', index.stats.tabLabels), '950DT products')
  assert.equal(normalizeHardware('a3 series', index.stats.tabLabels), 'A3 series')
  assert.equal(normalizeHardware(undefined, index.stats.tabLabels), undefined)
  assert.equal(normalizeHardware('不存在的型号', index.stats.tabLabels), undefined)
})

test('PD + 950DT 命中 5.1.3，且块来自 950DT tab', () => {
  const result = searchSections(index, { topology: 'pd', hardware: '950DT', nodes: 2 })
  assert.equal(result.matched, true)
  assert.equal(result.candidates[0].sectionId, '5.1.3')
  assert.equal(result.candidates[0].tab, '950DT products')
  assert.equal(result.candidates[0].blockCount, 1)
  assert.deepEqual(result.candidates[0].scripts, ['./start_d_engine.sh'])
})

test('单机 + A3 命中 5.1.1，形态是命令而非脚本', () => {
  const result = searchSections(index, { topology: 'single', hardware: 'A3', nodes: 1 })
  assert.equal(result.candidates[0].sectionId, '5.1.1')
  assert.equal(result.candidates[0].kind, 'command')
  assert.deepEqual(result.candidates[0].scripts, [])
})

test('多机命中 5.1.2，形态是脚本', () => {
  const result = searchSections(index, { topology: 'multi', hardware: 'A3', nodes: 2 })
  assert.equal(result.candidates[0].sectionId, '5.1.2')
  assert.equal(result.candidates[0].kind, 'script')
  assert.deepEqual(result.candidates[0].scripts, ['./run_dp_template.sh'])
})

test('文档里没有的拓扑：matched=false，给最接近的两个，并明确不要拼方案', () => {
  const result = searchSections(index, { topology: 'memcache', hardware: 'A3', nodes: 4 })
  assert.equal(result.matched, false)
  assert.ok(result.candidates.length <= 2)
  assert.match(result.note, /不要拼一份看起来像的方案/)
  assert.match(result.note, /最接近/)
})

test('硬件 tab 不存在时忽略该条件并说明，而不是让候选全消失', () => {
  const result = searchSections(index, { topology: 'single', hardware: 'A2' })
  assert.match(result.note, /没有「A2 series」这个硬件 tab/)
  assert.equal(result.matched, true)
  assert.equal(result.candidates[0].sectionId, '5.1.1')
  assert.equal(result.candidates[0].blockCount, 2, '忽略硬件后应包含 A3 与 950DT 两块')
})

test('只返回命中拓扑的节，不把父节当成候选', () => {
  const result = searchSections(index, { topology: 'single', hardware: 'A3' })
  const ids = result.candidates.map((candidate) => candidate.sectionId)
  assert.equal(ids[0], '5.1.1')
  assert.equal(ids.includes('5.1'), false)
})

test('命中拓扑的父节优先于它的子节（MemCache 场景）', () => {
  // 真实文档里 5.1.4 讲 MemCache 部署，其下才是 "Prepare MemCache" 这类子节；
  // 用户要的是部署那一节，不是准备脚本。
  const doc = parseDocument([
    '# M',
    '## 5 Online Service Deployment',
    '### 5.1.4 MemCache KV Cache Pool Deployment',
    '#### Prepare MemCache',
    '```shell',
    'export MEMCACHE=1',
    '```',
  ].join('\n'))
  const result = searchSections(doc, { topology: 'memcache', hardware: 'A3' })
  assert.equal(result.matched, true)
  assert.equal(result.candidates[0].sectionId, '5.1.4')
})

test('没给拓扑时，先给最具体的节', () => {
  const result = searchSections(index, { hardware: 'A3' })
  assert.equal(result.matched, true)
  const depths = result.candidates.map((candidate) => index.sections
    .find((section) => section.id === candidate.sectionId).level)
  assert.equal(depths[0], Math.max(...depths), '第一个候选应是最深的节')
  assert.equal(result.candidates[0].sectionId.startsWith('5.1.'), true)
})

test('按块 id 取原文，并去掉 tab 缩进', () => {
  const section = searchSections(index, { topology: 'multi', hardware: 'A3' }).candidates[0]
  const [block] = extractBlockText(DOC, index.blocks.filter((item) => item.id === section.blockIds[0]))

  assert.match(block.code, /^export P0_IP=<master_ip>$/m)
  assert.equal(block.code.includes('    export'), false, '缩进应被去掉')
  assert.match(block.code, /\.\/run_dp_template\.sh/)
})

test('渲染时列出仍需绑定的占位符', () => {
  const pref = index.blocks.filter((item) => item.section === '5.1.3' && item.tab === 'A3 series')
  assert.equal(pref.length, 1)
  const rendered = renderBlocks(extractBlockText(DOC, pref))
  assert.match(rendered.text, /需要绑定：<prefill_ip>/)
  assert.equal(rendered.truncated, false)
})

test('超过字符上限时截断并提示', () => {
  const blocks = extractBlockText(DOC, index.blocks)
  const rendered = renderBlocks(blocks, { maxChars: 60 })
  assert.equal(rendered.truncated, true)
  assert.match(rendered.text, /已超出 60 字符上限/)
})

test('检索是确定性的：同样输入两次结果一致', () => {
  const first = searchSections(index, { topology: 'pd', hardware: 'A3' })
  const second = searchSections(index, { topology: 'pd', hardware: 'A3' })
  assert.equal(JSON.stringify(first), JSON.stringify(second))
})

test('块 id 与节 id 都能取到内容（模型常把节 id 当块 id 传回来）', () => {
  const blockId = searchSections(index, { topology: 'multi', hardware: 'A3' }).candidates[0].blockIds[0]
  const direct = selectBlocks(index, { blockIds: [blockId] })
  assert.equal(direct.blocks.length, 1)
  assert.equal(direct.missing.length, 0)

  const viaSection = selectBlocks(index, { blockIds: ['5.1.1'] })
  assert.equal(viaSection.blocks.length, 2, '5.1.1 下两个 tab 各一块')
  assert.equal(viaSection.missing.length, 0)
})

test('按 section 取内容会包含子节的块', () => {
  const selection = selectBlocks(index, { sectionId: '5.1', hardware: 'A3' })
  // 5.1 自身没有块，三个子节各有一块 A3 的块。
  assert.equal(selection.blocks.length, 3)
  assert.deepEqual(selection.blocks.map((block) => block.section), ['5.1.1', '5.1.2', '5.1.3'])
})

test('不存在的 id 会进 missing，而不是静默返回空', () => {
  const selection = selectBlocks(index, { blockIds: ['5.1.1#0', 'nope'] })
  assert.equal(selection.blocks.length, 1)
  assert.deepEqual(selection.missing, ['nope'])
})

test('同一个 id 重复传入不会重复取块', () => {
  const selection = selectBlocks(index, { blockIds: ['5.1.1', '5.1.1', '5.1.1#0'] })
  assert.equal(selection.blocks.length, 2)
  assert.equal(new Set(selection.blocks.map((block) => block.id)).size, 2)
})
