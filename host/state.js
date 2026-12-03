/**
 * 持久化层：`winch` 域（`storageDomain`）+ 凭据记录（`credentials`）。
 *
 * 两条边界：
 *   - 机器清单落在 `storageDomain`，随 DSH 的存储目录走，插件不自造状态目录。
 *   - 密码/私钥只进 `credentials` 的 grant 记录，**永远不写进域记录**，
 *     也不进工具返回值——域记录里只有 `authMethod` 这个标签。
 */

import { recordSchema, requirePort, requireString, requireTimestamp, rejectUnknownKeys } from './schema.js'

/** 域定义版本。字段或语义变化时递增，并配 `compatibleVersions`。 */
export const DOMAIN_VERSION = 1

/** 凭据记录的 scope；与插件在 profile 里的行 id 一致。 */
const CREDENTIAL_SCOPE = 'winch'

/** 机器记录的字段白名单，与 `parseAddInput` 产出的形状一一对应。 */
const MACHINE_FIELDS = ['id', 'host', 'user', 'port', 'authMethod', 'label', 'addedAt', 'updatedAt']

/** 机器记录校验器：在 open 读盘与写入前都可能被调用。 */
const machineRecordSchema = recordSchema('machines', (value, fail) => {
  rejectUnknownKeys(fail, value, MACHINE_FIELDS)
  const record = {
    id: requireString(fail, value, 'id'),
    host: requireString(fail, value, 'host'),
    user: requireString(fail, value, 'user'),
    port: requirePort(fail, value, 'port'),
    authMethod: requireString(fail, value, 'authMethod'),
    addedAt: requireTimestamp(fail, value, 'addedAt'),
    updatedAt: requireTimestamp(fail, value, 'updatedAt'),
  }
  if (value.label !== undefined) {
    if (typeof value.label !== 'string') fail('label must be a string when present')
    record.label = value.label
  }
  if (record.authMethod !== 'password' && record.authMethod !== 'privateKey') {
    fail(`authMethod must be password or privateKey, got '${record.authMethod}'`)
  }
  return record
})

/** 体检摘要记录：面板与列表都靠它显示"最近一次体检结果"。 */
const healthRecordSchema = recordSchema('health', (value, fail) => {
  rejectUnknownKeys(fail, value, ['machineId', 'at', 'status', 'summary'])
  const status = requireString(fail, value, 'status')
  if (status !== 'ok' && status !== 'warn' && status !== 'fail') {
    fail(`status must be ok/warn/fail, got '${status}'`)
  }
  return {
    machineId: requireString(fail, value, 'machineId'),
    at: requireTimestamp(fail, value, 'at'),
    status,
    summary: requireString(fail, value, 'summary'),
  }
})

/** 域声明：machines 存机器，health 存最近一次体检摘要。 */
export const WINCH_DOMAIN = {
  name: 'winch',
  version: DOMAIN_VERSION,
  tables: {
    machines: { valueSchema: machineRecordSchema },
    health: { valueSchema: healthRecordSchema },
  },
}

/** 凭据记录的键，形如 `winch/m-10-0-0-5-22`。 */
export function credentialKeyFor(machineId) {
  return `${CREDENTIAL_SCOPE}/${machineId}`
}

/**
 * 建立插件状态访问器。域是**惰性打开**的：`apply` 保持同步，
 * 第一次用到时才 await `open`，失败就在工具调用处报出来，而不是让插件加载失败。
 * @param {object} ctx 插件上下文。
 * @returns {{ open: () => Promise<object>, table: () => Promise<object>, close: () => Promise<void> }}
 */
export function createState(ctx) {
  /** @type {Promise<object> | undefined} */
  let opening
  /** @type {object | undefined} */
  let domain

  async function open() {
    if (domain !== undefined) return domain
    if (opening === undefined) {
      const facility = ctx.get('storageDomain')
      if (facility === undefined) {
        throw new Error('当前 profile 没有 storageDomain 服务，机器清单无法持久化')
      }
      opening = facility.open(WINCH_DOMAIN).then(
        (opened) => {
          domain = opened
          return opened
        },
        (error) => {
          // 失败不缓存，下次调用可以重试。
          opening = undefined
          throw error
        },
      )
    }
    return opening
  }

  return {
    open,
    async table(name = 'machines') {
      const opened = await open()
      return opened.table(name)
    },
    async close() {
      if (domain !== undefined) {
        const opened = domain
        domain = undefined
        opening = undefined
        await opened.close()
      }
    },
  }
}

/**
 * 写入一条凭据记录。
 * @param {object} ctx 插件上下文。
 * @param {string} machineId 机器 id。
 * @param {{ method: string, secret: string }} payload 认证方式与密钥。
 * @returns {Promise<void>}
 */
export async function saveSecret(ctx, machineId, payload) {
  const credentials = ctx.get('credentials')
  if (credentials === undefined) {
    throw new Error('当前 profile 没有 credentials 服务，无法保存 SSH 凭据')
  }
  await credentials.modifyRecord(credentialKeyFor(machineId), async () => ({
    kind: 'grant',
    payload: { method: payload.method, secret: payload.secret },
  }))
}

/**
 * 读取一条凭据记录，供后续里程碑的 SSH 执行器使用。
 * @param {object} ctx 插件上下文。
 * @param {string} machineId 机器 id。
 * @returns {Promise<{ method: string, secret: string } | undefined>} 缺失时返回 undefined。
 */
export async function readSecret(ctx, machineId) {
  const credentials = ctx.get('credentials')
  if (credentials === undefined) return undefined
  const record = await credentials.readRecord(credentialKeyFor(machineId))
  const payload = record?.kind === 'grant' ? record.payload : undefined
  if (payload === undefined || typeof payload !== 'object') return undefined
  return { method: String(payload.method), secret: String(payload.secret) }
}

/**
 * 删除一条凭据记录。
 * @param {object} ctx 插件上下文。
 * @param {string} machineId 机器 id。
 * @returns {Promise<void>}
 */
export async function dropSecret(ctx, machineId) {
  const credentials = ctx.get('credentials')
  if (credentials === undefined) return
  await credentials.deleteRecord(credentialKeyFor(machineId))
}

/**
 * 记录一次体检摘要。
 * @param {{ table: (name?: string) => Promise<object> }} state 状态访问器。
 * @param {{ machineId: string, status: string, summary: string }} input 体检结果摘要。
 * @returns {Promise<void>}
 */
export async function saveHealth(state, input) {
  const table = await state.table('health')
  await table.put(input.machineId, {
    machineId: input.machineId,
    at: Date.now(),
    status: input.status,
    summary: input.summary,
  })
}

/**
 * 读出全部体检摘要。
 * @param {{ table: (name?: string) => Promise<object> }} state 状态访问器。
 * @returns {Promise<Map<string, object>>} machineId → 摘要。
 */
export async function readHealth(state) {
  const table = await state.table('health')
  return new Map([...table.entries()])
}
