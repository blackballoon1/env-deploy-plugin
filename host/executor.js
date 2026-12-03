/**
 * 远端执行器：插件里**唯一**碰网络的一层。
 *
 * 契约（`Executor`）刻意做得窄，好让上层编排可以完全脱离真机测试：
 *   - `exec(command, options)` 执行一条命令，返回 {exitCode, stdout, stderr, truncated}
 *   - `upload(content, remotePath)` 写一个文件
 *   - `tail(remotePath, lines)` 读日志尾部
 *   - `exists(remotePath)` 判断路径是否存在
 *   - `dispose()` 断开连接
 *
 * 命令一律由调用方拼好，**参数必须过 `shellQuote`**；这里不做转义猜测。
 */

/** 单次执行允许保留的输出上限，超出即截断并标记，避免把几十 MB 日志读进内存。 */
export const MAX_OUTPUT_BYTES = 256 * 1024

/** 默认连接超时与命令超时。长任务（下载、启动）由调用方显式放大。 */
export const DEFAULT_CONNECT_TIMEOUT_MS = 15_000

/** 登记验证的短超时：比体检更快给反馈。 */
export const VERIFY_CONNECT_TIMEOUT_MS = 10_000
export const DEFAULT_COMMAND_TIMEOUT_MS = 30_000

/**
 * 把任意值转成安全的 POSIX shell 单词。
 *
 * 用单引号包住整段，内部单引号写成 `'\''`；这是唯一在 POSIX shell 里
 * 不依赖转义规则的稳妥做法。NUL 一律拒绝——它不可能出现在合法参数里。
 * @param {unknown} value 待转义的值。
 * @returns {string} 可直接拼进命令行的片段。
 */
export function shellQuote(value) {
  const text = String(value)
  if (text.includes('\u0000')) throw new Error('参数里不能含 NUL 字节')
  return `'${text.replaceAll("'", `'\\''`)}'`
}

/**
 * 按上限截断文本，并保留"被截断了"这个事实。
 * @param {string} text 原始文本。
 * @param {number} limit 上限字节数。
 * @returns {{ text: string, truncated: boolean }}
 */
export function capText(text, limit = MAX_OUTPUT_BYTES) {
  if (Buffer.byteLength(text, 'utf8') <= limit) return { text, truncated: false }
  const notice = `\n…（输出超过 ${limit} 字节，已截断）`
  return { text: Buffer.from(text, 'utf8').subarray(0, limit).toString('utf8') + notice, truncated: true }
}

/**
 * 规范化一次执行结果。
 * @param {{ code?: number | null, stdout?: string, stderr?: string }} raw ssh 通道给的结果。
 * @returns {{ exitCode: number, stdout: string, stderr: string, ok: boolean }}
 */
export function normalizeResult(raw) {
  const exitCode = typeof raw.code === 'number' ? raw.code : -1
  return {
    exitCode,
    stdout: raw.stdout ?? '',
    stderr: raw.stderr ?? '',
    ok: exitCode === 0,
  }
}

/**
 * 把 ssh 层的错误翻译成用户能据以行动的结论。
 *
 * 用户旅程的阶段 1 要求卡片直接说清"认证失败 / 超时 / 端口不通"，
 * 所以映射就放在这一层，不让上层各自猜。
 * @param {unknown} error ssh2 抛出的错误。
 * @returns {Error} 带中文结论与下一步建议的错误。
 */
export function describeConnectError(error) {
  const code = typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : ''
  const level = typeof error === 'object' && error !== null && 'level' in error ? String(error.level) : ''
  const message = error instanceof Error ? error.message : String(error)
  const hint = '可先用 `ssh -v <user>@<host>` 手动确认一次。'

  if (level === 'client-authentication' || /authentication methods failed/i.test(message)) {
    return new Error(`认证失败：用户名、密码或私钥不被接受。${hint}`, { cause: error })
  }
  if (code === 'ECONNREFUSED') {
    return new Error('端口不通：目标端口没有服务在监听，确认 sshd 在跑且端口正确。', { cause: error })
  }
  if (code === 'ETIMEDOUT' || /timed out/i.test(message)) {
    return new Error(`连接超时：网络不可达或防火墙拦截。${hint}`, { cause: error })
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return new Error('主机名解析失败：检查地址拼写或 DNS。', { cause: error })
  }
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') {
    return new Error('网络不可达：本机到目标地址没有路由。', { cause: error })
  }
  return new Error(`连接失败：${message}。${hint}`, { cause: error })
}

/**
 * 只验证"连得上、认证过"，不执行任何命令。
 *
 * 用户旅程阶段 1 要求登记立刻给连接结论（认证失败 / 超时 / 端口不通），
 * 并附一条**真实可复制**的 ssh -v。完整环境体检是 `machine_probe` 的事。
 * @param {object} options 同 createSshExecutor：host、port、user、auth，可带 connectTimeoutMs。
 * @returns {Promise<{ ok: boolean, detail: string, hint: string }>} ok=false 时 detail 是可行动结论，hint 是可复制的验证命令。
 */
export async function verifySshLogin(options) {
  try {
    const executor = await createSshExecutor({ ...options, connectTimeoutMs: options.connectTimeoutMs ?? VERIFY_CONNECT_TIMEOUT_MS })
    await executor.dispose()
    return { ok: true, detail: 'SSH 可连，认证通过。', hint: '' }
  } catch (error) {
    const port = options.port ?? 22
    const prefix = port === 22 ? '' : `-p ${port} `
    return {
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
      hint: `ssh -v ${prefix}${options.user}@${options.host}`,
    }
  }
}

/** 在给定毫秒后拒绝；用于没有原生超时的步骤（sftp、握手）。 */
function withTimeout(promise, timeoutMs, message) {
  let timer
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

/**
 * 建立一条 SSH 连接并返回执行器。
 * @param {object} options 连接参数。
 * @param {string} options.host 主机。
 * @param {number} [options.port] 端口，默认 22。
 * @param {string} options.user 登录用户。
 * @param {{ method: 'password' | 'privateKey', secret: string }} options.auth 认证方式与密钥。
 * @param {number} [options.connectTimeoutMs] 连接超时。
 * @returns {Promise<object>} 执行器。
 */
export async function createSshExecutor(options) {
  // 动态引入：未安装 ssh2 时插件仍能加载，只有真要连机器时才失败。
  // ssh2 是 CommonJS 包，具名导出是否可用取决于打包方式，所以两种形态都兼容。
  let ssh2
  try {
    const loaded = await import('ssh2')
    const Client = loaded.Client ?? loaded.default?.Client
    if (typeof Client !== 'function') throw new Error('ssh2 里没有 Client')
    ssh2 = { Client }
  } catch {
    throw new Error('缺少 ssh2 依赖：在本目录执行 `npm install --ignore-scripts --cache .npm-cache ssh2` 后重新安装插件')
  }

  const connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS
  const config = {
    host: options.host,
    port: options.port ?? 22,
    username: options.user,
    readyTimeout: connectTimeoutMs,
    keepaliveInterval: 15_000,
    keepaliveCountMax: 3,
    ...(options.auth.method === 'password'
      ? { password: options.auth.secret }
      : { privateKey: options.auth.secret }),
  }

  const client = await withTimeout(
    new Promise((resolve, reject) => {
      const connection = new ssh2.Client()
      let settled = false
      connection.once('ready', () => {
        settled = true
        resolve(connection)
      })
      connection.once('error', (error) => {
        if (settled) return
        settled = true
        reject(describeConnectError(error))
      })
      connection.once('close', () => {
        if (settled) return
        settled = true
        reject(describeConnectError(new Error('连接在处理前关闭')))
      })
      connection.connect(config)
    }),
    connectTimeoutMs + 1_000,
    `连接超时：${connectTimeoutMs} 毫秒内没有完成握手。`,
  )

  /** 一条命令一次通道；每次执行都自带超时与输出上限。 */
  function exec(command, execOptions = {}) {
    const timeoutMs = execOptions.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS
    const signal = execOptions.signal
    const onLine = execOptions.onLine
    return new Promise((resolve, reject) => {
      let settled = false
      const finish = (fn, value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener?.('abort', onAbort)
        fn(value)
      }
      const timer = setTimeout(
        () => finish(reject, new Error(`命令超时（${timeoutMs} 毫秒）：${command.slice(0, 120)}`)),
        timeoutMs,
      )
      const onAbort = () => finish(reject, new Error('命令被取消'))
      if (signal?.aborted) {
        onAbort()
        return
      }
      signal?.addEventListener?.('abort', onAbort, { once: true })

      client.exec(command, (error, channel) => {
        if (error) {
          finish(reject, new Error(`下达命令失败：${error.message}`, { cause: error }))
          return
        }
        let stdout = ''
        let stderr = ''
        let truncated = false
        // 行缓冲：长任务（docker pull、权重下载）要靠逐行回调报进度。
        let pending = ''
        const emitLines = (text, final) => {
          if (typeof onLine !== 'function') return
          pending += text
          const parts = pending.split('\n')
          if (!final) pending = parts.pop() ?? ''
          else pending = ''
          for (const part of parts) {
            const line = part.trimEnd()
            if (line.length > 0) {
              try {
                onLine(line)
              } catch {
                // 进度回调出错不能影响命令本身。
              }
            }
          }
        }
        channel.on('data', (chunk) => {
          const text = chunk.toString('utf8')
          emitLines(text, false)
          const capped = capText(stdout + text)
          stdout = capped.text
          truncated ||= capped.truncated
        })
        channel.stderr.on('data', (chunk) => {
          const text = chunk.toString('utf8')
          const capped = capText(stderr + text)
          stderr = capped.text
          truncated ||= capped.truncated
        })
        channel.once('close', (code) => {
          emitLines('', true)
          finish(resolve, { ...normalizeResult({ code, stdout, stderr }), truncated })
        })
        channel.once('error', (streamError) => {
          finish(reject, new Error(`命令输出通道出错：${streamError.message}`, { cause: streamError }))
        })
      })
    })
  }

  /** 用 SFTP 写一个远端文件（脚本上传走这里）。 */
  async function upload(content, remotePath) {
    const sftp = await withTimeout(
      new Promise((resolve, reject) => {
        client.sftp((error, session) => (error ? reject(error) : resolve(session)))
      }),
      DEFAULT_CONNECT_TIMEOUT_MS,
      '无法打开 SFTP 会话',
    )
    await new Promise((resolve, reject) => {
      sftp.writeFile(remotePath, content, (error) => (error ? reject(error) : resolve()))
    })
    await new Promise((resolve) => sftp.end(resolve))
  }

  /** 读远端文件末尾若干行；文件不存在时返回空串而不是抛错。 */
  async function tail(remotePath, lines = 100) {
    const result = await exec(`tail -n ${Number(lines)} -- ${shellQuote(remotePath)} 2>/dev/null || true`)
    return result.stdout
  }

  /** 判断远端路径是否存在（文件或目录）。 */
  async function exists(remotePath) {
    const result = await exec(`test -e ${shellQuote(remotePath)} && echo yes || echo no`)
    return result.stdout.trim() === 'yes'
  }

  /** 断开连接；重复调用是安全的。 */
  function dispose() {
    return new Promise((resolve) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        resolve()
      }
      client.once('close', finish)
      client.end()
      setTimeout(finish, 2_000).unref?.()
    })
  }

  return { host: options.host, port: options.port ?? 22, exec, upload, tail, exists, dispose }
}
