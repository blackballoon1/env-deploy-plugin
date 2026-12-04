import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * 远端执行的唯一入口。
 *
 * 插件里所有「在目标机器上跑一条命令」都走 runOn()，不要再各自 spawn('ssh')：
 * 认证方式、超时、参数加固集中在这里，将来换后端（例如 Linux 上的 @deepseek-ai/dsh-ssh）
 * 只需要实现一个 run(target, command, options)，调用方不用改。
 *
 * 当前后端：本机 OpenSSH 命令行。
 *   - 有密钥/agent → BatchMode=yes，直接登录；
 *   - 只有口令 → ~/.dsh-deploy 的 askpass 助手，口令只经环境变量传递，不进 argv。
 */

const targetPattern = /^(?:[a-zA-Z0-9_][\w.-]*@)?[a-zA-Z0-9][\w.-]*$/
const MAX_OUTPUT = 512 * 1024

export function validateTarget(target) {
  if (typeof target !== 'string' || target.length > 253 || !targetPattern.test(target)) {
    throw new Error('请提供有效的 SSH 别名或 user@host。')
  }
  return target
}

// 本机凭据目录：口令文件与环境无关，助手脚本只读同目录内的口令文件。
export const credentialsDir = () => {
  const home = process.env.USERPROFILE || process.env.HOME || homedir()
  return home ? join(home, '.dsh-deploy') : null
}
export const passwordFile = () => {
  const dir = credentialsDir()
  return dir ? join(dir, 'ssh-password') : null
}
export const askpassHelper = () => {
  const dir = credentialsDir()
  if (!dir) return null
  return join(dir, process.platform === 'win32' ? 'askpass.cmd' : 'askpass.sh')
}
/** 口令登录只在「口令文件与助手脚本都存在」时启用；否则退回密钥登录。 */
export function detectAskpass() {
  const password = passwordFile()
  const helper = askpassHelper()
  if (!password || !helper || !existsSync(password) || !existsSync(helper)) return null
  return { helper }
}

/** 构造 ssh 参数；口令模式下必须放开 BatchMode，但口令本身永远不出现在参数里。 */
export function sshArgs(target, command, askpass) {
  const base = ['-T', '-oStrictHostKeyChecking=yes', '-oConnectTimeout=8', '-oServerAliveInterval=5',
    '-oServerAliveCountMax=2', '-oForwardAgent=no', '-oClearAllForwardings=yes']
  const auth = askpass
    ? ['-oBatchMode=no', '-oPubkeyAuthentication=no', '-oPreferredAuthentications=password,keyboard-interactive',
      '-oNumberOfPasswordPrompts=1']
    : ['-oBatchMode=yes']
  return [...base, ...auth, '--', target, ...command]
}

export function sshEnv(askpass) {
  if (!askpass) return process.env
  return { ...process.env, SSH_ASKPASS: askpass.helper, SSH_ASKPASS_REQUIRE: 'force', DISPLAY: 'none' }
}

function sshError(code, stderr) {
  const detail = stderr.trim().split('\n').slice(-3).join(' ').slice(0, 300)
  if (/host key verification failed/i.test(stderr)) {
    return new Error('SSH 主机密钥未被信任；请先在 DSH 运行账号的 known_hosts 中登记该主机。')
  }
  if (/permission denied/i.test(stderr)) {
    return new Error(`SSH 登录失败（退出码 ${code}）：该连接不接受口令，需为该账号配置密钥或 SSH agent。${detail ? ` ${detail}` : ''}`)
  }
  if (/could not resolve|name or service not known/i.test(stderr)) {
    return new Error('SSH 目标无法解析，请检查别名或主机名。')
  }
  if (/command not found|No such file/i.test(stderr)) {
    return new Error('远端找不到 npu-smi，请确认 Ascend 驱动与工具已安装。')
  }
  return new Error(`SSH 采集失败（退出码 ${code}）${detail ? `：${detail}` : ''}`)
}

/** POSIX 单词转义：整段单引号，内部单引号写成 '\''。 */
function shellWord(value) {
  return `'${String(value).replaceAll("'", `'\\''`)}'`
}

/**
 * 后端接口（三个能力，调用方只认能力、不认传输）：
 *   run(target, command, { timeout, askpass, signal }) → 远端 stdout
 *   stream(target, command, { askpass }) → 与 child_process 同形的句柄（stdout/stderr/on/kill）
 *   upload(target, { directory, files }, { askpass }) → { destination, files: [{ name, sha256 }] }
 *
 * 日志跟读用 stream，脚本交付用 upload，其余一律用 run。
 */
export function sshCliBackend({ run = spawn } = {}) {
  async function runRemote(target, command, { timeout = 25000, askpass = detectAskpass() } = {}) {
    return new Promise((resolve, reject) => {
      // 口令模式必须给 stdin 一个管道并立即关闭：用 'ignore' 时 ssh 会一直等口令而挂死。
      const stdio = askpass ? ['pipe', 'pipe', 'pipe'] : ['ignore', 'pipe', 'pipe']
      const child = run('ssh', sshArgs(target, command, askpass), { stdio, env: sshEnv(askpass) })
      if (askpass) child.stdin.end()
      let stdout = ''
      let stderr = ''
      let settled = false
      const finish = (error, value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (error) reject(error)
        else resolve(value)
      }
      const timer = setTimeout(() => {
        child.kill()
        finish(new Error(`采集超时（${Math.round(timeout / 1000)} 秒无响应）。`))
      }, timeout)
      child.stdout.on('data', (chunk) => {
        if (stdout.length < MAX_OUTPUT) stdout += chunk
      })
      child.stderr.on('data', (chunk) => {
        if (stderr.length < 4096) stderr += chunk
      })
      child.once('error', (error) => finish(new Error(`无法启动 ssh：${error.message}`)))
      child.once('close', (code) => {
        if (code === 0) finish(null, stdout)
        else finish(sshError(code, stderr))
      })
    })
  }

  return {
    kind: 'ssh-cli',
    run: runRemote,

    /**
     * 流式执行：日志跟读这类长任务用。
     * 返回与 child_process 同形的句柄，调用方按 stdout/stderr/on/kill 使用即可。
     */
    stream(target, command, { askpass = detectAskpass() } = {}) {
      const stdio = askpass ? ['pipe', 'pipe', 'pipe'] : ['ignore', 'pipe', 'pipe']
      const child = run('ssh', sshArgs(target, command, askpass), { stdio, env: sshEnv(askpass) })
      if (askpass) child.stdin.end()
      return child
    },

    /**
     * 上传并回读校验。命令行后端用 base64 直写，避免再依赖 sftp 客户端；
     * 单文件上限 96 KB（部署脚本足够），超出时提示改用 ssh2 后端。
     */
    async upload(target, { directory, files }, { askpass = detectAskpass() } = {}) {
      const tooLarge = files.find((file) => Buffer.byteLength(file.body) > 96 * 1024)
      if (tooLarge) {
        throw new Error(`命令行后端单文件上限 96 KB（${tooLarge.name} 超出），请安装 ssh2 依赖后使用 SFTP 通道。`)
      }
      const home = (await runRemote(target, ['sh', '-c', 'cd ~ && pwd'], { askpass })).trim()
      const base = `${home}/${directory}`
      await runRemote(target, ['mkdir', '-p', base], { askpass })
      const verified = []
      for (const file of files) {
        const encoded = Buffer.from(file.body, 'utf8').toString('base64')
        const remote = `${base}/${file.name}`
        const script = `printf %s ${shellWord(encoded)} | base64 -d > ${shellWord(remote)} && sha256sum ${shellWord(remote)} | cut -d' ' -f1`
        const digest = (await runRemote(target, ['sh', '-c', script], { askpass })).trim().split(/\s+/)[0]
        verified.push({ name: file.name, sha256: digest, bytes: Buffer.byteLength(file.body) })
      }
      return { destination: base, files: verified }
    },
  }
}

let backend = sshCliBackend()

/** 替换远端后端（例如 Linux 上基于 ctx.ssh 的实现）。返回原后端便于还原。 */
export function setRemoteBackend(next) {
  const previous = backend
  backend = next
  return previous
}
export const remoteBackend = () => backend

/** 所有远端命令的统一入口；后端在调用时解析，替换后立即生效。 */
export function runOn(target, command, options) {
  return backend.run(validateTarget(target), command, options)
}

/** 解析 `ssh -G <target>` 的生效配置（纯函数，便于测试）。 */
export function parseSshG(text) {
  const value = (key) => String(text).split('\n').map((line) => new RegExp(`^${key}\\s+(.+)$`).exec(line.trim())).find(Boolean)?.[1]?.trim()
  const port = Number(value('port'))
  return {
    hostname: value('hostname') ?? null,
    user: value('user') ?? null,
    port: Number.isInteger(port) && port > 0 ? port : 22,
  }
}

/**
 * 用本机 `ssh -G` 读出该目标实际会用的端口与身份——不建立连接，只解析配置。
 * 这样登记里显示的端口就是真正生效的那个（默认 22，可用 ~/.ssh/config 覆盖）。
 */
export function sshEffective(target, { run = spawn, resolve = parseSshG } = {}) {
  return new Promise((resolvePromise) => {
    const child = run('ssh', ['-G', validateTarget(target)], { stdio: ['ignore', 'pipe', 'ignore'] })
    let out = ''
    child.stdout?.on('data', (chunk) => { out += chunk })
    child.once('error', () => resolvePromise({ port: 22, hostname: null, user: null }))
    child.once('close', () => resolvePromise(out ? resolve(out) : { port: 22, hostname: null, user: null }))
  })
}

/** 从 `ip -o -4 route get ...` 输出里取出口网卡（纯函数）。 */
export function parseRouteDev(text) {
  return /(?:^|\s)dev\s+(\S+)/.exec(String(text))?.[1] ?? null
}