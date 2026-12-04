import { createHash, randomUUID } from 'node:crypto'
import { remoteBackend } from './remote.js'

const toolName = 'ascend_script_delivery'
const targetPattern = /^(?:[\w][\w.-]*@)?[a-z\d][a-z\d_.-]*$/i
const filePattern = /^[a-z\d][a-z\d_.-]*\.sh$/i
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

/**
 * 上传并回读校验。
 *
 * 统一走 remote.js 的后端（当前是 ssh2 的 SFTP 通道）：口令机器也能交付，
 * 不再依赖本机 sftp 客户端，也不再有「sftp.exe 不存在」这类环境问题。
 * 「上传成功」不等于「落盘正确」，所以校验值取的是**回读内容**的摘要。
 */
async function uploadAndVerify(record, files, signal) {
  const backend = remoteBackend()
  if (typeof backend?.upload !== 'function') throw new Error('当前远端后端不支持文件上传，请检查插件后端配置。')
  signal?.throwIfAborted()
  const uploaded = await backend.upload(record.target, {
    directory: record.directory,
    files: files.map(({ name, body }) => ({ name, body })),
  })
  for (const file of record.files) {
    const actual = uploaded.files.find((item) => item.name === file.name)
    if (actual === undefined) throw new Error(`回读校验失败：${uploaded.destination} 上没有 ${file.name}。`)
    if (actual.sha256 !== file.sha256) {
      throw new Error(`回读校验失败。${uploaded.destination}/${file.name} 的 SHA-256 不一致。`)
    }
  }
  return { ...record, status: 'verified', destination: uploaded.destination, verifiedAt: new Date().toISOString() }
}

export function registerScriptDeliveryTool(ctx) {
  const deliveries = new Map()
  return ctx.tools.register({
    name: toolName,
    description: '普通 Linux 服务器的真实脚本交付验收。prepare 固定待交付的 Bash 脚本并计算摘要；transfer 经 DSH 确认后通过 SFTP 上传并回读校验；status 查看交付结果。交付范围仅包含文件。',
    parameters: {
      type: 'object', required: ['action'], additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['prepare', 'transfer', 'status'] },
        target: { type: 'string', description: 'prepare 使用的已配置 SSH 别名或 user@host。' },
        deliveryId: { type: 'string', description: 'transfer 或 status 使用的交付 ID。' },
        files: {
          type: 'array', minItems: 1, items: {
            type: 'object', required: ['name', 'body'], additionalProperties: false,
            properties: { name: { type: 'string' }, body: { type: 'string', minLength: 1 } },
          },
        },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }],
      presentationMeta: (_args, result) => ({ modelDeploymentDelivery: result }),
    },
    timeoutMs: 180_000,
    async execute({ action, target, files, deliveryId }, exec) {
      const { agent, signal, callId } = exec
      const sessionId = agent?.session.id
      if (!sessionId) throw new Error('请在 DSH 会话中发起脚本交付验收。')
      if (action === 'prepare') {
        if (!targetPattern.test(target ?? '')) throw new Error('请提供已配置的 SSH 别名或 user@host。')
        if (!files?.length || files.some(({ name, body }) => !filePattern.test(name) || !body.trim())
          || new Set(files.map(({ name }) => name.toLowerCase())).size !== files.length) {
          throw new Error('请提供文件名唯一且内容非空的 .sh 脚本。文件名仅用字母、数字、点、下划线或中划线。')
        }
        const scripts = files.map(({ name, body }) => ({ name, body: body.replace(/\r\n/g, '\n') }))
        const id = randomUUID()
        const directory = `dsh-script-delivery-${id}`
        const record = {
          mode: 'real', status: 'awaiting-transfer', deliveryId: id, target, directory, destination: directory,
          files: scripts.map(({ name, body }) => ({ name, bytes: Buffer.byteLength(body), sha256: sha256(body) })),
        }
        deliveries.set(id, { sessionId, scripts, record, busy: false })
        return record
      }

      const entry = deliveries.get(deliveryId)
      if (!entry || entry.sessionId !== sessionId) throw new Error('当前会话找不到该交付任务。请重新准备脚本。')
      if (action === 'status' || entry.record.status !== 'awaiting-transfer') return entry.record
      if (entry.busy) throw new Error('该任务正在确认或分发。')

      entry.busy = true
      try {
        const approval = await ctx.approval.request({
          agent, callId, signal, toolName,
          reason: `通过 SFTP 上传 ${entry.record.files.map(({ name }) => name).join('、')} 到 ${entry.record.target} 的 SFTP 起始目录下 ${entry.record.directory}，并回读校验。`,
        })
        if (approval !== 'allowed-once') {
          entry.record = { ...entry.record, approval }
          return entry.record
        }
        const { approval: _previousApproval, ...approvedRecord } = entry.record
        signal?.throwIfAborted()
        try {
          entry.record = await uploadAndVerify(approvedRecord, entry.scripts, signal)
        } catch (error) {
          entry.record = { ...approvedRecord, status: 'failed', error: error.message }
        }
        return entry.record
      } finally {
        entry.busy = false
      }
    },
  })
}
