/**
 * 供设置页使用的 HTTP 路由逻辑，与 `node:http` 解耦。
 *
 * 为什么需要它：设置页在浏览器里，拿不到 `ctx.storageDomain`；而设置页没有会话，
 * 也走不了 `ctx.remote.commands`。所以由 Host 注册一条自己的路由，页面同源 fetch。
 *
 * 安全：webserver 本身没有鉴权，路由只绑在回环地址上。这里再加一层同源判断，
 * 挡掉跨站页面（浏览器在跨站 POST 时一定带 Origin，而普通 fetch 不带）。
 * 无论哪条路径，**凭据都不出现在响应里**。
 */

/** 请求体上限：机器登记只需要几百字节，超出直接拒。 */
export const MAX_BODY_BYTES = 64 * 1024

/** 允许的方法。 */
const ALLOWED_METHODS = ['GET', 'POST']

/**
 * 把 Origin 与 Host 比对，挡掉跨站请求。
 * @param {Record<string, string | undefined>} headers 小写化的请求头。
 * @returns {boolean} 是否允许。
 */
function isSameOrigin(headers) {
  const origin = headers.origin
  // 同源 fetch 通常不带 Origin；带了就必须与 Host 一致。
  if (origin === undefined || origin === '') return true
  const host = headers.host
  if (host === undefined) return false
  return origin === `http://${host}` || origin === `https://${host}`
}

/**
 * 建立一个不依赖 HTTP 传输层的处理器。
 * @param {{ list: Function, add: Function, drop: Function }} ops 机器操作。
 * @returns {(request: { method: string, headers?: object, body?: string }) => Promise<{ status: number, json: object }>}
 */
export function createMachinesApi(ops) {
  return async function handle(request) {
    const method = String(request.method ?? 'GET').toUpperCase()
    const headers = {}
    for (const [key, value] of Object.entries(request.headers ?? {})) {
      headers[key.toLowerCase()] = value
    }

    if (!isSameOrigin(headers)) {
      return { status: 403, json: { error: '跨站请求被拒绝' } }
    }
    if (!ALLOWED_METHODS.includes(method)) {
      return { status: 405, json: { error: `只支持 ${ALLOWED_METHODS.join(' / ')}` } }
    }

    if (method === 'GET') {
      try {
        return { status: 200, json: { machines: await ops.list() } }
      } catch (error) {
        return { status: 500, json: { error: error instanceof Error ? error.message : String(error) } }
      }
    }

    let payload
    try {
      payload = JSON.parse(request.body ?? '')
    } catch {
      return { status: 400, json: { error: '请求体不是合法 JSON' } }
    }
    if (typeof payload !== 'object' || payload === null) {
      return { status: 400, json: { error: '请求体必须是 JSON 对象' } }
    }

    try {
      if (payload.action === 'add') {
        const { created, machine, connect } = await ops.add(payload)
        // 连接验证结果原样回传页面；未验证（verify:false）时不带这个字段。
        return { status: 200, json: connect === undefined ? { created, machine } : { created, machine, connect } }
      }
      if (payload.action === 'drop') {
        const { existed, id } = await ops.drop(payload.id)
        return { status: 200, json: { existed, id } }
      }
      return { status: 400, json: { error: 'action 只能是 add 或 drop' } }
    } catch (error) {
      // 校验失败是用户输入问题，回 400 并把原因原样带回去，让页面能显示。
      return { status: 400, json: { error: error instanceof Error ? error.message : String(error) } }
    }
  }
}

/**
 * 从 `node:http` 请求里读 body，超限即拒。
 * @param {import('node:http').IncomingMessage} req 请求。
 * @returns {Promise<string>} 请求体文本。
 */
export function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new Error(`请求体超过 ${MAX_BODY_BYTES} 字节`))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}
