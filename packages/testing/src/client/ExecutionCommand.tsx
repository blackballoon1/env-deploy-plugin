import {useRef,useState} from 'react'
import {evaluationCommand} from '../../dsh/domain/evaluation-command.js'
import type {Run} from './TestingPanel'
import {groups,type Stage} from './suite-tables'

export function ExecutionCommand({run,rows=[]}:{run:Run;rows?:Stage[]}){
  const [index,setIndex]=useState<number>()
  const [feedback,setFeedback]=useState<{text:string;label:string}>()
  const code=useRef<HTMLElement>(null)
  const stages=run.suiteProgress?[...rows,run.suiteProgress]:rows
  const point=stages.find(row=>row.index===index)??run.suiteProgress??rows.filter(row=>!row.warm).at(-1)??rows.at(-1)
  const command=evaluationCommand(run,point)
  if(!command)return null
  const {text,missing}=command
  const template=missing.length>0
  async function copy(){
    try{
      await navigator.clipboard.writeText(text)
      setFeedback({text,label:'已复制'})
    }catch{
      if(code.current){
        const range=document.createRange()
        range.selectNodeContents(code.current)
        const selection=window.getSelection()
        selection?.removeAllRanges()
        selection?.addRange(range)
      }
      setFeedback({text,label:'请手动复制'})
    }
  }
  return <section className="execution-command" aria-label="执行命令">
    <div className="command-tools">
      <strong>{template?'命令模板':run.engine==='aisbench'?'执行命令':'等效命令'}</strong>
      {point&&<select aria-label="命令执行阶段" value={point.index} onChange={e=>{setIndex(Number(e.target.value));setFeedback(undefined)}}>
        {stages.map(row=><option key={row.index} value={row.index}>{row.warm?'预热':'正式'} · 并发 {row.c} · {groups[row.group]} · 第 {row.round} 轮</option>)}
      </select>}
      <button type="button" className="secondary-button" onClick={copy}>{feedback?.text===text?feedback.label:template?'复制模板':'复制命令'}</button>
    </div>
    <pre key={point?.index}><code ref={code}>{text}</code></pre>
    {template&&<small>未记录 {missing.join('、')}，已用变量占位。</small>}
    <small>{point&&(point.warmupNum!=null?`本档预热 ${point.warmupNum} 次，不计入正式结果。`:'预热单独执行。')}路径位于评测机，重跑前请改用新的输出目录。</small>
  </section>
}
