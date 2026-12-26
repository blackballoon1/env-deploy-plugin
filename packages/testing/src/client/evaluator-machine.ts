export interface TargetMachine {
  target: string
  hostname: string
  username: string
  port: number
  bindingId?: string
  maintenance?: boolean
}

export async function machineResponse(response: Response, action: 'list'|'bind'|'remove'|'remember') {
  const data = await response.json().catch(() => null)
  const status = `HTTP ${response.status}`
  if (!response.ok) {
    if (typeof data?.error === 'string' && data.error) throw Error(data.error)
    if (response.status === 401) throw Error(`请重新登录 DSH 后再试（${status}）。`)
    if (response.status === 405) throw Error(`评测机接口不支持此操作，请重启 DSH 加载新版测试插件（${status}）。`)
    throw Error(`评测机请求失败（${status}）。`)
  }
  const valid = action === 'list' ? Array.isArray(data?.machines)
    : action === 'remember' ? data?.remembered === true
    : action === 'remove' ? data?.removed === true : Boolean(data?.machine?.target)
  if (!valid) throw Error(`评测机返回的数据不完整（${status}），请刷新后核对绑定状态。`)
  return data
}
