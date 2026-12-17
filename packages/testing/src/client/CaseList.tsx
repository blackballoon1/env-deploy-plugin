import {useLayoutEffect,useRef,useMemo,useState,type ReactNode} from 'react'
import type {CaseRow,Coverage} from './CaseCatalogPanel'
import {capabilities,states,verdicts} from './case-types'
import './case-list.css'

const kinds={accuracy:'精度',performance:'性能',stability:'长稳',reliability:'可靠性',other:'其他'}
export const moduleName=(row:CaseRow)=>row.module||kinds[row.kind]||'其他'
const initial={module:'',query:'',state:'',capability:'',verdict:'',quick:'',page:0,size:20,id:'',scroll:0,outer:0}
type View=typeof initial
export type CaseMemory=Map<string,View>
type Props={cases:CaseRow[];coverage?:Coverage;focus?:string;preview?:boolean;memory?:CaseMemory;scope?:string;children:(row:CaseRow)=>ReactNode}
export function CaseList({cases,coverage,focus,preview,memory,scope='',children}:Props){
  const label=preview?'预览':'用例'
  const table=useRef<HTMLDivElement>(null),panel=useRef<HTMLElement>(null)
  const [view,setView]=useState(()=>{
    const saved=memory?.get(scope)??initial
    if(!focus||saved.id===focus)return saved
    const target=cases.find(c=>c.id===focus)
    return target?{...initial,module:moduleName(target),id:target.id,size:saved.size}:saved
  })
  const {module,query,state,capability,verdict,quick,size,id}=view
  const [jump,setJump]=useState('')
  const {groups,index}=useMemo(()=>{
    const groups=new Map<string,CaseRow[]>(),index=new Map<string,string>()
    for(const row of cases){
      const name=moduleName(row),group=groups.get(name)
      if(group)group.push(row);else groups.set(name,[row])
      index.set(row.id,[row.id,row.title,name,row.steps,row.preconditions,row.expectedResult,row.result,row.executedAt,row.dataset].join(' ').toLowerCase())
    }
    return {groups,index}
  },[cases])
  const statuses=useMemo(()=>new Map(coverage?.rows?.map(r=>[r.id,r])),[coverage])
  const covered=useMemo(()=>new Set(coverage?.coveredIds),[coverage])
  const scopeRows=useMemo(()=>{
    const term=query.trim().toLowerCase()
    const group=groups.get(module)??cases
    return term?group.filter(c=>index.get(c.id)?.includes(term)):group
  },[cases,groups,module,query,index])
  const rows=useMemo(()=>{
    return scopeRows.filter(c=>{
      const s=statuses.get(c.id)
      if(!coverage)return true
      if(quick==='covered'&&!covered.has(c.id))return false
      if(quick==='missing'&&(covered.has(c.id)||s?.state==='excluded'))return false
      return !coverage.rows||((!state||s?.state===state)&&(!capability||s?.capability===capability)&&(!verdict||(s?.verdict??'none')===verdict))
    })
  },[scopeRows,coverage,covered,statuses,quick,capability,state,verdict])
  const position=id?rows.findIndex(c=>c.id===id):-1
  const selected=rows[position],pages=Math.max(1,Math.ceil(rows.length/size))
  const page=selected?Math.floor(position/size):Math.min(view.page,pages-1),start=page*size
  const stats=coverage?.byModule?.find(m=>m.module===module)
  const activeFilters=!!(query||module||quick||capability||state||verdict)
  const previous=useRef('')
  useLayoutEffect(()=>{
    const el=table.current!,outer=el.closest('.panel-scroll')
    if(outer&&view.outer)outer.scrollTop=view.outer
    el.scrollTop=view.scroll
  },[])
  useLayoutEffect(()=>{
    const el=table.current!,outer=el.closest('.panel-scroll')
    const save=()=>memory?.set(scope,{...view,page,scroll:el.scrollTop,outer:outer?.scrollTop??0})
    save();el.addEventListener('scroll',save);outer?.addEventListener('scroll',save)
    return ()=>{el.removeEventListener('scroll',save);outer?.removeEventListener('scroll',save)}
  },[memory,scope,view,page])
  useLayoutEffect(()=>{
    if(selected){
      panel.current?.focus({preventScroll:true});panel.current?.scrollTo(0,0)
      panel.current?.querySelector('header')?.scrollIntoView({block:'nearest'})
    }else if(previous.current){
      const btn=Array.from(table.current!.querySelectorAll('button')).find(b=>b.dataset.id===previous.current)
      btn?.focus({preventScroll:true});btn?.scrollIntoView({block:'nearest'})
    }
    previous.current=selected?.id??''
  },[selected?.id])
  function filter(patch:Partial<View>){
    setView({...view,page:0,id:'',...patch});setJump('');table.current?.scrollTo(0,0)
  }
  function open(i:number){setView({...view,id:rows[i]?.id??'',page:i<0?page:Math.floor(i/size)})}
  function choice(name:string,key:'state'|'capability'|'verdict',options:Record<string,string>){
    return <select aria-label={name+'筛选'} value={view[key]} onChange={e=>filter({[key]:e.target.value,quick:''})}><option value="">全部{name}</option>{Object.entries(options).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select>
  }
  const metrics:[string,string,number,Partial<View>][]=[['','全部',scopeRows.length,{}]]
  if(coverage){
    metrics.push(['covered','已覆盖',scopeRows.filter(c=>covered.has(c.id)).length,{quick:'covered'}],['missing','未覆盖',scopeRows.filter(c=>!covered.has(c.id)&&statuses.get(c.id)?.state!=='excluded').length,{quick:'missing'}])
    if(coverage.rows)metrics.push(['failed','未通过',scopeRows.filter(c=>statuses.get(c.id)?.verdict==='failed').length,{verdict:'failed'}],['unlinked','待关联',scopeRows.filter(c=>statuses.get(c.id)?.capability==='unlinked').length,{capability:'unlinked'}])
  }
  return <div className="case-browser" data-detail={!!selected}>
    {coverage&&<div className="case-metrics">{metrics.map(([key,title,n,patch])=><button key={key} type="button" aria-pressed={key?key===(quick||verdict||capability):!(quick||state||verdict||capability)} onClick={()=>filter({...initial,size,module,query,...patch})}>{title}<strong>{n}</strong></button>)}</div>}
    <div className="case-layout">
      <nav className="case-rail" aria-label={`${label}模块导航`}>{[['',cases] as const,...groups].map(([name,list])=><button type="button" key={name} aria-pressed={module===name} onClick={()=>filter({module:name})}><span>{name||'全部模块'}</span><small>{list.length}</small></button>)}</nav>
      <div className="case-main">
        <div className="case-tools">
          <select className="case-select-module" aria-label={`${label}模块`} value={module} onChange={e=>filter({module:e.target.value})}><option value="">全部模块（{cases.length}）</option>{[...groups].map(([name,list])=><option key={name} value={name}>{name}（{list.length}）</option>)}</select>
          <input className="case-search" type="search" aria-label={`搜索${label}`} placeholder="搜索编号、名称、步骤或预期结果" value={query} onChange={e=>filter({query:e.target.value})}/>
          {coverage?.rows&&<details className="case-extra"><summary>筛选{(state||verdict||capability)?' · 已选':''}</summary><div className="poc-filters">{choice('状态','state',states)}{choice('结果','verdict',{...verdicts,none:'待判定'})}{choice('能力','capability',capabilities)}</div></details>}
          {activeFilters&&<button type="button" className="text-button" onClick={()=>filter({...initial,size})}>清除筛选</button>}
        </div>
        <div ref={table} className="case-table-wrap"><table className="case-table" aria-label={`${label}列表`}>
          <thead><tr><th>编号</th><th>测试验证项</th>{!preview&&<><th>状态</th><th>结果</th></>}</tr></thead>
          <tbody>{rows.slice(start,start+size).map((c,i)=>{
            const s=statuses.get(c.id)
            return <tr key={c.id} data-case={c.id} aria-selected={selected===c} onClick={()=>open(start+i)}>
              <td title={c.id}>{c.id}</td><td><button type="button" data-id={c.id} title={c.title}>{c.title}</button><small className="case-mobile-id">{c.id}</small>{!module&&<small>{moduleName(c)}</small>}</td>
              {!preview&&<><td data-tone={s?.state}>{s?states[s.state]:'—'}</td><td data-tone={s?.verdict}>{s?.verdict?verdicts[s.verdict]:covered.has(c.id)?'已覆盖':'—'}</td></>}
            </tr>
          })}</tbody>
        </table>{!rows.length&&<p className="case-muted">没有符合条件的用例。请调整模块或清除筛选。</p>}</div>
        <nav className="case-pagination" aria-label={`${label}分页`}>
          <span aria-live="polite">{rows.length?`${start+1}–${Math.min(start+size,rows.length)} / ${rows.length} 条`:'0 条'}{stats&&` · 模块已覆盖 ${stats.covered}/${stats.applicable??stats.total}`}</span>
          <select aria-label={`${label}每页条数`} value={size} onChange={e=>filter({size:+e.target.value})}>{[10,20,50,100].map(n=><option key={n} value={n}>{n} 条/页</option>)}</select>
          {pages>1&&<><button type="button" disabled={!page} onClick={()=>filter({page:page-1})}>上一页</button>
            <form onSubmit={e=>{e.preventDefault();if(jump)filter({page:Number(jump)-1})}}><input type="number" aria-label={`${label}页码`} min={1} max={pages} placeholder={String(page+1)} value={jump} onChange={e=>setJump(e.target.value)}/> / {pages}{jump&&<button type="submit">跳转</button>}</form>
            <button type="button" disabled={page===pages-1} onClick={()=>filter({page:page+1})}>下一页</button></>}
        </nav>
      </div>
      {selected&&<aside ref={panel} tabIndex={-1} className="case-inspector" data-case={selected.id} aria-label={`${label}详情`} onKeyDown={e=>{if(e.key==='Escape')open(-1)}}>
        <header><button type="button" onClick={()=>open(-1)}>返回列表</button><span>{position+1} / {rows.length}</span><button type="button" disabled={!position} onClick={()=>open(position-1)}>上一条</button><button type="button" disabled={position===rows.length-1} onClick={()=>open(position+1)}>下一条</button></header>
        <h3>{selected.title}</h3><div key={selected.id}>{children(selected)}</div>
      </aside>}
    </div>
  </div>
}
