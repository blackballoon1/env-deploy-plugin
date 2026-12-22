import {useState} from 'react'
import {columnName,workbookFields} from '../../dsh/domain/workbook-columns.js'

export type ImportInfo={row:number;labels:string[];columns:number[];unclassified?:number}

function label(info:ImportInfo,index:number){
  return columnName(index)+' · '+(info.labels[index]||'无表头')
}

export function MappingSummary({info,edit}:{info:ImportInfo;edit?:()=>void}){
  const extras=info.labels.flatMap((name,i)=>name&&!info.columns.includes(i)?[label(info,i)]:[])
  return <section className="poc-mapping">
    <strong>第 {info.row} 行表头 · 已按七列格式整理</strong>
    <div>{workbookFields.map((name,i)=><span key={name}><b>{name}</b>{info.columns[i]<0?(i===0?'未分类':'留空'):label(info,info.columns[i])}</span>)}</div>
    {!!info.unclassified&&<small>{info.unclassified} 条用例缺少模块，已归入“未分类”。</small>}
    {extras.length>0&&<small>仅保留在原表及回填副本中 · {extras.join('、')}</small>}
    {edit&&<button type="button" className="secondary-button" onClick={edit}>调整列对应关系</button>}
  </section>
}

export function WorkbookMapping({info,busy,submit,cancel}:{info:ImportInfo;busy:boolean;submit:(indices:number[])=>void;cancel:()=>void}){
  const [row,setRow]=useState(String(info.row))
  const [columns,setColumns]=useState(info.columns)
  const used=columns.filter(i=>i>=0)
  const duplicate=new Set(used).size!==used.length
  const changed=Number(row)!==info.row
  return <section className="poc-draft-panel poc-mapping">
    <strong>选择原表中对应的列</strong>
    <p>只有“测试验证项”必填。未选的列仍保留在原表中。表头可选前 20 个非空行之一。</p>
    <div><label>表头行号<input type="number" min="1" max="5001" value={row} disabled={busy} onChange={e=>setRow(e.target.value)}/></label>
      {workbookFields.map((name,i)=><label key={name}>{name}{i===1?'（必填）':''}
        <select disabled={busy||changed} value={columns[i]} onChange={e=>setColumns(columns.map((v,k)=>k===i?Number(e.target.value):v))}>
          <option value={-1}>{i===1?'请选择':i===0?'使用未分类':'留空'}</option>
          {info.labels.map((_,j)=><option key={j} value={j}>{label(info,j)}</option>)}
        </select></label>)}
    </div>
    {duplicate&&<p role="alert">同一列不能重复使用，请重新选择。</p>}
    <footer className="poc-draft-actions">
      {changed?<button className="primary-button" disabled={busy||!Number.isInteger(Number(row))||Number(row)<1||Number(row)>5001} onClick={()=>submit([Number(row)])}>读取该行表头</button>
        :<button className="primary-button" disabled={busy||duplicate||columns[1]<0} onClick={()=>submit([info.row,...columns])}>按所选列预览</button>}
      <button className="secondary-button" disabled={busy} onClick={cancel}>取消调整</button>
    </footer>
  </section>
}
