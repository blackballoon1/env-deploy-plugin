import {useEffect,useRef,type ReactNode} from 'react'
import './execution-details.css'

export function ExecutionDetails({title,children,initiallyOpen=false,reveal=false}:{title:string;children:ReactNode;initiallyOpen?:boolean;reveal?:boolean}){
  const panel=useRef<HTMLDetailsElement>(null)
  useEffect(()=>{if(reveal&&panel.current)panel.current.open=true},[reveal])
  return <details ref={panel} className="execution-details" open={initiallyOpen} onInvalidCapture={event=>{event.currentTarget.open=true}}>
    <summary>{title}<span aria-hidden="true"><span>展开</span><span>收起</span></span></summary>
    {children}
  </details>
}
