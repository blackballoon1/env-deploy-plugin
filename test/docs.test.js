/**
 * 文档解析的测试。
 *
 * fixture 刻意复刻真实文档最容易踩的三件事：
 *   1. 硬件 tab（`=== "..."`）里缩进的代码块；
 *   2. 不同 tab 下同名的子标题（id 必须去重）；
 *   3. mustache 与尖括号两种占位符共存。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { parseDocument, renderIndexSummary } from '../host/docs.js'

const SAMPLE = `# GLM-5.2 & GLM-5.3

## 4 Installation

=== "A3 series"

    \`\`\`shell
    export IMAGE=quay.io/ascend/vllm-ascend:{{ vllm_ascend_version }}-a3
    docker run --name vllm-ascend $IMAGE
    \`\`\`

=== "950DT products"

    \`\`\`shell
    export IMAGE=quay.io/ascend/vllm-ascend:{{ vllm_ascend_version }}-a5
    \`\`\`

## 5 Online Service Deployment

### 5.1 Context Below 1M

=== "A3 series"

    #### Start the Engine

    \`\`\`shell
    export MODEL_PATH=/root/models/glm
    export P0_IP=<proxy_ip>
    vllm serve $MODEL_PATH --port 8000
    \`\`\`

=== "950DT products"

    #### Start the Engine

    \`\`\`bash
    ./run_dp_template.sh
    python3 launch_online_dp.py --port 7000
    \`\`\`
`

test('识别硬件 tab，并把缩进在 tab 里的代码块归给正确的 tab', () => {
  const index = parseDocument(SAMPLE, { file: 'GLM5.2.md', tag: 'v0.30.0' })

  assert.deepEqual(index.stats.tabLabels, ['950DT products', 'A3 series'])
  assert.equal(index.stats.blocks, 4)

  const byTab = Object.fromEntries(index.stats.tabLabels.map((tab) => [
    tab,
    index.blocks.filter((block) => block.tab === tab).length,
  ]))
  assert.deepEqual(byTab, { '950DT products': 2, 'A3 series': 2 })
})

test('同一个子标题在不同 tab 下得到不同的 id', () => {
  const index = parseDocument(SAMPLE)
  const starts = index.sections.filter((section) => section.title === 'Start the Engine')
  assert.equal(starts.length, 2)
  assert.notEqual(starts[0].id, starts[1].id)
})

test('节 id 全局唯一，块的 id 也是', () => {
  const index = parseDocument(SAMPLE)
  const sectionIds = index.sections.map((section) => section.id)
  const blockIds = index.blocks.map((block) => block.id)
  assert.equal(new Set(sectionIds).size, sectionIds.length)
  assert.equal(new Set(blockIds).size, blockIds.length)
})

test('抓出 mustache、尖括号、export 与脚本名', () => {
  const index = parseDocument(SAMPLE)

  const a3Install = index.blocks.find((block) => block.tab === 'A3 series' && block.includes.length > 0)
  assert.deepEqual(a3Install.includes, ['vllm_ascend_version'])
  assert.match(a3Install.preview, /-a3$/)

  const a3Engine = index.blocks.find((block) => block.angle.includes('proxy_ip'))
  assert.deepEqual(a3Engine.exports, ['MODEL_PATH', 'P0_IP'])

  const scripts = [...new Set(index.blocks.flatMap((block) => block.scripts))].sort()
  assert.deepEqual(scripts, ['./run_dp_template.sh', 'launch_online_dp.py'])
})

test('记录的代码块行号指向原文位置', () => {
  const index = parseDocument(SAMPLE)
  const lines = SAMPLE.split('\n')
  const block = index.blocks[0]
  // lines[0] 是围栏所在行（1-based），紧随其后的一行就是代码正文。
  assert.match(lines[block.lines[0] - 1], /^```|^\s+```/)
  assert.match(lines[block.lines[0]], /export IMAGE=/)
  assert.equal(block.lines[1] > block.lines[0], true)
})

test('同一份输入解析两次结果完全一致', () => {
  const first = parseDocument(SAMPLE, { file: 'GLM5.2.md', tag: 'v0.30.0' })
  const second = parseDocument(SAMPLE, { file: 'GLM5.2.md', tag: 'v0.30.0' })
  assert.equal(JSON.stringify(first), JSON.stringify(second))
})

test('摘要按节聚合子节的代码块', () => {
  const index = parseDocument(SAMPLE, { file: 'GLM5.2.md' })
  const summary = renderIndexSummary(index)

  assert.match(summary, /GLM5\.2\.md/)
  // 5.1 自身没有直接代码块，四块都在它的子节里。
  assert.match(summary, /\| 5\.1 \| 5\.1 Context Below 1M \| 2 \| A3 series \/ 950DT products \|/)
  assert.match(summary, /\| 4 \| 4 Installation \| 2 \|/)
})

test('未闭合的代码块不会丢掉整段内容', () => {
  const index = parseDocument('## A\n\n```shell\nexport MODEL_PATH=/m\n')
  assert.equal(index.blocks.length, 1)
  assert.equal(index.blocks[0].exports[0], 'MODEL_PATH')
})

test('标题里的锚点声明被剥掉，不作为标题文本', () => {
  const index = parseDocument('## 5 Deployment {: #5-deployment }\n')
  assert.equal(index.sections[0].title, '5 Deployment')
  assert.equal(index.sections[0].id, '5')
})
