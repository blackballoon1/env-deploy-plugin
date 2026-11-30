/**
 * 方案渲染的测试。
 *
 * 重点不在"能替换字符串"，而在三条纪律：
 *   - 只改参数行，其余与原文逐字一致；
 *   - 残留占位符判失败；
 *   - 绑定值不能把脚本结构改坏（换行、引号）。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  collectBindings,
  createBashSyntaxChecker,
  renderBlock,
  renderPlan,
  shellValue,
  validatePlan,
} from '../host/plan.js'

/** 造一个带 code 的块（相当于 extractBlockText 的输出）。 */
function block(id, code, extra = {}) {
  return {
    id,
    tab: 'A3 series',
    lang: 'shell',
    lines: [1, code.split('\n').length + 2],
    code,
    scripts: [],
    exports: [...code.matchAll(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)=/gm)].map((match) => match[1]),
    angle: [...code.matchAll(/<([A-Za-z_][\w-]*)>/g)].map((match) => match[1]),
    includes: [...code.matchAll(/\{\{\s*([^}]+?)\s*\}\}/g)].map((match) => match[1]),
    ...extra,
  }
}

const SCRIPT = `export MODEL_PATH=/root/.cache/modelscope/GLM-5.3-w8a8c8
export P0_IP=<master_ip>
export IMAGE=quay.io/ascend/vllm-ascend:{{ vllm_ascend_version }}-a3
vllm serve "$MODEL_PATH" --port 8000
`

test('只替换绑定的行，其余逐字保持', () => {
  const target = block('5.1.1#0', SCRIPT)
  const { code, changes } = renderBlock(target, {
    MODEL_PATH: '/data/models/GLM-5.3',
    master_ip: '10.0.1.5',
    vllm_ascend_version: '0.30.0',
  })

  assert.match(code, /^export MODEL_PATH=\/data\/models\/GLM-5\.3$/m)
  assert.match(code, /^export P0_IP=10\.0\.1\.5$/m)
  assert.match(code, /^export IMAGE=quay\.io\/ascend\/vllm-ascend:0\.30\.0-a3$/m)
  // 命令本身没被动过
  assert.match(code, /^vllm serve "\$MODEL_PATH" --port 8000$/m)
  assert.equal(changes.length, 3)
})

test('没给绑定时保持文档原样，但占位符会被判为残留', () => {
  const { code, changes, missing } = renderBlock(block('b', SCRIPT), {})
  assert.equal(code, SCRIPT)
  assert.equal(changes.length, 0)
  assert.deepEqual(missing.sort(), ['master_ip', 'vllm_ascend_version'])
})

test('值里的换行被拒绝，不能把脚本结构改坏', () => {
  assert.throws(
    () => renderBlock(block('b', SCRIPT), { master_ip: '10.0.0.1\nrm -rf /' }),
    /不能包含换行/,
  )
})

test('值需要引号时自动加单引号', () => {
  assert.equal(shellValue('10.0.1.5'), '10.0.1.5')
  assert.equal(shellValue('/data/models/x'), '/data/models/x')
  assert.equal(shellValue('a b'), `'a b'`)
  assert.equal(shellValue("it's"), `'it'\\''s'`)
})

test('赋值行尾的注释被保留', () => {
  const target = block('b', 'HCCL_BUFFSIZE=400  # 缓冲大小\n')
  const { code } = renderBlock(target, { HCCL_BUFFSIZE: '200' })
  assert.equal(code, 'HCCL_BUFFSIZE=200  # 缓冲大小\n')
})

test('汇总可绑定项', () => {
  const bindings = collectBindings([block('a', SCRIPT), block('b', 'export D0_IP=<decode_ip>\n')])
  assert.deepEqual(bindings.exports, ['D0_IP', 'IMAGE', 'MODEL_PATH', 'P0_IP'])
  assert.deepEqual(bindings.angle, ['decode_ip', 'master_ip'])
  assert.deepEqual(bindings.includes, ['vllm_ascend_version'])
})

test('整组渲染：改动清单带块 id，未用绑定被提示', () => {
  const plan = renderPlan([block('a', SCRIPT)], { master_ip: '10.0.1.5', typo_binding: 'x' })
  assert.equal(plan.scripts.length, 1)
  assert.equal(plan.changes[0].blockId, 'a')
  assert.deepEqual(plan.unusedBindings, ['typo_binding'])
  assert.deepEqual(plan.missing.sort(), ['vllm_ascend_version'])
})

test('校验：残留占位符是错误，未用绑定是警告', () => {
  const plan = renderPlan([block('a', SCRIPT)], { master_ip: '10.0.1.5' })
  const { errors, warnings } = validatePlan({ ...plan, bindings: { master_ip: '10.0.1.5' } })
  assert.match(errors.join('\n'), /还有占位符没绑定：vllm_ascend_version/)
  assert.equal(warnings.length, 0)
})

test('校验：空块与相对路径', () => {
  const empty = validatePlan({ scripts: [{ id: 'x', code: '   ', exports: [] }], bindings: {} })
  assert.match(empty.errors.join('\n'), /渲染后是空的/)

  const relative = validatePlan({
    scripts: [{ id: 'y', code: 'export MODEL_PATH=./models\n', exports: ['MODEL_PATH'] }],
    bindings: {},
  })
  assert.match(relative.warnings.join('\n'), /MODEL_PATH 不是绝对路径/)
})

test('校验：PATH / PYTHONPATH 不参与"绝对路径"检查', () => {
  const code = [
    'export MODEL_PATH=/data/models/glm',
    'export PATH="$PYTHON_HOME/bin:$PATH"',
    'export PYTHONPATH="/vllm-workspace/vllm:${PYTHONPATH:-}"',
    'export LD_LIBRARY_PATH=/usr/local/Ascend/lib',
  ].join('\n')

  const plan = validatePlan({
    scripts: [{ id: 'z', code, exports: ['MODEL_PATH', 'PATH', 'PYTHONPATH', 'LD_LIBRARY_PATH'] }],
    bindings: {},
  })
  assert.deepEqual(plan.warnings, [])
})

test('校验：未绑定的占位符不算"相对路径"，只报一次占位符错误', () => {
  const plan = validatePlan({
    scripts: [{ id: 'w', code: 'export MODEL_PATH="<YOUR_MODEL_PATH>"\n', exports: ['MODEL_PATH'] }],
    bindings: {},
    missing: ['YOUR_MODEL_PATH'],
  })
  assert.deepEqual(plan.warnings, [])
  assert.match(plan.errors.join('\n'), /还有占位符没绑定：YOUR_MODEL_PATH/)
})

test('语法检查器把 bash 缺失标成 skipped，而不是失败', async () => {
  const noBash = createBashSyntaxChecker(async () => {
    throw Object.assign(new Error('spawn bash ENOENT'), { code: 'ENOENT' })
  })
  assert.equal((await noBash('echo hi')).status, 'skipped')

  // execFile 的 ENOENT 走 callback 而不是 reject：必须也能识别。
  const callbackEnoent = createBashSyntaxChecker(async () => ({ ok: false, code: 'ENOENT', stderr: '', message: 'spawn bash ENOENT' }))
  assert.equal((await callbackEnoent('echo hi')).status, 'skipped')

  const passing = createBashSyntaxChecker(async () => ({ ok: true }))
  assert.equal((await passing('echo hi')).status, 'ok')

  const failing = createBashSyntaxChecker(async () => ({ ok: false, stderr: 'syntax error near unexpected token' }))
  const result = await failing('if then')
  assert.equal(result.status, 'failed')
  assert.match(result.detail, /syntax error/)

  // 非零退出但没有任何输出时，也要给出可读原因，不能留下一片空白。
  const silent = createBashSyntaxChecker(async () => ({ ok: false, stderr: '' }))
  const silentResult = await silent('if then')
  assert.equal(silentResult.status, 'failed')
  assert.match(silentResult.detail, /没有输出错误信息/)

  assert.equal((await createBashSyntaxChecker()('echo hi')).status, 'skipped')
})

test('渲染是确定性的', () => {
  const bindings = { master_ip: '10.0.1.5', vllm_ascend_version: '0.30.0' }
  const first = renderPlan([block('a', SCRIPT)], bindings)
  const second = renderPlan([block('a', SCRIPT)], bindings)
  assert.equal(JSON.stringify(first), JSON.stringify(second))
})
