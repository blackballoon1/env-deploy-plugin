// DSH resources only dispatch GET/HEAD. Adapt Node requests to the existing
// Fetch API so POST still goes through authentication and bounded readers.
export function apiHandler(resource) {
  return async (req, res, peer) => {
    const controller = new AbortController()
    const abort = () => controller.abort()
    res.once('close', abort)
    try {
      const protocol = req.socket.encrypted ? 'https:' : 'http:'
      const url = new URL(`${protocol}//${req.headers.host}${req.url}`)
      const init = {method:req.method, headers:req.headers, signal:controller.signal}
      if (req.method === 'POST') {
        // Cancelling an oversized body must not destroy the response socket.
        init.body = req.iterator({destroyOnReturn:false})
        init.duplex = 'half'
      }
      const response = await resource(new Request(url, init), peer)
      const body = await response.arrayBuffer()
      if (controller.signal.aborted) return
      res.writeHead(response.status, Object.fromEntries(response.headers))
      res.end(req.method === 'HEAD' ? undefined : Buffer.from(body))
    } catch {
      if (!res.destroyed && !res.headersSent) {
        res.writeHead(400, {'content-type':'application/json', 'cache-control':'no-store'})
        res.end(JSON.stringify({error:'测试工作台请求处理失败。'}))
      }
    } finally {
      res.off('close', abort)
      if (!req.readableEnded) req.resume()
    }
  }
}
