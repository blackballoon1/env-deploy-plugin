export type DraftContext={model?:string;machine?:string}
const safeId=(v?:string)=>v && /^[\w./+-]{1,128}$/.test(v) ? v : undefined
const machine=(v?:string)=>v==='DSH Host 本地'||v && /^(?:\d{1,3}(?:\.\d{1,3}){3}|\[[\da-f:]+\]):\d{1,5}$/i.test(v) ? v : '〔IP:端口〕'
const model=(v?:string)=>safeId(v) || '〔模型 ID〕'
export function contextDraft(_kind:'deploy',c:DraftContext){
  const m=model(c.model), h=machine(c.machine)
  return `我现在需要部署 ${m} 1P1D 分离，版本采用 v0.30.0，模型权重下载在 /tmp/poc/model 下（如已下载请提供路径），脚本在 /tmp/poc/script（如已下载请提供路径），docker 容器挂载在 /tmp/poc 下。机器信息如下：${h}（先只预览方案，不要下载、部署或启动服务）`
}
