import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { link, lstat, open, realpath, unlink } from 'node:fs/promises'
import { dirname, isAbsolute, join, posix } from 'node:path'
import { openSshChannel, waitFor } from './ssh2-operation.js'

const maxBytes = 64 * 1024 ** 3
const chunkSize = 64 * 1024
const unsafe = /[\x00-\x1f\x7f]/

function validate({ action, remotePath, localPath, body }) {
  if (action !== 'push' && action !== 'pull') throw Error('未知传输操作。')
  if (typeof remotePath !== 'string' || !remotePath.startsWith('/') || unsafe.test(remotePath)
    || remotePath.slice(1).split('/').some(p => !p || p === '.' || p === '..')) {
    throw Error('请指定规范的 Linux 绝对文件路径。')
  }
  if (body !== undefined) {
    if (action !== 'push' || localPath !== undefined || typeof body !== 'string' || Buffer.byteLength(body) > 2 * 1024 ** 2) {
      throw Error('仅上传可单独提供不超过 2 MiB 的 UTF-8 正文。')
    }
  } else if (typeof localPath !== 'string' || unsafe.test(localPath) || localPath.split(/[\\/]/).some(p =>
    !p || /[. ]$|:/.test(p) || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(\.|$)/i.test(p))) {
    throw Error('请指定工作区内的相对文件路径。')
  }
}

async function workspaceFile(workspace, localPath) {
  if (typeof workspace !== 'string' || !isAbsolute(workspace)) throw Error('缺少工作区绝对路径。')
  let parent = await realpath(workspace)
  const parts = localPath.split(/[\\/]/)
  const name = parts.pop()
  for (const part of parts) {
    parent = join(parent, part)
    if (!(await lstat(parent)).isDirectory() || await realpath(parent) !== parent) {
      throw Error('工作区路径包含链接或非目录。')
    }
  }
  return join(parent, name)
}

function checkSource(stat) {
  if (!stat.isFile() || !Number.isSafeInteger(stat.size) || stat.size < 0 || stat.size > maxBytes) {
    throw Error('仅支持不超过 64 GiB 的普通文件。')
  }
}

async function request(sftp, signal, method, ...args) {
  signal.throwIfAborted()
  return waitFor(new Promise((resolve, reject) => {
    sftp[method](...args, (error, value) => error ? reject(error) : resolve(value))
  }), signal)
}

// Publish only a complete file. SFTP v3 RENAME (not posix-rename) and local
// hard-link creation both fail if the destination already exists.
export async function transferFile(acquire, args, { signal, workspace } = {}) {
  signal?.throwIfAborted()
  validate(args)
  const { action, remotePath, localPath, body } = args
  const push = action === 'push'
  const path = localPath === undefined ? undefined : await workspaceFile(workspace, localPath)
  const data = body === undefined ? undefined : Buffer.from(body)
  const lost = new AbortController()
  const active = signal ? AbortSignal.any([signal, lost.signal]) : lost.signal
  const { channel, close } = await openSshChannel(acquire, (client, cb) => client.sftp(cb), sftp => sftp.end(), {
    signal: active,
    onChannel(sftp) {
      sftp.once?.('error', error => lost.abort(error))
      sftp.once?.('close', () => lost.abort(Error('SFTP 通道已关闭。')))
    },
  })
  const call = (method, ...params) => request(channel, active, method, ...params)
  const tempName = `.poc-${randomUUID()}.part`
  const temp = push ? posix.join(posix.dirname(remotePath), tempName) : join(dirname(path), tempName)
  let file, handle, source, staged = false
  try {
    const expected = push ? posix.dirname(remotePath) : remotePath
    if (await call('realpath', expected) !== expected) throw Error('远端路径解析到其他位置。')
    if (push) {
      try {
        await call('lstat', remotePath)
        throw Error('远端目标已存在，不覆盖。')
      } catch (error) {
        if (error.code !== 2 && error.code !== 'ENOENT') throw error
      }
      if (path) {
        const before = await lstat(path)
        checkSource(before)
        if (before.nlink !== 1 || await realpath(path) !== path) throw Error('不允许上传链接文件。')
        file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
        source = await file.stat()
        checkSource(source)
        if (source.dev !== before.dev || source.ino !== before.ino || source.nlink !== 1) throw Error('上传源文件已变更。')
      }
      handle = await call('open', temp, 'wx', 0o600)
    } else {
      checkSource(await call('lstat', remotePath))
      handle = await call('open', remotePath, 'r')
      source = await call('fstat', handle)
      checkSource(source)
      if (await workspaceFile(workspace, localPath) !== path) throw Error('工作区路径已变更。')
      active.throwIfAborted()
      file = await open(temp, 'wx', 0o600)
    }
    staged = true
    const hash = createHash('sha256')
    const buffer = data ?? Buffer.alloc(chunkSize)
    const size = data?.length ?? source.size
    let bytes = 0
    while (bytes < size) {
      active.throwIfAborted()
      const limit = Math.min(chunkSize, size - bytes)
      const offset = data ? bytes : 0
      const count = data ? limit : push ? (await file.read(buffer, 0, limit, bytes)).bytesRead
        : await call('read', handle, buffer, 0, limit, bytes)
      if (!Number.isSafeInteger(count) || count <= 0 || count > limit) throw Error('传输字节数与源文件大小不符。')
      if (push) await call('write', handle, buffer, offset, count, bytes)
      else await file.writeFile(buffer.subarray(0, count))
      hash.update(buffer.subarray(offset, offset + count))
      bytes += count
    }
    if (source) {
      const after = push ? await file.stat() : await call('fstat', handle)
      if (after.size !== size || (push ? after.mtimeMs !== source.mtimeMs : after.mtime !== source.mtime)) {
        throw Error('传输期间源文件已变更。')
      }
    }
    await call('close', handle)
    handle = undefined
    await file?.close()
    file = undefined
    if (push) {
      await call('rename', temp, remotePath)
      staged = false
    } else {
      if (await workspaceFile(workspace, localPath) !== path) throw Error('工作区路径已变更。')
      active.throwIfAborted()
      await link(temp, path)
    }
    return { action, remotePath, ...(localPath && { localPath }), bytes, sha256: hash.digest('hex') }
  } finally {
    const cleanup = AbortSignal.timeout(2000)
    try {
      await file?.close().catch(() => {})
      if (handle) await request(channel, cleanup, 'close', handle).catch(() => {})
      if (staged && push) await request(channel, cleanup, 'unlink', temp).catch(() => {})
      if (staged && !push && await workspaceFile(workspace, localPath).catch(() => null) === path) {
        await unlink(temp).catch(() => {})
      }
    } finally { close() }
  }
}
