/**
 * 记录校验器：`storageDomain` 在 open 时会调 `valueSchema.parse(raw)`，
 * 只用到这一个方法。这里提供一个最小实现，避免引入 zod。
 *
 * 为什么不用 zod：插件是以 junction 链接进 profile 的，模块解析走真实路径，
 * 而 pnpm 会把依赖装进 profile 的 node_modules —— `import 'zod'` 在那里解析
 * 不到。既然只需要 `parse`，就自己写，保持零依赖。
 */

/** 记录形状不合法。消息面向人，会被写进部署记录与日志。 */
export class RecordShapeError extends Error {
  constructor(table, message) {
    super(`${table}: ${message}`)
    this.name = 'RecordShapeError'
    this.table = table
  }
}

/** 只拒绝普通对象，数组与 null 都不算记录。 */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 构造一个只实现 `parse` / `safeParse` 的校验器。
 * @param {string} table 表名，仅用于错误消息。
 * @param {(value: unknown, fail: (message: string) => never) => object} validate 校验并返回规范化后的记录。
 */
export function recordSchema(table, validate) {
  const fail = (message) => {
    throw new RecordShapeError(table, message)
  }
  const schema = {
    parse(value) {
      if (!isPlainObject(value)) fail(`expected an object, got ${value === null ? 'null' : typeof value}`)
      return validate(value, fail)
    },
    safeParse(value) {
      try {
        return { success: true, data: schema.parse(value) }
      } catch (error) {
        return { success: false, error }
      }
    },
  }
  return schema
}

/** 必填字符串，去首尾空白后不得为空。 */
export function requireString(fail, source, key) {
  const value = source[key]
  if (typeof value !== 'string' || value.trim().length === 0) {
    fail(`${key} must be a non-empty string`)
  }
  return value.trim()
}

/** 可选字符串，缺省返回 undefined，空白视同缺省。 */
export function optionalString(fail, source, key) {
  const value = source[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string') fail(`${key} must be a string when present`)
  const trimmed = value.trim()
  return trimmed.length === 0 ? undefined : trimmed
}

/** 必填时间戳（毫秒）。 */
export function requireTimestamp(fail, source, key) {
  const value = source[key]
  if (!Number.isFinite(value) || value < 0) fail(`${key} must be a non-negative epoch millisecond number`)
  return value
}

/** 端口，缺省 22。 */
export function requirePort(fail, source, key, fallback = 22) {
  const value = source[key] ?? fallback
  if (!Number.isInteger(value) || value < 1 || value > 65535) fail(`${key} must be an integer between 1 and 65535`)
  return value
}

/** 拒绝声明之外的字段，防止记录悄悄漂移。 */
export function rejectUnknownKeys(fail, source, allowed) {
  for (const key of Object.keys(source)) {
    if (!allowed.includes(key)) fail(`unexpected field '${key}'`)
  }
}
