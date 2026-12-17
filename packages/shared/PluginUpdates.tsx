import {useEffect, useId, useRef, useState} from 'react'
import {BookOpen, Ellipsis, Info, RefreshCw, X} from 'lucide-react'
import './plugin-updates.css'

const repo = 'https://github.com/blackballoon1/env-deploy-plugin'
const plugins = {
  deployment: {title:'模型部署', guide:'部署插件使用指南', name:'dsh-plugin-ascend-deploy'},
  testing: {title:'POC 测试', guide:'测试插件使用指南', name:'dsh-plugin-ascend-test'},
}
interface Props {
  kind: keyof typeof plugins
  version: string
  sessionId?: string
  appendDraft: (sessionId:string, text:string) => Promise<void>
}
interface Release {latest:string; changelog:string[]; ignored?:string}

function newer(latest:string, current:string) {
  const installed = current.split('.').map(Number)
  for (const [i, part] of latest.split('.').entries()) {
    if (+part !== installed[i]) return +part > installed[i]
  }
  return false
}

export function PluginUpdates({kind, version, sessionId, appendDraft}:Props) {
  const plugin = plugins[kind]
  const id = useId()
  const menu = useRef<HTMLDivElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const request = useRef<AbortController | null>(null)
  const [release,setRelease] = useState<Release>()
  const [about,setAbout] = useState(false)
  const [checking,setChecking] = useState(false)
  const [error,setError] = useState('')
  const [action,setAction] = useState<'idle'|'busy'|'inserted'|'copy'>('idle')
  const available = release && newer(release.latest,version)
  const notify = available && release.ignored !== release.latest
  // Never pass remote changelog text or arbitrary URLs into the conversation.
  const draft = `请只更新当前启用的「${plugin.title}」(${plugin.name}) 至 v${release?.latest}。从 ${repo}/releases/tag/ascend-v${release?.latest} 获取同版安装包、latest.json 和 SHA256SUMS。先确认无运行中的任务且已备份，核对包名、版本和两处 SHA256，确认兼容且版本更高后通过 DSH 插件管理器安装并复查加载状态。不要降级、删除数据或更新其他插件。`

  async function check(manual:boolean) {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setChecking(true)
    setError('')
    try {
      const response = await fetch('./plugin-update' + (manual ? '?manual=1' : ''), {cache:'no-store', signal:controller.signal})
      if (!response.ok) throw Error()
      const data = await response.json()
      if (typeof data.latest !== 'string' || !/^\d+\.\d+\.\d+$/.test(data.latest) || !Array.isArray(data.changelog)) throw Error()
      if (!controller.signal.aborted) setRelease(data)
    } catch {
      if (!controller.signal.aborted && manual) setError('暂时无法检查更新，请确认网络和访问权限后重试。')
    } finally {
      if (!controller.signal.aborted) setChecking(false)
    }
  }
  useEffect(() => {
    void check(false)
    return () => request.current?.abort()
  }, [])

  function show(view:'about'|'manual'|'notice') {
    menu.current?.hidePopover()
    setAbout(view === 'about')
    setError('')
    if (view === 'manual') void check(true)
    dialog.current?.showModal()
  }
  async function ignore() {
    if (!release) return
    setAction('busy')
    try {
      const r = await fetch('./plugin-update', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ignore:release.latest})})
      if (!r.ok || (await r.json()).ignored !== release.latest) throw Error()
      setRelease({...release, ignored:release.latest})
      dialog.current?.close()
    } catch { setError('未能保存忽略设置，请重新检查更新。') }
    finally { setAction('idle') }
  }
  async function insert() {
    if (!sessionId) return setAction('copy')
    setAction('busy')
    try { await appendDraft(sessionId,draft); setAction('inserted') }
    catch { setAction('copy') }
  }
  return <div className="ascend-updates">
    {notify && <button className="au-notice" onClick={()=>show('notice')}>新版 v{release.latest}</button>}
    <button type="button" className="au-trigger" aria-label={`${plugin.title}更多操作`} popoverTarget={id}><Ellipsis size={18}/></button>
    <div className="au-menu" popover="auto" ref={menu} id={id}>
      <button onClick={()=>show('manual')}><RefreshCw size={15}/>检查更新</button>
      <a href={`${repo}/blob/master/docs/user/${plugin.guide}.md`} target="_blank" rel="noopener noreferrer" onClick={()=>menu.current?.hidePopover()}><BookOpen size={15}/>使用指南</a>
      <button onClick={()=>show('about')}><Info size={15}/>关于插件</button>
    </div>
    <dialog className="au-dialog" ref={dialog} aria-labelledby={`${id}-title`} onClose={()=>setAction('idle')} onCancel={e=>{if(action==='busy')e.preventDefault()}}>
      <header><strong id={`${id}-title`}>{about?'关于插件':checking||error?'检查更新':available?'发现新版本':'已是最新版本'}</strong>
        <button aria-label="关闭" disabled={action==='busy'} onClick={()=>dialog.current?.close()}><X size={16}/></button></header>
      <p>{plugin.title} · 当前版本 v{version}</p>
      {about ? <><code>{plugin.name}</code><p><a href={repo} target="_blank" rel="noopener noreferrer">GitHub 仓库 ↗</a></p></>
        : checking ? <p role="status">正在检查 GitHub 正式版…</p>
        : error ? <><p role="alert">{error}</p><button className="secondary-button" onClick={()=>void check(true)}>重试</button></>
        : release && <>
          <a href={`${repo}/releases/tag/ascend-v${release.latest}`} target="_blank" rel="noopener noreferrer">最新正式版 v{release.latest} ↗</a>
          <ul>{release.changelog.map((line,i)=><li key={i}>{line}</li>)}</ul>
          {available && (action==='inserted' ? <p role="status">已填入当前对话。关闭此窗口，核对草稿并发送后才会开始更新。</p>
            : action==='copy' ? <><p role="status">请先检查对话框；若未填入，可复制以下指令：</p><textarea aria-label="更新指令" rows={5} readOnly value={draft} onFocus={e=>e.target.select()}/></>
            : <><p>仅填入当前插件的更新指令，不会自动发送或安装。</p>
              <footer>{notify && <button disabled={action==='busy'} onClick={ignore}>忽略此版本</button>}
                <button disabled={action==='busy'} onClick={()=>dialog.current?.close()}>稍后再说</button>
                <button disabled={action==='busy'} className="primary-button" onClick={insert}>立即更新</button></footer></>)}
        </>}
    </dialog>
  </div>
}
