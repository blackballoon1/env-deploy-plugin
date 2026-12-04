/**
 * ssh2 后端：把 remote.js 的「本机 ssh 命令行」换成进程内连接。
 *
 * 为什么要有这个文件：
 *   本机 OpenSSH 7.7p1 在这台 Windows 上建立 TCP 连接固定要 8 秒（同一个目标
 *   Node 直连 33 ms、ssh2 握手 0.5 s），于是监控页一次采样要 9 秒。ssh2 不走
 *   外部进程，连接可以跨命令、跨刷新复用。
 *
 * 契约与 sshCliBackend 完全一致：
 *   run(target, command, { timeout, askpass, signal }) → Promise<远端 stdout>
 *   - command 是数组（['npu-smi','info']）或字符串，两者都接受；
 *   - 失败时抛中文错误，调用方（metrics-sampler / machine-probe / 日志）不用改。
 *
 * 凭据：口令仍然只从 ~/.dsh-deploy/ssh-password 读取，不进 argv、不出现在日志里；
 * 没有口令时退回 ssh agent 或默认私钥。
 */
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'

const MAX_OUTPUT = 512 * 1024
const MAX_STDERR = 4096
const CONNECT_TIMEOUT_MS = 15_000
const DEFAULT_TIMEOUT_MS = 25_000
/** 连接空闲多久后释放，避免长期占着目标机器的会话。 */
const IDLE_TTL_MS = 5 * 60 * 1000

/** ssh2 只在真正采样时才加载：没装依赖时插件仍能启动。 */
async function loadSsh2() {
  try {
    const loaded = await import('ssh2')
    const Client = loaded.Client ?? loaded.default?.Client
    if (typeof Client !== 'function') throw new Error('ssh2 里没有 Client')
    return { Client }
  } catch (error) {
    throw new Error(
      '缺少 ssh2 依赖：在插件目录执行 `npm install --ignore-scripts --cache .npm-cache ssh2` 后重启 DSH',
      { cause: error },
    )
  }
}

/** ssh2 是否可用（host.js 用它决定要不要切换后端）。 */
export async function ssh2Available() {
  try {
    await loadSsh2()
    return true
  } catch {
    return false
  }
}

/** 凭据目录与口令文件：与 remote.js 保持一致，避免两份真值。 */
function credentialsDir() {
  const home = process.env.USERPROFILE || process.env.HOME || homedir()
  return home ? join(home, '.dsh-deploy') : null
}

function readPassword() {
  const dir = credentialsDir()
  if (!dir) return null
  const file = join(dir, 'ssh-password')
  if (!existsSync(file)) return null
  const value = readFileSync(file, 'utf8').trim()
  return value.length > 0 ? value : null
}

function defaultPrivateKey() {
  const home = process.env.USERPROFILE || process.env.HOME || homedir()
  if (!home) return null
  for (const name of ['id_ed25519', 'id_rsa']) {
    const file = join(home, '.ssh', name)
    if (existsSync(file)) return readFileSync(file)
  }
  return null
}

/**
 * 解析 `user@host`。
 * 没有用户名时退回本机账号名——与 ssh 命令行行为一致；
 * 但调用方应当始终传 user@host（validateTarget 允许省略，这里只是兜底）。
 */
function parseTarget(target) {
  const raw = String(target ?? '').trim()
  const at = raw.lastIndexOf('@')
  if (at > 0) return { user: raw.slice(0, at), host: raw.slice(at + 1) }
  return { user: process.env.USERNAME || process.env.USER || 'root', host: raw }
}

/** 把远端命令规整成一行：数组按空格拼接，字符串原样使用。 */
function commandLine(command) {
  if (Array.isArray(command)) return command.join(' ')
  return String(command ?? '')
}

/** 把 ssh2 的失败翻译成能行动的结论，措辞与 remote.js 的 sshError 对齐。 */
function describeFailure(code, stderr) {
  const detail = String(stderr).trim().split('\n').slice(-3).join(' ').slice(0, 300)
  if (/permission denied/i.test(detail)) {
    return new Error(`SSH 登录失败（退出码 ${code}）：账号或口令被拒绝。${detail}`)
  }
  if (/command not found|No such file/i.test(detail)) {
    return new Error(`远端命令不存在（退出码 ${code}）：确认 Ascend 驱动与 npu-smi 已安装。${detail}`)
  }
  return new Error(`远端命令失败（退出码 ${code}）${detail ? `：${detail}` : ''}`)
}

/**
 * 创建后端实例。连接按 `user@host:port` 复用：同一台机器只认证一次，
 * 之后的多条命令（包括监控页三条并发的采样）共用同一条连接的多条通道。
 */
export function createSsh2Backend({ password = readPassword(), idleTtl = IDLE_TTL_MS } = {}) {
  /** key → { promise, client, lastUsed } */
  const connections = new Map()

  async function connect(credentials) {
    const { Client } = await loadSsh2()
    const { host, port, user } = credentials
    const config = {
      host,
      port,
      username: user,
      readyTimeout: CONNECT_TIMEOUT_MS,
      keepaliveInterval: 15_000,
      keepaliveCountMax: 3,
    }
    if (password) {
      config.password = password
    } else if (process.env.SSH_AUTH_SOCK) {
      config.agent = process.env.SSH_AUTH_SOCK
    } else {
      const key = defaultPrivateKey()
      if (key === null) {
        throw new Error('没有可用凭据：请先运行 setup-ssh-access 写入口令，或配置 SSH agent / 私钥')
      }
      config.privateKey = key
    }

    return new Promise((resolve, reject) => {
      const client = new Client()
      let settled = false
      client.once('ready', () => {
        settled = true
        resolve(client)
      })
      client.once('error', (error) => {
        if (settled) return
        settled = true
        const code = error?.code ?? ''
        if (code === 'ECONNREFUSED') reject(new Error(`端口不通：${host}:${port} 没有服务在监听。`))
        else if (code === 'ETIMEDOUT') reject(new Error(`连接超时：${host}:${port} 不可达或防火墙拦截。`))
        else if (level(error) === 'client-authentication') reject(new Error(`认证失败：账号或口令不被 ${host} 接受。`))
        else reject(new Error(`连接失败：${error?.message ?? error}`))
      })
      client.once('close', () => {
        if (settled) return
        settled = true
        reject(new Error(`连接在处理前关闭：${host}:${port}`))
      })
      client.connect(config)
    })
  }

  function level(error) {
    return typeof error === 'object' && error !== null && 'level' in error ? String(error.level) : ''
  }

  /** 取一条可用连接；并发调用同一台机器只会真正连一次。 */
  function connection(credentials) {
    const key = `${credentials.user}@${credentials.host}:${credentials.port}`
    const existing = connections.get(key)
    if (existing) {
      existing.lastUsed = Date.now()
      return existing.promise
    }
    const entry = { lastUsed: Date.now(), promise: null, client: null }
    entry.promise = connect(credentials).then(
      (client) => {
        entry.client = client
        // 断开后必须从池里摘掉，否则后续命令会复用一条死连接。
        client.once('close', () => connections.delete(key))
        return client
      },
      (error) => {
        connections.delete(key)
        throw error
      },
    )
    connections.set(key, entry)
    return entry.promise
  }

  function execOn(client, command, { timeoutMs, signal }) {
    return new Promise((resolve, reject) => {
      let settled = false
      let channel = null
      const finish = (fn, value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener?.('abort', onAbort)
        fn(value)
      }
      const closeChannel = () => {
        try {
          channel?.close()
        } catch {
          // 通道可能已经关闭，忽略。
        }
      }
      const onAbort = () => {
        closeChannel()
        finish(reject, new Error('命令被取消'))
      }
      const timer = setTimeout(() => {
        closeChannel()
        finish(reject, new Error(`命令超时（${timeoutMs} 毫秒）：${command.slice(0, 120)}`))
      }, timeoutMs)
      if (signal?.aborted) {
        onAbort()
        return
      }
      signal?.addEventListener?.('abort', onAbort, { once: true })

      client.exec(command, (error, stream) => {
        if (error) {
          finish(reject, new Error(`下达命令失败：${error.message}`))
          return
        }
        channel = stream
        let stdout = ''
        let stderr = ''
        stream.on('data', (chunk) => {
          if (stdout.length < MAX_OUTPUT) stdout += chunk.toString('utf8')
        })
        stream.stderr.on('data', (chunk) => {
          if (stderr.length < MAX_STDERR) stderr += chunk.toString('utf8')
        })
        stream.once('close', (code) => {
          if (code === 0) finish(resolve, stdout)
          else finish(reject, describeFailure(code, stderr))
        })
      })
    })
  }

  /**
   * 流式执行：日志跟读（tail -F / docker logs --follow）用。
   * 返回与 child_process 同形的句柄：stdout/stderr 可读流、on('error'|'close')、kill()。
   * 与 run() 共用同一条连接，所以跟读不额外建立会话、也不额外付认证成本。
   */
  function stream(target, command) {
    const credentials = { ...parseTarget(target), port: 22 }
    const handle = new EventEmitter()
    handle.stdout = new PassThrough()
    handle.stderr = new PassThrough()

    let channel = null
    let stopped = false
    const closeChannel = () => {
      try {
        channel?.close()
      } catch {
        // 通道可能已关闭
      }
    }
    handle.kill = () => {
      stopped = true
      closeChannel()
      handle.stdout.end()
      handle.stderr.end()
    }

    connection(credentials).then((client) => {
      if (stopped) return
      client.exec(commandLine(command), (error, ch) => {
        if (error) {
          handle.emit('error', error)
          handle.emit('close', -1, null)
          return
        }
        channel = ch
        if (stopped) {
          closeChannel()
          return
        }
        ch.on('data', (chunk) => handle.stdout.write(chunk))
        ch.stderr.on('data', (chunk) => handle.stderr.write(chunk))
        ch.on('end', () => handle.stdout.end())
        ch.stderr.on('end', () => handle.stderr.end())
        ch.once('error', (streamError) => handle.emit('error', streamError))
        ch.once('close', (code, signal) => {
          handle.stdout.end()
          handle.stderr.end()
          handle.emit('close', code, signal)
        })
      })
    }, (error) => {
      handle.emit('error', error)
      handle.emit('close', -1, null)
    })

    return handle
  }

  /**
   * 上传并回读校验：脚本交付用。
   * 目录建在远端家目录下；写完逐个读回算 SHA-256，交给调用方比对——
   * 「上传成功」不等于「落盘正确」，所以校验在读回侧做。
   */
  async function upload(target, { directory, files }) {
    const credentials = { ...parseTarget(target), port: 22 }
    const client = await connection(credentials)
    const sftp = await new Promise((resolve, reject) => {
      client.sftp((error, session) => (error ? reject(error) : resolve(session)))
    })
    try {
      const home = await new Promise((resolve, reject) => {
        sftp.realpath('.', (error, path) => (error ? reject(error) : resolve(path)))
      })
      const base = `${home}/${directory}`
      await new Promise((resolve, reject) => {
        sftp.mkdir(base, (error) => {
          // 已存在（code 4）视为成功：重复交付同一目录时不该失败。
          if (error === null || error === undefined || error.code === 4) resolve()
          else reject(error)
        })
      })
      const verified = []
      for (const file of files) {
        const remote = `${base}/${file.name}`
        await new Promise((resolve, reject) => {
          sftp.writeFile(remote, file.body, (error) => (error ? reject(error) : resolve()))
        })
        const readBack = await new Promise((resolve, reject) => {
          sftp.readFile(remote, (error, data) => (error ? reject(error) : resolve(data)))
        })
        verified.push({
          name: file.name,
          sha256: createHash('sha256').update(readBack).digest('hex'),
          bytes: readBack.length,
        })
      }
      return { destination: base, files: verified }
    } finally {
      try {
        sftp.end()
      } catch {
        // 会话可能已关闭
      }
    }
  }

  /** 后端接口：与 sshCliBackend 同形的三个能力。 */
  async function run(target, command, { timeout = DEFAULT_TIMEOUT_MS, signal } = {}) {
    const parsed = parseTarget(target)
    const credentials = { ...parsed, port: 22 }
    const client = await connection(credentials)
    return execOn(client, commandLine(command), { timeoutMs: timeout, signal })
  }

  /** 关闭全部连接（测试与插件卸载时用）。 */
  function dispose() {
    for (const entry of connections.values()) {
      try {
        entry.client?.end()
      } catch {
        // 已断开，忽略。
      }
    }
    connections.clear()
  }

  // 空闲连接回收：定时器不阻塞进程退出。
  const sweeper = setInterval(() => {
    const now = Date.now()
    for (const [key, entry] of connections) {
      if (now - entry.lastUsed < idleTtl) continue
      try {
        entry.client?.end()
      } catch {
        // 忽略
      }
      connections.delete(key)
    }
  }, Math.min(idleTtl, 60_000))
  sweeper.unref?.()

  return { kind: 'ssh2', run, stream, upload, dispose, stats: () => ({ connections: connections.size }) }
}
