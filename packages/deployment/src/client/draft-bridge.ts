// Only the host of this same-origin workbench can acknowledge a draft edit.
export async function appendDraft(sessionId: string, text: string): Promise<void> {
  const parent = window.parent, origin = window.location.origin
  if (!sessionId || parent === window || origin === 'null') throw Error('请在 DSH 会话的工作台中打开，或复制模板。')
  if (!text.trim() || text.length > 8192) throw Error('草稿为空或过长。')
  const requestId = crypto.randomUUID()
  await new Promise<void>((resolve,reject) => {
    const finish = (error?:string) => {
      window.clearTimeout(timer)
      window.removeEventListener('message', receive)
      if (error) reject(Error(error)); else resolve()
    }
    const receive = (e:MessageEvent) => {
      if (e.origin !== origin || e.source !== parent || e.data?.type !== 'model-deployment:append-draft-result' || e.data.requestId !== requestId) return
      if (e.data.ok === true) finish()
      else finish(typeof e.data.error === 'string' && e.data.error ? e.data.error.slice(0,240) : '当前对话无法填入草稿。')
    }
    const timer = window.setTimeout(()=>finish('未收到填入回执，请先查看对话框。未自动重试，也未发送消息。'),2500)
    window.addEventListener('message', receive)
    try {parent.postMessage({type:'model-deployment:append-draft',sessionId,requestId,text},origin)}
    catch {finish('无法连接 DSH 对话框，可复制模板。')}
  })
}
