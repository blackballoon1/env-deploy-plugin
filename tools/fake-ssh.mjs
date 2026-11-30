/**
 * 本地假 SSH 服务器：给 Winch 一个"能连上"的真实 SSH 目标。
 *
 * 为什么需要它：插件里所有远端逻辑（体检、资产、启动）都只有一条 SSH 通道，
 * 没有目标机器时只能拿假执行器测——而假执行器验证不了 ssh2 的协商、认证、
 * 通道与超时行为。这个进程在本机监听一个端口，用固定的账号密码接受登录，
 * 对常见命令返回**接近真机形态**的输出。
 *
 * 它明确是假的：不是模拟器，不执行任何真实命令，只按命令匹配回放文本。
 *
 * 用法：
 *   node tools/fake-ssh.mjs --port 2222 --user root --password winch
 * 然后用 `machine` 登记 127.0.0.1:2222 / root / 密码 winch。
 */

import { generateKeyPairSync } from 'node:crypto'
// ssh2 是 CommonJS 包：具名导入不稳定，统一走默认导出再解构。
import ssh2 from 'ssh2'

const { Server } = ssh2

/**
 * 解析命令行参数。
 * @returns {{ port: number, user: string, password: string }}
 */
function parseArgs() {
  const args = process.argv.slice(2)
  const read = (name, fallback) => {
    const index = args.indexOf(`--${name}`)
    return index === -1 ? fallback : args[index + 1]
  }
  return {
    port: Number(read('port', '2222')),
    user: read('user', 'root'),
    password: read('password', 'winch'),
  }
}

/** 一台"健康的 A3 机器"会怎么回答这些命令。 */
const RESPONSES = [
  {
    match: /cat \/etc\/os-release/,
    stdout: 'NAME="openEuler"\nVERSION="22.03 (LTS-SP3)"\nPRETTY_NAME="openEuler 22.03 (LTS-SP3)"\nVERSION_ID="22.03"\n',
  },
  { match: /uname -r/, stdout: '5.10.0-136.12.0.86.oe2203sp3.aarch64\n' },
  { match: /davinci/, stdout: '16\n' },
  {
    match: /npu-smi info/,
    stdout: [
      '+------------------------------------------------------------------------------------------------+',
      '| npu-smi 25.0.rc2                 Version: 25.0.rc2                                             |',
      '+-------------------+-----------------+------------------------------------------------------+',
      '| NPU     Name      | Health          | Power(W)     Temp(C)           Hugepages-Usage(page) |',
      '| Chip              | Bus-Id          | AICore(%)    Memory-Usage(MB)  HBM-Usage(MB)        |',
      '+===================+=================+======================================================+',
      '| 0       910B3     | OK              | 92.3         38                0    / 0             |',
      '| 0                 | 0000:C1:00.0    | 0            0    / 0          1234 / 65536          |',
      '+===================+=================+======================================================+',
      '| Driver Version: 25.0.rc2       | Firmware Version: 7.1.0.5.220                        |',
      '+================================================================================================+',
    ].join('\n'),
  },
  { match: /docker --version/, stdout: 'Docker version 24.0.7, build afdd53b\n' },
  {
    match: /docker info --format/,
    stdout: '{"runc":"/usr/bin/runc","ascend":"/usr/local/Ascend/Ascend-Docker-Runtime/ascend-docker-runtime"}\n',
  },
  { match: /test -w/, stdout: 'yes\n' },
  {
    match: /df -P/,
    stdout: [
      'Filesystem     1024-blocks      Used Available Capacity Mounted on',
      '/dev/nvme0n1p3   3295515640 419430400 2876085240      13% /data/models',
    ].join('\n'),
  },
  { match: /curl .*quay\.io/, stdout: '200' },
  { match: /curl .*modelscope/, stdout: '200' },
]

/**
 * 按命令回放输出。镜像相关命令带一点状态：pull 过的镜像 inspect 会回 yes，
 * 这样"已存在就跳过"这条分支也能被真实调用覆盖。
 * @param {string} command 客户端下发的命令。
 * @param {{ images: Set<string> }} state 假环境状态。
 * @returns {{ stdout: string, stderr: string, code: number }}
 */
function respond(command, state) {
  const plain = String(command).trim()

  if (/^docker image inspect /.test(plain)) {
    // 命令里可能先出现 --format '{{.Id}}'，所以取**看起来像镜像**的那个引号片段。
    const quoted = [...plain.matchAll(/'([^']+)'/g)].map((match) => match[1])
    const image = quoted.find((token) => token.includes('/') || token.includes(':')) ?? quoted[0] ?? ''
    // 预检用 --format '{{.Id}}' 取 ID；取不到就回 missing。
    if (plain.includes('--format')) {
      return { stdout: state.images.has(image) ? 'sha256:0000fakeimageiddddd\n' : 'missing\n', stderr: '', code: 0 }
    }
    return { stdout: state.images.has(image) ? 'yes\n' : 'no\n', stderr: '', code: 0 }
  }

  if (/test -d /.test(plain)) return { stdout: 'yes\n', stderr: '', code: 0 }
  if (/ss -ltn/.test(plain)) return { stdout: 'free\n', stderr: '', code: 0 }
  if (/^ping /.test(plain)) return { stdout: 'ok\n', stderr: '', code: 0 }

  if (/^docker pull /.test(plain)) {
    const image = plain.match(/'([^']+)'/)?.[1] ?? plain.split(/\s+/).pop()
    state.images.add(image)
    return {
      stdout: [
        `${image}: Pulling from ascend/vllm-ascend`,
        'a1b2c3d4e5f6: Pulling fs layer',
        'a1b2c3d4e5f6: Downloading 45%',
        'b2c3d4e5f6a1: Pulling fs layer',
        'a1b2c3d4e5f6: Download complete',
        'Status: Downloaded newer image',
        '',
      ].join('\n'),
      stderr: '',
      code: 0,
    }
  }

  if (/docker images --format/.test(plain)) return { stdout: '12.4GB\n', stderr: '', code: 0 }
  if (/du -sb/.test(plain)) return { stdout: '132456789012\n', stderr: '', code: 0 }

  for (const entry of RESPONSES) {
    if (entry.match.test(plain)) return { stdout: entry.stdout, stderr: '', code: 0 }
  }
  // 未知命令一律空输出 + 0：不假装成功，但也不让脚本卡住。
  return { stdout: '', stderr: '', code: 0 }
}

const { port, user, password } = parseArgs()
const state = { images: new Set() }
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const hostKey = privateKey.export({ type: 'pkcs1', format: 'pem' })

const server = new Server({ hostKeys: [hostKey] }, (client) => {
  client.on('authentication', (context) => {
    if (context.method === 'password' && context.username === user && context.password === password) {
      context.accept()
      return
    }
    context.reject(['password'])
  })

  client.on('ready', () => {
    client.on('session', (accept) => {
      const session = accept()
      session.on('exec', (acceptExec, _rejectExec, info) => {
        const stream = acceptExec()
        const result = respond(info.command, state)
        if (result.stdout.length > 0) stream.write(result.stdout)
        if (result.stderr.length > 0) stream.stderr.write(result.stderr)
        stream.exit(result.code)
        stream.end()
      })
      // 只读目标用不到 SFTP；接受后立即关闭，避免客户端挂住。
      session.on('sftp', (accept) => {
        const sftp = accept()
        sftp.end()
      })
    })
  })
})

server.listen(port, '127.0.0.1', () => {
  console.log(`fake-ssh listening on 127.0.0.1:${port} (user=${user})`)
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0))
  })
}
