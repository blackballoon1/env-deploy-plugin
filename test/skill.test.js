/**
 * `winch-deploy` skill 注册的逻辑层测试。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

import { apply } from '../index.js'
import { createFakeContext } from './fake-ctx.js'

/** 记录型 skills 设施：把 provider 造出来，供测试直接调用。 */
function createRecordingSkills() {
  const providers = []
  return {
    providers,
    registerProvider(create) {
      providers.push(create({ signal: new AbortController().signal, invalidate() {} }))
      return () => {}
    },
  }
}

function mount(services = {}) {
  const built = createFakeContext(services)
  apply(built.ctx)
  return built
}

test('skills 服务缺失时不抛错（winch_doctor 会如实报告缺失）', () => {
  assert.doesNotThrow(() => mount())
})

test('skills 服务就位时注册一个 bundled 候选，形状符合约定', async () => {
  const skills = createRecordingSkills()
  mount({ skills })
  assert.equal(skills.providers.length, 1)

  const provider = skills.providers[0]
  assert.equal(provider.name, 'winch')

  const candidates = await provider.list({})
  assert.equal(candidates.length, 1)
  const candidate = candidates[0]
  assert.equal(candidate.name, 'winch-deploy')
  assert.equal(candidate.rank, 600)
  assert.equal(candidate.source, 'bundled')
  assert.equal(candidate.provider, 'winch')
  assert.equal(candidate.invocation.modelInvocable, true)
  assert.equal(candidate.invocation.userInvocable, false)
  assert.equal(typeof candidate.path, 'string')
})

test('get 返回的正文就是包内 SKILL.md，名字与候选一致', async () => {
  const skills = createRecordingSkills()
  mount({ skills })
  const provider = skills.providers[0]
  const [candidate] = await provider.list({})

  const definition = await provider.get(candidate, {})
  assert.equal(definition.name, 'winch-deploy')

  const onDisk = await readFile(new URL('../skills/winch/SKILL.md', import.meta.url), 'utf8')
  assert.equal(definition.content, onDisk)
  assert.match(definition.content, /三条纪律/)
  assert.match(definition.content, /唯一放行点/)
})

test('候选名字对不上时返回 undefined', async () => {
  const skills = createRecordingSkills()
  mount({ skills })
  const provider = skills.providers[0]
  assert.equal(await provider.get({ name: 'not-winch' }, {}), undefined)
})