/**
 * Winch —— vLLM-Ascend 部署助手（DSH bundle 的 Host 半）。
 *
 * 当前里程碑：M0。已注册两个工具：
 *   - `machine`：登记 / 列出 / 移除机器，凭据走 DSH 的 credentials；
 *   - `winch_doctor`：自检插件与依赖服务是否就位。
 *
 * 仍未实现：环境体检、资产准备、文档检索、方案渲染、启动与监控。
 */

import { renderTable, parseAddInput, toPublic, normalizeId } from './host/machines.js'
import { createState, dropSecret, saveSecret } from './host/state.js'

/** 插件标识，与 package.json 的 name 保持一致。 */
const PLUGIN = '@local/winch'

/** 与 package.json 的 version 保持一致；自检输出里用它判断加载的是哪一份。 */
const VERSION = '0.2.0'

/** 后续里程碑依赖的服务；`machine` 需要前两个在激活时就位。 */
export const inject = ['tools', 'storageDomain', 'credentials']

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
 * 注册插件的工具。
 * @param {object} ctx 插件上下文的服务视图。
 */
export function apply(ctx) {
  const state = createState(ctx)
  // 域是惰性打开的，卸载时把已打开的那个关掉即可。
  ctx.effect(() => () => { void state.close() })

  ctx.tools.register({
    name: 'winch_doctor',
    description:
      '检查 Winch 在当前 profile 中的就绪状态：插件版本、bundle 位置、后续能力所依赖的 DSH 服务是否可用。排障或首次使用时先调用它。',
    parameters: {
      type: 'object',
      properties: {},
    },
    output: {
      schema: DOCTOR_OUTPUT,
      render: renderDoctor,
    },
    async execute() {
      const capabilities = OPTIONAL_SERVICES.map((service) => ({
        name: service.name,
        present: ctx.get(service.name) !== undefined,
        purpose: service.purpose,
      }))
      return {
        version: VERSION,
        bundle: import.meta.url,
        capabilities,
      }
    },
  })

  ctx.tools.register({
    name: 'machine',
    description:
      '登记、列出或移除部署目标机器。登记后机器会持久保存在当前 profile，重启 DSH 不会丢失。密码或私钥只写入凭据存储，不会出现在任何返回值里。',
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
        host: {
          type: 'string',
          description: 'add 必填。IP 或主机名，不接受空串与以连字符开头的值。',
        },
        user: {
          type: 'string',
          description: 'add 必填。SSH 登录用户，例如 root。',
        },
        port: {
          type: 'number',
          description: 'add 可选。SSH 端口，默认 22。',
        },
        label: {
          type: 'string',
          description: 'add 可选。人类可读的备注，例如「A3 节点1」。',
        },
        password: {
          type: 'string',
          description: 'add 可选。与 privateKey 二选一，且必须提供一个。',
        },
        privateKey: {
          type: 'string',
          description: 'add 可选。OpenSSH 私钥全文，含 BEGIN/END 行。与 password 二选一。',
        },
      },
      required: ['action'],
    },
    output: {
      schema: MACHINE_OUTPUT,
      render: renderMachine,
    },
    async execute(args) {
      const table = await state.table()

      if (args.action === 'list') {
        const machines = [...table.entries()]
          .map(([, record]) => toPublic(record))
          .sort((left, right) => left.id.localeCompare(right.id))
        return {
          action: 'list',
          message: machines.length === 0 ? '还没有登记机器。' : `共 ${machines.length} 台。`,
          machines,
        }
      }

      if (args.action === 'add') {
        const { record, secret } = parseAddInput(args, Date.now())
        const existing = table.get(record.id)
        if (existing !== undefined) {
          // 覆盖时保留首次登记时间，让「这台机器是什么时候进来的」仍然可查。
          record.addedAt = existing.addedAt
        }
        await saveSecret(ctx, record.id, secret)
        try {
          await table.put(record.id, record)
        } catch (error) {
          // 域写失败就不要留下无主的凭据记录。
          await dropSecret(ctx, record.id).catch(() => {})
          throw error
        }
        return {
          action: 'add',
          message: `${existing === undefined ? '已登记' : '已更新'} ${record.user}@${record.host}:${record.port}（id: ${record.id}）。`,
        }
      }

      if (args.action === 'drop') {
        if (args.id === undefined) throw new Error('drop 需要 id')
        const id = normalizeId(args.id)
        const existed = await table.delete(id)
        await dropSecret(ctx, id)
        return {
          action: 'drop',
          message: existed ? `已移除 ${id} 及其凭据。` : `${id} 不在清单里，无需移除。`,
        }
      }

      throw new Error(`不支持的 action: ${String(args.action)}`)
    },
  })

  ctx.logger?.debug?.(`[${PLUGIN}] ready v${VERSION}`)
}
