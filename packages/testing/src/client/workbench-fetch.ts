// Refresh the proof before writes so a plugin reload cannot leave stale state.
// Never replay a POST or forward credentials on redirects.
export async function workbenchFetch(url: string, init: RequestInit = {}) {
  const options = {mode:'same-origin', credentials:'same-origin', redirect:'error',
    referrerPolicy:'same-origin', cache:'no-store'} as const
  const headers = new Headers(init.headers)
  if (init.method?.toUpperCase() === 'POST') {
    const proof = await fetch('./write-token', {...options, signal:init.signal})
    if (!proof.ok) throw Error(proof.status===401 ? '请重新登录 DSH。' : `工作台来源凭证获取失败（HTTP ${proof.status}），请重新加载测试插件。`)
    const data = await proof.json().catch(()=>null)
    if (typeof data?.writeToken !== 'string' || !data.writeToken) throw Error('未收到工作台来源凭证，请重新加载测试插件。')
    headers.set('x-poc-write-token',data.writeToken)
  }
  return fetch(url,{...init,...options,headers})
}
