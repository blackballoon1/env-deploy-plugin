/**
 * 假执行器：让编排逻辑（并发、重试、分组、接管）不需要真机就能测。
 *
 * 用法：
 *   const fake = createFakeExecutor({ handle: (command) => ({ stdout: 'x' }) })
 *   await fake.exec('npu-smi info')
 *   fake.commands   // ['npu-smi info']
 *
 * `handle` 返回 Error 表示这一步失败（用于测错误分支）；
 * 返回 {exitCode, stdout, stderr} 表示命令结果，缺省视为 0。
 */

/**
 * 造一个假执行器。
 * @param {object} [options] 选项。
 * @param {(command: string, options?: object) => (object | Error | Promise<object | Error>) | undefined} [options.handle]
 *   按命令返回结果的钩子。
 * @param {Record<string, string>} [options.files] 远端文件初值，供 `tail` 读取。
 * @param {(content: string, remotePath: string) => (void | Error)} [options.onUpload] 上传时的钩子。
 */
export function createFakeExecutor(options = {}) {
  const files = new Map(Object.entries(options.files ?? {}))
  const calls = []
  const uploads = []
  const counters = { disposed: 0 }

  async function exec(command, execOptions = {}) {
    calls.push({ command, options: execOptions })
    const produced = options.handle === undefined ? undefined : await options.handle(command, execOptions)
    if (produced instanceof Error) throw produced
    const exitCode = produced?.exitCode ?? 0
    return {
      exitCode,
      stdout: produced?.stdout ?? '',
      stderr: produced?.stderr ?? '',
      ok: exitCode === 0,
      truncated: false,
    }
  }

  async function upload(content, remotePath) {
    uploads.push({ content, remotePath })
    const failure = options.onUpload?.(content, remotePath)
    if (failure instanceof Error) throw failure
    files.set(remotePath, content)
  }

  async function tail(remotePath, lines = 100) {
    const content = files.get(remotePath)
    if (content === undefined) return ''
    const all = content.split('\n')
    return all.slice(Math.max(0, all.length - lines)).join('\n')
  }

  async function exists(remotePath) {
    return files.has(remotePath)
  }

  async function dispose() {
    counters.disposed += 1
  }

  return {
    host: options.host ?? 'fake.example',
    port: options.port ?? 22,
    exec,
    upload,
    tail,
    exists,
    dispose,
    /** 执行过的命令，按顺序。 */
    commands: () => calls.map((call) => call.command),
    /** 完整调用记录，含每次的 options。 */
    calls,
    /** 上传记录。 */
    uploads,
    /** 观察 dispose 次数，用来断言"连接被关掉了"。 */
    counters,
    /** 读当前假文件内容。 */
    file: (remotePath) => files.get(remotePath),
  }
}
