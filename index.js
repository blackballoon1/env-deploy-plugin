/**
 * Winch —— vLLM-Ascend 部署助手（DSH bundle 的 Host 半）。
 *
 * 当前里程碑：M0。已注册三个面：
 *   - `machine` 工具：agent 登记 / 列出 / 移除机器；
 *   - `winch_doctor` 工具：自检插件与依赖服务；
 *   - `GET|POST /winch/api/machines`：设置页 UI 用的同源路由。
 *
 * 工具与路由共用 `host/machines-ops.js` 里的同一套操作，避免两套逻辑漂移。
 */

import { readBody, createMachinesApi } from './host/api.js'
import { createSshExecutor } from './host/executor.js'
import { renderTable } from './host/machines.js'
import { createMachineOps } from './host/machines-ops.js'
import { renderFindings, runProbe, summarize } from './host/probe.js'
import { createState, readSecret } from './host/state.js'

/** 插件标识，与 package.json 的 name 保持一致。 */
const PLUGIN = '@local/winch'

/** 与 package.json 的 version 保持一致；自检输出里用它判断加载的是哪一份。 */
const VERSION = '0.4.0'

/** 设置页 UI 使用的同源路由。 */
export const API_PATH = '/winch/api/machines'

/** `machine` 与路由都依赖存储与凭据；UI 还要 webServer 才能挂路由。 */
export const inject = ['tools', 'storageDomain', 'credentials', 'webServer']

/** 自检要探测的可选服务。缺失不算错误，只是对应能力暂不可用。 */
const OPTIONAL_SERVICES = [
  { name: 'storageDomain', purpose: '部署记录、机器清单、资产的持久化' },
  { name: 'credentials', purpose: 'SSH 密码与私钥的存储' },
  { name: 'jobs', purpose: '镜像/权重下载与服务启动等长任务' },
  { name: 'skills', purpose: '随插件安装的部署 skill' },
  { name: 'subprocess', purpose: '本地进程（当前不使用）' },
]

const DOCTOR_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    version: { type: 'string' },
    bundle: { type: 'string' },
    capabilities: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string' },
          present: { type: 'boolean' },
          purpose: { type: 'string' },
        },
        required: ['name', 'present', 'purpose'],
      },
    },
  },
  required: ['version', 'bundle', 'capabilities'],
}

/** `machine` 的对外机器视图。刻意不含任何密钥字段。 */
const MACHINE_VIEW = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string' },
    host: { type: 'string' },
    user: { type: 'string' },
    port: { type: 'number' },
    label: { type: 'string' },
    authMethod: { type: 'string' },
    addedAt: { type: 'number' },
  },
  required: ['id', 'host', 'user', 'port', 'label', 'authMethod', 'addedAt'],
}

const MACHINE_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    action: { type: 'string' },
    message: { type: 'string' },
    machines: { type: 'array', items: MACHINE_VIEW },
  },
  required: ['action', 'message'],
}

/** 体检结论的对外形状。 */
const PROBE_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string' },
    target: { type: 'string' },
    verdict: { type: 'string' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string' },
          label: { type: 'string' },
          status: { type: 'string' },
          detail: { type: 'string' },
        },
        required: ['id', 'label', 'status', 'detail'],
      },
    },
  },
  required: ['id', 'target', 'verdict', 'findings'],
}

/** 自检结果渲染成模型可见的 Markdown 表。 */
function renderDoctor(_args, value) {
  const rows = value.capabilities
    .map((capability) => `| ${capability.name} | ${capability.present ? '✅' : '❌'} | ${capability.purpose} |`)
    .join('\n')
  const missing = value.capabilities.filter((capability) => !capability.present).map((capability) => capability.name)
  const footer = missing.length === 0
    ? '依赖服务齐全，可以继续后续里程碑。'
    : `缺少服务：${missing.join('、')}。对应能力在补齐前不可用。`
  return [{
    type: 'text',
    text: [
      `Winch ${value.version} 自检`,
      '',
      '| 服务 | 状态 | 用途 |',
      '|---|---|---|',
      rows,
      '',
      footer,
      `bundle: ${value.bundle}`,
    ].join('\n'),
  }]
}

/** `machine` 结果渲染：一句话结论，列出时附机器表。 */
function renderMachine(_args, value) {
  const parts = [value.message]
  if (value.machines !== undefined) {
    parts.push('', renderTable(value.machines))
  }
  return [{ type: 'text', text: parts.join('\n') }]
}

/**
 * 注册插件的能力。
 * @param {object} ctx 插件上下文的服务视图。
 */
export function apply(ctx) {
  const state = createState(ctx)
  const ops = createMachineOps(ctx, state)
  ctx.effect(() => () => { void state.close() })

  // 设置页的数据通道：同源 HTTP 路由。UI 不经过会话，也不需要 Typert 代码生成。
  const api = createMachinesApi(ops)
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: API_PATH,
    handler: async (req, res) => {
      let body = ''
      if (req.method === 'POST') {
        try {
          body = await readBody(req)
        } catch (error) {
          res.statusCode = 413
          res.setHeader('content-type', 'application/json; charset=utf-8')
          res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }))
          return
        }
      }
      const result = await api({ method: req.method, headers: req.headers, body })
      res.statusCode = result.status
      res.setHeader('content-type', 'application/json; charset=utf-8')
      res.setHeader('cache-control', 'no-store')
      res.end(JSON.stringify(result.json))
    },
  }))

  ctx.tools.register({
    name: 'winch_doctor',
    description:
      '检查 Winch 在当前 profile 中的就绪状态：插件版本、bundle 位置、后续能力所依赖的 DSH 服务是否可用。排障或首次使用时先调用它。',
    parameters: { type: 'object', properties: {} },
    output: { schema: DOCTOR_OUTPUT, render: renderDoctor },
    async execute() {
      const capabilities = OPTIONAL_SERVICES.map((service) => ({
        name: service.name,
        present: ctx.get(service.name) !== undefined,
        purpose: service.purpose,
      }))
      return { version: VERSION, bundle: import.meta.url, capabilities }
    },
  })

  ctx.tools.register({
    name: 'machine',
    description:
      '登记、列出或移除部署目标机器。登记后机器会持久保存在当前 profile，重启 DSH 不会丢失。密码或私钥只写入凭据存储，不会出现在任何返回值里。与设置页的 Winch 机器管理页共享同一份数据。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['add', 'list', 'drop'],
          description: 'add 登记或更新一台机器；list 列出全部；drop 移除一台及其凭据。',
        },
        id: {
          type: 'string',
          description: 'add 与 drop 用。省略时由 host 与 port 推导（形如 m-10-0-0-5-22），重复登记同一台机器会覆盖。',
        },
        host: { type: 'string', description: 'add 必填。IP 或主机名，不接受空串与以连字符开头的值。' },
        user: { type: 'string', description: 'add 必填。SSH 登录用户，例如 root。' },
        port: { type: 'number', description: 'add 可选。SSH 端口，默认 22。' },
        label: { type: 'string', description: 'add 可选。人类可读的备注，例如「A3 节点1」。' },
        password: { type: 'string', description: 'add 可选。与 privateKey 二选一，且必须提供一个。' },
        privateKey: {
          type: 'string',
          description: 'add 可选。OpenSSH 私钥全文，含 BEGIN/END 行。与 password 二选一。',
        },
      },
      required: ['action'],
    },
    output: { schema: MACHINE_OUTPUT, render: renderMachine },
    async execute(args) {
      if (args.action === 'list') {
        const machines = await ops.list()
        return {
          action: 'list',
          message: machines.length === 0 ? '还没有登记机器。' : `共 ${machines.length} 台。`,
          machines,
        }
      }
      if (args.action === 'add') {
        const { created, machine } = await ops.add(args)
        return {
          action: 'add',
          message: `${created ? '已登记' : '已更新'} ${machine.user}@${machine.host}:${machine.port}（id: ${machine.id}）。`,
        }
      }
      if (args.action === 'drop') {
        if (args.id === undefined) throw new Error('drop 需要 id')
        const { existed, id } = await ops.drop(args.id)
        return {
          action: 'drop',
          message: existed ? `已移除 ${id} 及其凭据。` : `${id} 不在清单里，无需移除。`,
        }
      }
      throw new Error(`不支持的 action: ${String(args.action)}`)
    },
  })

  ctx.tools.register({
    name: 'machine_probe',
    description:
      '对一个已登记的机器做环境体检：系统内核、NPU 可见性、Docker 与 Ascend 运行时、存储路径可写性与剩余空间、出网。红项（❌）表示不能继续部署。只读，不修改目标机器。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        id: { type: 'string', description: '机器 id，先用 machine list 查。' },
        storage_path: {
          type: 'string',
          description: '要检查的权重存储路径，默认 /。共享盘模式下应是挂载后的路径。',
        },
        min_avail_gb: {
          type: 'number',
          description: '剩余空间下限（GB），低于它判红项。默认 100。',
        },
      },
      required: ['id'],
    },
    output: {
      schema: PROBE_OUTPUT,
      render: (_args, value) => [{ type: 'text', text: renderFindings(value.target, value.findings) }],
    },
    async execute(args) {
      if (args.id === undefined) throw new Error('需要 id')
      const machine = await ops.get(args.id)
      if (machine === undefined) {
        throw new Error(`没有 id 为 ${args.id} 的机器，先用 machine list 看清单`)
      }
      const secret = await readSecret(ctx, machine.id)
      if (secret === undefined) {
        throw new Error(`${machine.id} 没有可用凭据，请用 machine add 重新登记一次`)
      }

      const executor = await createSshExecutor({
        host: machine.host,
        port: machine.port,
        user: machine.user,
        auth: secret,
      })
      try {
        const findings = await runProbe(executor, {
          storagePath: args.storage_path,
          minAvailGb: args.min_avail_gb,
        })
        return {
          id: machine.id,
          target: `${machine.user}@${machine.host}:${machine.port}`,
          verdict: summarize(findings).verdict,
          findings,
        }
      } finally {
        await executor.dispose().catch(() => {})
      }
    },
  })

  ctx.logger?.debug?.(`[${PLUGIN}] ready v${VERSION}`)
}
