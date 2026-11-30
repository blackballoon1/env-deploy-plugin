/**
 * 资产准备的纯函数测试：镜像 tag 推导、命令构造、进度解析、磁盘判断。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  assessDisk,
  buildImagePresenceCommand,
  buildPullCommand,
  buildWeightCommand,
  buildWeightSizeCommand,
  deriveImage,
  hardwareSuffix,
  parseBytes,
  parseImageSize,
  parsePullProgress,
} from '../host/assets.js'

test('镜像 tag 后缀是三元规则：A3 → a3，950DT → a5，A2 → 空', () => {
  assert.equal(hardwareSuffix('A3'), 'a3')
  assert.equal(hardwareSuffix('a3 series'), 'a3')
  assert.equal(hardwareSuffix('950DT'), 'a5')
  assert.equal(hardwareSuffix('950DT products'), 'a5')
  assert.equal(hardwareSuffix('A2'), '')
  assert.equal(hardwareSuffix('A2 series'), '')
  assert.equal(hardwareSuffix('unknown'), undefined)
})

test('推导完整镜像名，A2 不带后缀', () => {
  assert.equal(deriveImage({ version: '0.30.0', hardware: 'A3' }), 'quay.io/ascend/vllm-ascend:0.30.0-a3')
  assert.equal(deriveImage({ version: '0.30.0', hardware: '950DT' }), 'quay.io/ascend/vllm-ascend:0.30.0-a5')
  assert.equal(deriveImage({ version: '0.30.0', hardware: 'A2' }), 'quay.io/ascend/vllm-ascend:0.30.0')
  assert.equal(deriveImage({ version: '0.30.0' }), 'quay.io/ascend/vllm-ascend:0.30.0')
})

test('镜像名参数被校验，不允许注入', () => {
  assert.throws(() => deriveImage({ version: '' }), /需要版本号/)
  assert.throws(() => deriveImage({ version: '0.30.0; rm -rf /' }), /版本号含非法字符/)
  assert.throws(() => deriveImage({ version: '0.30.0', hardware: 'H100' }), /无法识别的硬件型号/)
  assert.throws(() => deriveImage({ version: '0.30.0', registry: 'quay.io/x' }), /registry/)
})

test('命令里的镜像名被引号包住', () => {
  assert.equal(buildPullCommand('quay.io/a/b:1'), `docker pull 'quay.io/a/b:1'`)
  assert.match(buildImagePresenceCommand('quay.io/a/b:1'), /docker image inspect 'quay\.io\/a\/b:1'/)
})

test('解析镜像大小', () => {
  assert.equal(parseImageSize('12.4GB'), Math.round(12.4 * 1024 ** 3))
  assert.equal(parseImageSize('512MB'), 512 * 1024 ** 2)
  assert.equal(parseImageSize(''), 0)
  assert.equal(parseImageSize('garbage'), 0)
})

test('从 docker pull 输出里提取进度', () => {
  assert.equal(parsePullProgress('a1b2c3d4e5f6: Pulling fs layer'), 'Pulling fs layer (a1b2c3d4e5f6)')
  assert.match(parsePullProgress('Pulling from ascend/vllm-ascend: 45%'), /45%/)
  assert.equal(parsePullProgress('Status: Downloaded newer image'), 'Downloaded newer image')
  assert.equal(parsePullProgress(''), undefined)
  // 超长行被截断，不会把整段日志塞进进度行。
  assert.ok(parsePullProgress('x'.repeat(300)).length <= 118)
})

test('磁盘余量：留 20% 余量，不足时说明差多少', () => {
  const ok = assessDisk({ availBytes: 200 * 1024 ** 3, requiredBytes: 100 * 1024 ** 3 })
  assert.equal(ok.enough, true)
  assert.match(ok.reason, /需要 120\.0 GB/)

  const tight = assessDisk({ availBytes: 50 * 1024 ** 3, requiredBytes: 100 * 1024 ** 3 })
  assert.equal(tight.enough, false)
  assert.match(tight.reason, /空间不足/)

  assert.equal(assessDisk({ availBytes: 0, requiredBytes: 10 }).enough, false)
})

test('权重下载命令：默认 modelscope，支持 hf 与自定义模板', () => {
  assert.equal(
    buildWeightCommand({ repo: 'vllm-ascend/GLM-5.3-w8a8c8', path: '/data/models/glm' }),
    `modelscope download --model 'vllm-ascend/GLM-5.3-w8a8c8' --local_dir '/data/models/glm'`,
  )
  assert.match(buildWeightCommand({ repo: 'a/b', path: '/m', tool: 'hf' }), /^hf download /)
  assert.equal(
    buildWeightCommand({ repo: 'a/b', path: '/m', template: 'my-dl --out {path} --repo a/b' }),
    `my-dl --out '/m' --repo a/b`,
  )
  assert.throws(() => buildWeightCommand({ repo: 'a/b', path: '/m', tool: 'aria2' }), /不支持的下载工具/)
  assert.throws(() => buildWeightCommand({ repo: 'a/b; rm -rf /', path: '/m' }), /仓库名含非法字符/)
  assert.throws(() => buildWeightCommand({ repo: 'a/b', path: '/m', template: 'no-placeholder' }), /必须包含 \{path\}/)
})

test('权重目录大小与解析', () => {
  assert.match(buildWeightSizeCommand("/data/models/glm's"), /du -sb '\/data\/models\/glm'\\''s'/)
  assert.equal(parseBytes('12345\n'), 12345)
  assert.equal(parseBytes(''), 0)
  assert.equal(parseBytes('garbage'), 0)
})
