import { useRef, useState, type ReactNode } from 'react'
import { appendDraft } from './draft-bridge'
import { copyText } from './ui'

interface Choice { title: string; text: string; icon?: ReactNode; description?: string }
// A single explicit action (for example one acceptance rule) inserts at once. A set of
// templates opens a preview first: nobody should discover what will be typed only after
// it lands in the composer.
export function DraftLaunch({choices,sessionId,hint}:{choices:Choice[];sessionId?:string;hint?:string}) {
  const [open,setOpen]=useState(''),[draft,setDraft]=useState(''),[fallback,setFallback]=useState(''),[status,setStatus]=useState(''),[busy,setBusy]=useState(false)
  const lock=useRef(false)
  async function insert(text:string) {
    if(lock.current||!text.trim())return
    lock.current=true;setBusy(true);setFallback('');setStatus('')
    try{if(!sessionId)throw Error('请在 DSH 会话的工作台中打开，或复制草稿。');await appendDraft(sessionId,text);setStatus('已填入输入框末尾，尚未发送。')}
    catch(error){setFallback(text);setStatus(error instanceof Error && error.message ? error.message : '无法填入当前对话，可复制以下草稿。')}
    finally{lock.current=false;setBusy(false)}
  }
  function pick(choice:Choice){if(choices.length===1){void insert(choice.text);return}setOpen(choice.title);setDraft(choice.text);setStatus('');setFallback('')}
  const selected=choices.find(choice=>choice.title===open)
  return <div className="draft-launch">
    <div className="draft-chips" role="group" aria-label="对话提示词模板">{choices.map(choice=><button type="button" key={choice.title} className={`draft-chip${choice.title===open?' is-selected':''}`} aria-pressed={choice.title===open} disabled={busy} onClick={()=>pick(choice)}>
      {choice.icon}{choice.description?<span>{choice.title}<small>{choice.description}</small></span>:choice.title}
    </button>)}</div>
    {selected&&<div className="draft-preview">
      {hint&&<small>{hint}</small>}
      <label>将要填入的内容<textarea rows={5} value={draft} onChange={event=>setDraft(event.target.value)}/></label>
      <div className="draft-actions">
        <button type="button" className="primary-button" disabled={busy||!draft.trim()} onClick={()=>void insert(draft)}>{busy?'正在填入…':'填入对话框'}</button>
        <button type="button" className="secondary-button" onClick={()=>{setOpen('');setDraft('');setStatus('');setFallback('')}}>收起</button>
      </div>
      <p className="draft-hint">只填入草稿，不会发送，也不会启动部署或评测。</p>
    </div>}
    {status&&<p role="status">{status}</p>}
    {fallback&&<><textarea aria-label="可复制的对话草稿" rows={4} readOnly value={fallback} onFocus={event=>event.target.select()}/><button type="button" className="secondary-button" onClick={async()=>{try{await copyText(fallback);setStatus('已复制草稿。')}catch{setStatus('请选中草稿并手动复制。')}}}>复制草稿</button></>}
  </div>
}
