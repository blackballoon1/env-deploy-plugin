/**
 * 文档来源的测试：缓存、内容寻址、离线回退。
 *
 * 用假 fetch，不联网；缓存目录指到临时目录，跑完删掉。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { DocUnavailableError, createDocSource, resolveDocFile } from '../host/docs-source.js'

/** 造一个假 fetch，记录调用次数。 */
function fakeFetch(handler) {
  const calls = []
  return {
    calls,
    fetch: async (url) => {
      calls.push(String(url))
      return handler(String(url))
    },
  }
}

async function withCacheDir(run) {
  const dir = await mkdtemp(join(tmpdir(), 'winch-docs-'))
  try {
    return await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('模型名映射到文档文件', () => {
  assert.equal(resolveDocFile('GLM-5.3'), 'GLM5.2.md')
  assert.equal(resolveDocFile('glm5.2'), 'GLM5.2.md')
  assert.equal(resolveDocFile('GLM-5.3-w8a8c8'), 'GLM5.2.md')
  assert.equal(resolveDocFile('GLM-5'), 'GLM5.md')
  assert.equal(resolveDocFile('DeepSeek-V3.2'), 'DeepSeek-V3.2.md')
  assert.equal(resolveDocFile('Qwen3.5-397B-A17B'), 'Qwen3.5-397B-A17B.md')
  assert.equal(resolveDocFile('some-unknown-model'), undefined)
})

test('第一次拉取并写缓存，第二次直接读缓存不再联网', async () => {
  await withCacheDir(async (cacheDir) => {
    const remote = fakeFetch(() => ({ ok: true, text: async () => '# doc\n' }))
    const source = createDocSource({ tag: 'v0.30.0', cacheDir, fetchImpl: remote.fetch })

    const first = await source.load('GLM5.2.md')
    assert.equal(first.text, '# doc\n')
    assert.equal(first.stale, false)
    assert.match(first.sha256, /^[0-9a-f]{64}$/)
    assert.match(remote.calls[0], /vllm-ascend\/v0\.30\.0\/docs\/source\/tutorials\/models\/GLM5\.2\.md$/)

    const second = await source.load('GLM5.2.md')
    assert.equal(second.text, '# doc\n')
    assert.equal(remote.calls.length, 1, '第二次不应再发请求')

    // 缓存确实落盘，且按 tag 分目录。
    const cached = await readFile(join(cacheDir, 'v0.30.0', 'GLM5.2.md'), 'utf8')
    assert.equal(cached, '# doc\n')
  })
})

test('拉不到且没有缓存时抛 DocUnavailableError，而不是"文档里没有"', async () => {
  await withCacheDir(async (cacheDir) => {
    const remote = fakeFetch(() => ({ ok: false, status: 404, text: async () => '' }))
    const source = createDocSource({ cacheDir, fetchImpl: remote.fetch })

    await assert.rejects(
      () => source.load('GLM5.2.md'),
      (error) => {
        assert.equal(error instanceof DocUnavailableError, true)
        assert.match(error.message, /拉取文档失败/)
        assert.match(error.message, /HTTP 404/)
        return true
      },
    )
  })
})

test('网络异常也被包装成 DocUnavailableError，并保留 cause', async () => {
  await withCacheDir(async (cacheDir) => {
    const remote = fakeFetch(() => {
      throw new Error('getaddrinfo ENOTFOUND')
    })
    const source = createDocSource({ cacheDir, fetchImpl: remote.fetch })
    await assert.rejects(() => source.load('GLM5.2.md'), (error) => {
      assert.equal(error instanceof DocUnavailableError, true)
      assert.match(error.message, /ENOTFOUND/)
      assert.equal(error.cause instanceof Error, true)
      return true
    })
  })
})

test('没有可用的 fetch 时给出明确原因', async () => {
  await withCacheDir(async (cacheDir) => {
    // 显式 null 表示这个环境不能联网：必须直接说清楚，而不是悄悄退回全局 fetch。
    const source = createDocSource({ cacheDir, fetchImpl: null })
    await assert.rejects(() => source.load('GLM5.2.md'), (error) => {
      assert.equal(error instanceof DocUnavailableError, true)
      assert.match(error.message, /无法按 tag 拉取文档/)
      return true
    })
  })
})
