/**
 * `winch_doctor` 的逻辑层测试：不需要 DSH，也不需要装插件。
 *
 * 用一个假 ctx 承载 `ctx.tools.register` 与 `ctx.get`，直接验证定义的形状、
 * 依赖探测与渲染输出。这是后续所有工具测试的模板——插件代码里凡是不碰
 * 网络和远端的地方，都应该能在这一层被秒级验证。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { apply, inject } from '../index.js'

/** 造一个只满足 apply 所需形状的上下文，并收集注册的工具定义。 */
function createFakeContext(presentServices = []) {
  const tools = []
  const ctx = {
    tools: {
      register(definition) {
        tools.push(definition)
        return () => {}
      },
    },
    get(name) {
      return presentServices.includes(name) ? { name } : undefined
    },
  }
  return { ctx, tools }
}

/** 挂载插件并取出唯一的工具定义。 */
function mount(presentServices) {
  const { ctx, tools } = createFakeContext(presentServices)
  apply(ctx)
  return tools
}

test('声明 tools 依赖，缺失时不激活', () => {
  assert.deepEqual(inject, ['tools'])
})

test('只注册一个工具，且名称稳定', () => {
  const tools = mount([])
  assert.equal(tools.length, 1)
  assert.equal(tools[0].name, 'winch_doctor')
})

test('参数与输出 schema 是原始 JSON Schema 的 object 根', () => {
  const [doctor] = mount([])
  assert.equal(doctor.parameters.type, 'object')
  assert.equal(doctor.output.schema.type, 'object')
  assert.equal(doctor.output.schema.additionalProperties, false)
  assert.deepEqual(doctor.output.schema.required, ['version', 'bundle', 'capabilities'])
})

test('execute 的返回值满足自己的输出 schema', async () => {
  const [doctor] = mount(['storageDomain', 'credentials'])
  const value = await doctor.execute({}, { signal: new AbortController().signal })
  const schema = doctor.output.schema

  assert.equal(typeof value.version, 'string')
  assert.match(value.bundle, /^file:\/\/.*index\.js$/)
  assert.equal(Array.isArray(value.capabilities), true)
  for (const key of schema.required) {
    assert.ok(Object.hasOwn(value, key), `缺少必填字段 ${key}`)
  }
  for (const capability of value.capabilities) {
    assert.deepEqual(Object.keys(capability).sort(), ['name', 'present', 'purpose'])
    assert.equal(typeof capability.present, 'boolean')
  }
})

test('按服务是否就位如实报告，而不是一律成功', async () => {
  const [doctor] = mount(['storageDomain'])
  const value = await doctor.execute({}, { signal: new AbortController().signal })

  const byName = Object.fromEntries(value.capabilities.map((item) => [item.name, item.present]))
  assert.equal(byName.storageDomain, true)
  assert.equal(byName.credentials, false)
  assert.equal(byName.jobs, false)
})

test('渲染是模型可见的 Markdown 表，缺服务时给出结论', async () => {
  const [doctor] = mount(['storageDomain', 'credentials', 'jobs', 'skills', 'subprocess'])

  const allPresent = doctor.output.render({}, await doctor.execute({}, {}))
  assert.equal(Array.isArray(allPresent), true)
  assert.equal(allPresent[0].type, 'text')
  assert.match(allPresent[0].text, /\| storageDomain \| ✅ \|/)
  assert.match(allPresent[0].text, /依赖服务齐全/)

  const [partial] = mount(['storageDomain'])
  const someMissing = partial.output.render({}, await partial.execute({}, {}))
  assert.match(someMissing[0].text, /\| credentials \| ❌ \|/)
  assert.match(someMissing[0].text, /缺少服务：credentials、jobs/)
})
