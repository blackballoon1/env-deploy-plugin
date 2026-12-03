/**
 * `winch_doctor` 的逻辑层测试。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { apply, inject } from '../index.js'
import { createFakeContext, createFakeCredentials, createFakeStorage, toolNamed } from './fake-ctx.js'

/** 挂载插件并取出自检工具。 */
function mount(presentServices = {}) {
  const { ctx, tools } = createFakeContext(presentServices)
  apply(ctx)
  return toolNamed(tools, 'winch_doctor')
}

test('声明必需依赖，缺失时不激活', () => {
  assert.deepEqual(inject, ['tools', 'storageDomain', 'credentials', 'webServer', 'jobs', 'connection'])
})

test('参数与输出 schema 是原始 JSON Schema 的 object 根', () => {
  const doctor = mount()
  assert.equal(doctor.parameters.type, 'object')
  assert.equal(doctor.output.schema.type, 'object')
  assert.equal(doctor.output.schema.additionalProperties, false)
  assert.deepEqual(doctor.output.schema.required, ['version', 'bundle', 'capabilities', 'uiRegistered', 'uiNote'])
  // 界面自查字段：没有 clientModules 服务时必须报 false，而不是假装注册成功。
  assert.equal(doctor.output.schema.properties.uiRegistered.type, 'boolean')
})

test('execute 的返回值满足自己的输出 schema', async () => {
  const doctor = mount({ storageDomain: createFakeStorage().facility, credentials: createFakeCredentials() })
  const value = await doctor.execute({}, { signal: new AbortController().signal })

  assert.equal(typeof value.version, 'string')
  assert.match(value.bundle, /^file:\/\/.*index\.js$/)
  assert.equal(value.capabilities.length, 5)
  for (const key of doctor.output.schema.required) {
    assert.ok(Object.hasOwn(value, key), `缺少必填字段 ${key}`)
  }
})

test('按服务是否就位如实报告，而不是一律成功', async () => {
  const doctor = mount({ storageDomain: createFakeStorage().facility })
  const value = await doctor.execute({}, {})
  const byName = Object.fromEntries(value.capabilities.map((item) => [item.name, item.present]))

  assert.equal(byName.storageDomain, true)
  assert.equal(byName.credentials, false)
  assert.equal(byName.jobs, false)
})

test('渲染是模型可见的 Markdown 表，缺服务时给出结论', async () => {
  const all = mount({
    storageDomain: createFakeStorage().facility,
    credentials: createFakeCredentials(),
    jobs: {},
    skills: {},
    subprocess: {},
  })
  const healthy = all.output.render({}, await all.execute({}, {}))
  assert.equal(healthy[0].type, 'text')
  assert.match(healthy[0].text, /\| storageDomain \| ✅ \|/)
  assert.match(healthy[0].text, /依赖服务齐全/)

  const partial = mount({ storageDomain: createFakeStorage().facility })
  const degraded = partial.output.render({}, await partial.execute({}, {}))
  assert.match(degraded[0].text, /\| credentials \| ❌ \|/)
  assert.match(degraded[0].text, /缺少服务：credentials、jobs/)
})
