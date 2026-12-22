import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { link, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { transferFile } from '../packages/testing/dsh/infrastructure/ssh/poc-transfer.js'

const remotePath = '/tmp/package.whl'
const push = { action: 'push', remotePath }
const pull = { action: 'pull', remotePath, localPath: 'download.whl' }
const digest = data => createHash('sha256').update(data).digest('hex')

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'poc-sftp-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const workspace = join(root, 'workspace')
  await mkdir(workspace)
  const files = new Map()
  let acquired = 0, released = 0
  const sftp = Object.assign(new EventEmitter(), {
    realpath: (path, cb) => cb(null, path),
    lstat(path, cb) {
      if (!files.has(path)) return cb(Object.assign(Error('missing'), { code: 2 }))
      cb(null, { isFile: () => true, size: files.get(path).length, mtime: 123 })
    },
    fstat(handle, cb) { this.lstat(handle, cb) },
    open(path, mode, ...args) {
      if (mode === 'wx') {
        assert.equal(args[0], 0o600)
        assert.ok(!files.has(path))
        files.set(path, Buffer.alloc(0))
      } else assert.equal(mode, 'r')
      args.at(-1)(null, path)
    },
    write(handle, buffer, offset, size, pos, cb) {
      assert.ok(size <= 65536)
      assert.equal(files.get(handle).length, pos)
      files.set(handle, Buffer.concat([files.get(handle), buffer.subarray(offset, offset + size)]))
      cb(null)
    },
    read(handle, buffer, offset, size, pos, cb) {
      assert.ok(size <= 65536)
      cb(null, files.get(handle).copy(buffer, offset, pos, pos + Math.min(size, 16383)))
    },
    close: (_, cb) => cb(null),
    rename(from, to, cb) {
      if (files.has(to)) return cb(Error('exists'))
      files.set(to, files.get(from))
      files.delete(from)
      cb(null)
    },
    unlink(path, cb) { files.delete(path); cb(null) },
    end() { this.emit('close') },
  })
  function acquire() {
    acquired++
    return { client: Promise.resolve({ sftp: cb => cb(null, sftp) }), release() { released++ } }
  }
  t.after(() => assert.equal(released, acquired))
  return { workspace, root, files, sftp, run: (args, signal) => transferFile(acquire, args, { workspace, signal }) }
}

test('POC SFTP streams multi-chunk binary uploads and short reads with matching SHA-256', async t => {
  const { workspace, files, run } = await fixture(t)
  const data = randomBytes(200001)
  await writeFile(join(workspace, 'source.whl'), data)
  const input = { ...push, localPath: 'source.whl' }
  const summary = { bytes: data.length, sha256: digest(data) }
  assert.deepEqual(await run(input), { ...input, ...summary })
  assert.deepEqual(files.get(remotePath), data)
  assert.deepEqual(await run(pull), { ...pull, ...summary })
  assert.deepEqual(await readFile(join(workspace, pull.localPath)), data)
})

test('POC SFTP supports UTF-8 and empty bodies without exposing content or overwriting either end', async t => {
  const { workspace, files, run } = await fixture(t)
  const body = '离线安装'.repeat(8000)
  assert.deepEqual(await run({ ...push, body }), { ...push, bytes: Buffer.byteLength(body), sha256: digest(body) })
  await assert.rejects(run({ ...push, body: 'replace' }), /已存在/)
  assert.equal(files.get(remotePath).toString(), body)
  await writeFile(join(workspace, pull.localPath), 'original')
  await assert.rejects(run(pull), { code: 'EEXIST' })
  assert.equal(await readFile(join(workspace, pull.localPath), 'utf8'), 'original')
  assert.deepEqual(await readdir(workspace), [pull.localPath])
  assert.equal((await run({ ...push, remotePath: '/empty', body: '' })).bytes, 0)
})

test('POC SFTP rejects invalid inputs, traversal, workspace links and remote aliases', async t => {
  const { workspace, root, run, sftp } = await fixture(t)
  for (const localPath of ['/abs', 'C:\\outside', '..\\out', 'a/../out', 'a:stream', 'nul.txt', '']) {
    await assert.rejects(run({ ...pull, localPath }), /相对文件路径/)
  }
  for (const remotePath of ['relative', '/a/../b', '/tmp/', '/a\0b']) {
    await assert.rejects(run({ ...push, remotePath, body: 'x' }), /绝对文件路径/)
  }
  for (const args of [push, { ...pull, body: 'x' }, { ...push, localPath: 'x', body: 'x' }, { ...push, body: 'x'.repeat(2097153) }]) {
    await assert.rejects(run(args))
  }
  await mkdir(join(root, 'outside'))
  await symlink(join(root, 'outside'), join(workspace, 'escape'), 'junction')
  await assert.rejects(run({ ...pull, localPath: 'escape/file' }), /链接/)
  await writeFile(join(root, 'secret'), 'private')
  await link(join(root, 'secret'), join(workspace, 'hardlink'))
  await assert.rejects(run({ ...push, localPath: 'hardlink' }), /链接/)
  sftp.realpath = (_, cb) => cb(null, '/other')
  await assert.rejects(run({ ...push, body: 'x' }), /其他位置/)
  await assert.rejects(run(pull), /其他位置/)
})

test('POC SFTP cancellation interrupts pending writes and reads and removes only owned staging files', async t => {
  const { workspace, files, sftp, run } = await fixture(t)
  for (const method of ['write', 'read']) {
    const controller = new AbortController()
    sftp[method] = () => controller.abort(Error('cancelled'))
    const upload = method === 'write'
    if (!upload) files.set(remotePath, Buffer.from('source'))
    await assert.rejects(run(upload ? { ...push, body: 'x' } : pull, controller.signal), /cancelled/)
    assert.deepEqual([...files.keys()], upload ? [] : [remotePath])
    assert.deepEqual(await readdir(workspace), [])
  }
})

test('POC SFTP rejects oversized downloads and early EOF without publishing', async t => {
  const { workspace, files, sftp, run } = await fixture(t)
  files.set(remotePath, Buffer.from('x'))
  sftp.read = (...args) => args.at(-1)(null, 0)
  await assert.rejects(run(pull), /字节数/)
  sftp.fstat = (_, cb) => cb(null, { isFile: () => true, size: 64 * 1024 ** 3 + 1 })
  await assert.rejects(run(pull), /64 GiB/)
  assert.deepEqual(await readdir(workspace), [])
})
