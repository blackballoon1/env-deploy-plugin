/**
 * 机器操作：工具（agent）与 HTTP 路由（设置页 UI）共用同一套实现。
 *
 * 这正是 DSH 文档要求的形状——"一个操作，两个调用方"：UI 与工具不各写一份逻辑，
 * 否则两边迟早不一致。这里只依赖注入进来的 `state`，所以能用假存储测。
 */

import { normalizeId, parseAddInput, toPublic } from './machines.js'
import { dropSecret, saveSecret } from './state.js'

/**
 * 建立机器操作集合。
 * @param {object} ctx 插件上下文（用于取 credentials）。
 * @param {{ table: () => Promise<object> }} state 状态访问器。
 */
export function createMachineOps(ctx, state) {
  /** 列出全部机器，按 id 排序。 */
  async function list() {
    const table = await state.table()
    return [...table.entries()]
      .map(([, record]) => toPublic(record))
      .sort((left, right) => left.id.localeCompare(right.id))
  }

  /**
   * 登记或更新一台机器。
   * @param {object} input 与 `machine add` 相同的参数。
   * @returns {Promise<{ created: boolean, machine: object }>}
   */
  async function add(input) {
    const table = await state.table()
    const { record, secret } = parseAddInput(input, Date.now())
    const existing = table.get(record.id)
    if (existing !== undefined) record.addedAt = existing.addedAt

    await saveSecret(ctx, record.id, secret)
    try {
      await table.put(record.id, record)
    } catch (error) {
      await dropSecret(ctx, record.id).catch(() => {})
      throw error
    }
    return { created: existing === undefined, machine: toPublic(record) }
  }

  /**
   * 移除一台机器及其凭据。
   * @param {string} rawId 机器 id。
   * @returns {Promise<{ existed: boolean, id: string }>}
   */
  async function drop(rawId) {
    const id = normalizeId(rawId)
    const table = await state.table()
    const existed = await table.delete(id)
    await dropSecret(ctx, id)
    return { existed, id }
  }

  /**
   * 读一台机器的公开信息。
   * @param {string} rawId 机器 id。
   * @returns {Promise<object | undefined>} 不存在时返回 undefined。
   */
  async function get(rawId) {
    const id = normalizeId(rawId)
    const table = await state.table()
    const record = table.get(id)
    return record === undefined ? undefined : toPublic(record)
  }

  return { list, get, add, drop }
}
