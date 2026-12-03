import { randomUUID } from 'node:crypto'
import { deriveImage, buildWeightCommand } from './assets.js'

export const DEPLOYMENT_PATH = '/winch/api/deployment'
const string = { type: 'string' }
export const ASSET_PARAMETERS = {
  type: 'object', additionalProperties: false,
  properties: {
    action: { type: 'string', enum: ['image', 'weights'] },
    machine_ids: { type: 'array', items: string, description: '登记过的目标机器 id。' },
    version: { ...string, description: '与 hardware 推导镜像；也可直接给 image。' }, hardware: string, image: string,
    repo: { ...string, description: 'weights 的权重仓库。' }, storage_path: { ...string, description: '远端权重目录，weights 必填。' },
    download_tool: { type: 'string', enum: ['modelscope', 'hf'] },
    download_command: { ...string, description: '可选自定义下载命令模板，必须含 {path}；不要放凭据。' }, required_gb: { type: 'number' },
  }, required: ['action', 'machine_ids'],
}

function machineIds(ids) {
  if (!Array.isArray(ids) || !ids.length || ids.some(x => typeof x !== 'string' || !x.trim()) || new Set(ids).size !== ids.length) throw new Error('需要不重复的 machine_ids')
  return [...ids].sort()
}

function canonical(args) {
  if (!args || !['image', 'weights'].includes(args.action)) throw new Error('无效资产操作')
  const result = {}
  for (const key of Object.keys(args).sort()) {
    if (!Object.hasOwn(ASSET_PARAMETERS.properties, key)) throw new Error(`未知资产参数：${key}`)
    if (key === 'machine_ids') result[key] = machineIds(args[key])
    else if (key === 'required_gb') {
      if (!Number.isFinite(args[key]) || args[key] < 0) throw new Error('无效 required_gb')
      result[key] = args[key]
    } else {
      if (typeof args[key] !== 'string' || !args[key].trim()) throw new Error(`无效资产参数：${key}`)
      result[key] = args[key]
    }
  }
  machineIds(result.machine_ids)
  if (args.action === 'image') { if (!args.image) deriveImage(args) }
  else {
    if (!args.repo || !args.storage_path) throw new Error('权重方案需要 repo 和 storage_path')
    buildWeightCommand({ repo: args.repo, path: args.storage_path, tool: args.download_tool, template: args.download_command })
  }
  return result
}

export function sessionId(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 256) throw new Error('缺少有效的当前会话 id')
  return value
}

function record(d, phase, text) {
  d.phase = phase
  d.updatedAt = Date.now()
  d.summary = text
  d.events.push({ at: d.updatedAt, text })
  if (d.events.length > 80) d.events.shift()
}

// Authorization is deliberately process-local. Reloading the host never restores an old grant.
export function createDeployments() {
  const sessions = new Map()
  const revisions = new Map()
  function active(sid) {
    const d = sessions.get(sessionId(sid))
    if (!d) throw new Error('当前会话没有部署方案，请先渲染方案并在右侧面板确认')
    return d
  }
  function busy(d) { return d?.tasks.some(t => t.status === 'running') || d?.phase === 'preflight_running' }
  return {
    get(sid) { return structuredClone(sessions.get(sessionId(sid)) ?? null) },
    invalidate(sid) {
      const d = sessions.get(sessionId(sid))
      if (busy(d)) throw new Error('已有任务正在执行，暂不能替换方案')
      if (d && d.phase !== 'cancelled') record(d, 'cancelled', '已开始重新渲染，旧方案失效')
      const revision = Symbol('render')
      revisions.set(sid, revision)
      return revision
    },
    propose(sid, revision, { model, assets, changes, source, blockIds }) {
      sessionId(sid)
      if (!revision || revisions.get(sid) !== revision) throw new Error('本次渲染已被更新的方案取代')
      if (busy(sessions.get(sid))) throw new Error('已有任务正在执行')
      if (!Array.isArray(assets) || !assets.length || assets.length > 32) throw new Error('方案须列出 1–32 个资产操作')
      const list = assets.map(canonical)
      if (new Set(list.map(x => JSON.stringify(x))).size !== list.length) throw new Error('资产清单中有重复操作')
      const d = { id: randomUUID(), model, assets: list, changes, source, blockIds, events: [], tasks: list.map(a => ({ action: a.action, status: 'pending', results: [] })) }
      record(d, 'awaiting_confirmation', `${model} 部署方案已生成，请核对资产操作并确认`)
      sessions.set(sid, d)
      return d.id
    },
    decide(sid, id, action) {
      const d = active(sid)
      if (d.id !== id || d.phase !== 'awaiting_confirmation') throw new Error('方案已变更或已处理，请刷新面板')
      if (action === 'confirm') record(d, 'confirmed', '用户已确认此方案，可以准备已列出的资产')
      else if (action === 'cancel') record(d, 'cancelled', '用户已放弃此方案')
      else throw new Error('未知操作')
    },
    startAsset(sid, args) {
      const d = active(sid)
      if (!['confirmed', 'assets_waiting', 'assets_running', 'assets_failed'].includes(d.phase)) throw new Error('请先在右侧面板确认方案，或检查当前阶段')
      const key = JSON.stringify(canonical(args))
      const index = d.assets.findIndex(a => JSON.stringify(a) === key)
      if (index < 0) throw new Error('资产参数与已确认方案不一致，请重新渲染并确认')
      const task = d.tasks[index]
      if (!['pending', 'failed', 'killed'].includes(task.status)) throw new Error('资产任务已执行或正在执行')
      task.status = 'running'; task.results = []; delete task.jobId
      record(d, 'assets_running', `${args.action === 'image' ? '镜像' : '权重'}任务开始`)
      return {
        setJob(id) { task.jobId = id },
        finish(status, results) {
          if (task.status !== 'running') return
          task.status = status; task.results = results
          const failed = d.tasks.some(t => ['failed', 'killed'].includes(t.status))
          const complete = d.tasks.every(t => t.status === 'completed')
          const running = d.tasks.some(t => t.status === 'running')
          record(d, failed ? 'assets_failed' : complete ? 'assets_ready' : running ? 'assets_running' : 'assets_waiting', `${args.action === 'image' ? '镜像' : '权重'}任务${status === 'completed' ? '完成' : status === 'killed' ? '终止' : '失败'}${complete ? '；全部资产已就绪' : ''}`)
        },
      }
    },
    startPreflight(sid, { machine_ids, image, storage_path }) {
      const d = active(sid)
      if (!['assets_ready', 'preflight_failed', 'preflight_passed'].includes(d.phase)) throw new Error('必须先完成已确认方案中的全部资产任务')
      const ids = machineIds(machine_ids)
      const planned = [...new Set(d.assets.flatMap(a => a.machine_ids))].sort()
      const images = d.assets.filter(a => a.action === 'image')
      const weights = d.assets.filter(a => a.action === 'weights')
      if (JSON.stringify(ids) !== JSON.stringify(planned) || images.some(a => (a.image ?? deriveImage(a)) !== image) || weights.some(a => a.storage_path !== storage_path)) throw new Error('预检目标、镜像或权重路径与已确认方案不一致')
      delete d.preflight
      record(d, 'preflight_running', '正在执行启动前预检')
      return (ready, verdict, findings = []) => {
        d.preflight = { ready, verdict, findings }
        record(d, ready ? 'preflight_passed' : 'preflight_failed', verdict)
      }
    },
  }
}

export function deploymentApi(store, { method, headers = {}, url, body }) {
  const reply = (status, json) => ({ status, json })
  const origin = headers.origin
  if ((origin && ![`http://${headers.host}`, `https://${headers.host}`].includes(origin)) || headers['sec-fetch-site'] === 'cross-site') return reply(403, { error: '跨站请求被拒绝' })
  try {
    if (method === 'GET') return reply(200, { deployment: store.get(new URL(url, 'http://localhost').searchParams.get('sessionId')) })
    if (method !== 'POST') return reply(405, { error: '仅支持 GET/POST' })
    // Browser POSTs must originate from the actual panel origin, not an HTML form.
    if (!origin || headers['sec-fetch-site'] !== 'same-origin' || !/^application\/json(?:;|$)/i.test(headers['content-type'] ?? '')) return reply(403, { error: '请从同源部署面板确认' })
    const p = JSON.parse(body)
    if (!p || !['confirm', 'cancel'].includes(p.action) || typeof p.id !== 'string') return reply(400, { error: '无效方案操作' })
    sessionId(p.sessionId)
    try { store.decide(p.sessionId, p.id, p.action) } catch (error) { return reply(409, { error: error.message }) }
    return reply(200, { deployment: store.get(p.sessionId) })
  } catch (error) { return reply(400, { error: error.message }) }
}
