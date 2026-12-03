/**
 * 机器记录的领域逻辑：输入规范化、id 推导、对外视图。
 *
 * 这一层不碰 DSH 服务、不碰网络，纯函数，因此能被单测完全覆盖。
 * 密钥不在这里处理——它只经 `host/state.js` 走 credentials 记录。
 */

/** 主机只允许 IPv4 / IPv6 / 主机名字符，且不能以 `-` 开头（避免被当成命令行开关）。 */
const HOST_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._:-]{0,252})$/

/** 用户名限制得更紧：它会进 ssh 参数。 */
const USER_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/

/** 记录键要能安全地作为文件名片段。 */
const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/

/** 认证方式。 */
export const AUTH_METHODS = ['password', 'privateKey']

/**
 * 校验主机地址。
 * @param {unknown} value 模型给的 host。
 * @returns {string} 规范化后的主机。
 */
export function normalizeHost(value) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error('host 必须是非空字符串')
  }
  const host = value.trim()
  if (!HOST_RE.test(host)) {
    throw new Error(`host '${host}' 含非法字符：只接受 IPv4 / IPv6 / 主机名`)
  }
  return host
}

/**
 * 校验登录用户名。
 * @param {unknown} value 模型给的 user。
 * @returns {string} 规范化后的用户名。
 */
export function normalizeUser(value) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error('user 必须是非空字符串')
  }
  const user = value.trim()
  if (!USER_RE.test(user)) {
    throw new Error(`user '${user}' 含非法字符：只接受字母、数字、点、下划线、连字符`)
  }
  return user
}

/**
 * 校验端口。
 * @param {unknown} value 模型给的 port。
 * @returns {number} 端口，缺省 22。
 */
export function normalizePort(value) {
  if (value === undefined) return 22
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error('port 必须是 1..65535 的整数')
  }
  return value
}

/**
 * 由主机与端口推导稳定的机器 id；重复登记同一台机器会覆盖而不是新增。
 * @param {string} host 已规范化的主机。
 * @param {number} port 已规范化的端口。
 * @returns {string} 形如 `m-10-0-0-5-22` 的 id。
 */
export function deriveMachineId(host, port) {
  const slug = host.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return `m-${slug}-${port}`.slice(0, 64)
}

/**
 * 校验外部指定的机器 id。
 * @param {unknown} value 模型给的 id。
 * @returns {string} 规范化后的 id。
 */
export function normalizeId(value) {
  if (typeof value !== 'string') throw new Error('id 必须是字符串')
  const id = value.trim().toLowerCase()
  if (!ID_RE.test(id)) {
    throw new Error(`id '${id}' 非法：只接受小写字母、数字、连字符，且以字母或数字开头`)
  }
  return id
}

/**
 * 解析 `machine add` 的输入。
 * @param {object} args 模型参数。
 * @param {number} now 当前时间戳，注入以便测试。
 * @returns {{ record: object, secret: { method: string, secret: string } }} 领域记录与待存密钥。
 */
export function parseAddInput(args, now) {
  const host = normalizeHost(args.host)
  const user = normalizeUser(args.user)
  const port = normalizePort(args.port)
  const id = args.id === undefined ? deriveMachineId(host, port) : normalizeId(args.id)

  const hasPassword = typeof args.password === 'string' && args.password.length > 0
  const hasKey = typeof args.privateKey === 'string' && args.privateKey.trim().length > 0
  if (hasPassword === hasKey) {
    throw new Error('必须且只能提供 password 或 privateKey 其中之一')
  }
  const method = hasPassword ? 'password' : 'privateKey'
  const secret = hasPassword ? args.password : args.privateKey

  const label = typeof args.label === 'string' && args.label.trim().length > 0
    ? args.label.trim()
    : undefined

  const record = {
    id,
    host,
    user,
    port,
    authMethod: method,
    addedAt: now,
    updatedAt: now,
  }
  if (label !== undefined) record.label = label

  return { record, secret: { method, secret } }
}

/**
 * 去掉不应对模型可见的字段，并固定字段顺序。
 * @param {object} record 存储里的机器记录。
 * @returns {object} 对外的机器视图。
 */
export function toPublic(record) {
  return {
    id: record.id,
    host: record.host,
    user: record.user,
    port: record.port,
    label: record.label ?? '',
    authMethod: record.authMethod,
    addedAt: record.addedAt,
  }
}

/**
 * 把机器列表渲染成模型可见的 Markdown 表。
 * @param {object[]} machines 对外视图列表。
 * @returns {string} Markdown 文本。
 */
export function renderTable(machines) {
  if (machines.length === 0) {
    return '还没有登记任何机器。用 `machine` 的 `action: add` 登记一台：需要 host、user，以及 password 或 privateKey 之一。'
  }
  const icon = (health) => {
    if (health === undefined) return '—'
    return health.status === 'ok' ? '✅' : health.status === 'warn' ? '⚠️' : '❌'
  }
  const rows = machines
    .map((m) => `| ${m.id} | ${m.host}:${m.port} | ${m.user} | ${m.authMethod === 'password' ? '密码' : '私钥'} | ${m.label || '—'} | ${icon(m.health)} ${m.health?.summary ?? '未体检'} |`)
    .join('\n')
  return [
    `已登记 ${machines.length} 台机器：`,
    '',
    '| id | 地址 | 用户 | 认证 | 备注 | 最近体检 |',
    '|---|---|---|---|---|---|',
    rows,
  ].join('\n')
}
