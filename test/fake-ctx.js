/**
 * 测试用假上下文：只实现插件真正用到的那几个面。
 *
 * 这是项目测试的基准形状——插件里凡是不碰网络、不碰远端的分支，
 * 都应该能在这一层用几毫秒验证完，不需要装插件、不需要 DSH。
 */

/** 造一个内存版 `storageDomain` 表句柄。 */
function createTable() {
  const records = new Map()
  return {
    get: (key) => records.get(key),
    entries: () => new Map(records).entries(),
    keys: () => new Map(records).keys(),
    get size() {
      return records.size
    },
    async put(key, value) {
      records.set(key, value)
    },
    async delete(key) {
      return records.delete(key)
    },
    async deleteMany(keys) {
      let removed = 0
      for (const key of keys) if (records.delete(key)) removed += 1
      return removed
    },
  }
}

/**
 * 造一个假 `storageDomain` 设施。
 * 记录被打开的域声明与打开次数，便于断言"惰性打开只发生一次"。
 */
export function createFakeStorage() {
  const tables = new Map()
  const specs = []
  // 真实设施对同名域只允许打开一次（already-open），这里也照做，
  // 免得测试放过了"重复打开同一个域"这类问题。
  const opened = new Set()
  return {
    specs,
    tables,
    facility: {
      async open(spec) {
        if (opened.has(spec.name)) throw new Error(`domain '${spec.name}' is already open`)
        opened.add(spec.name)
        specs.push(spec)
        for (const name of Object.keys(spec.tables)) {
          if (!tables.has(name)) tables.set(name, createTable())
        }
        return {
          name: spec.name,
          table(name) {
            const table = tables.get(name)
            if (table === undefined) throw new Error(`no table ${name}`)
            return table
          },
          async close() {
            opened.delete(spec.name)
          },
        }
      },
    },
  }
}

/** 造一个假 `credentials` 服务，记录就是普通对象。 */
export function createFakeCredentials() {
  const records = new Map()
  return {
    records,
    async modifyRecord(key, mutate) {
      const next = await mutate(records.get(key))
      if (next !== undefined) records.set(key, next)
      return next
    },
    async readRecord(key) {
      return records.get(key)
    },
    async deleteRecord(key) {
      records.delete(key)
    },
  }
}

/**
 * 组装一个插件上下文。
 * @param {object} services 按名字提供的服务，未提供的 `ctx.get` 返回 undefined。
 */
export function createFakeContext(services = {}) {
  const tools = []
  const effects = []
  const routes = []
  return {
    tools,
    effects,
    routes,
    ctx: {
      tools: {
        register(definition) {
          tools.push(definition)
          return () => {}
        },
      },
      // 真实的 ctx.effect 会立刻执行回调，并把它返回的函数当作清理器；
      // 这里照做，否则"注册路由"这种写在 effect 里的动作永远不会发生。
      effect(setup) {
        effects.push(setup)
        const dispose = setup()
        return typeof dispose === 'function' ? dispose : () => {}
      },
      get(name) {
        return services[name]
      },
      // 插件会往这里注册同源路由；测试只关心注册了什么。
      webServer: {
        register(route) {
          routes.push(route)
          return () => {}
        },
      },
      logger: { debug() {}, warn() {}, info() {} },
    },
  }
}

/** 按名字取已注册的工具，名字不存在时抛出可读错误。 */
export function toolNamed(tools, name) {
  const found = tools.find((tool) => tool.name === name)
  if (found === undefined) throw new Error(`tool ${name} not registered (have: ${tools.map((t) => t.name).join(', ')})`)
  return found
}
