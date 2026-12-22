// Ordered like the POC workbook. Never derive execution settings from customer text.
export const workbookFields = ['模块','测试验证项','预置条件','测试步骤','预期结果','测试结果','执行时间']
const synonyms = [
  ['所属模块','功能模块','测试模块','一级模块','模块名称','分类','测试分类','用例类型','测试类型','类型','module','category','test type'],
  ['用例名称','测试用例名称','测试用例','用例标题','用例描述','测试项','测试项目','验证项','验证内容','测试内容','测试点','功能点','事项','名称','标题','title','test case','case name','test case name','test item','summary'],
  ['前提条件','前置条件','先决条件','预置环境','测试前提','准备条件','precondition','preconditions','prerequisites'],
  ['操作步骤','执行步骤','验证步骤','用例步骤','测试方法','测试过程','步骤','steps','test steps','procedure'],
  ['期望结果','预期输出','预期','期望','预期效果','预期行为','验收标准','预期测试结果','expected','expected result','expected results'],
  ['实际结果','实测结果','执行结果','验证结果','测试结论','实际输出','结果','actual','actual result','actual results','test result','result'],
  ['执行日期','测试日期','测试时间','验证时间','完成时间','execution time','execution date','test date','executed at']
]
const normalize = s => s.normalize('NFKC').toLowerCase().replace(/[\s*_：:-]/gu,'').replace(/\((必填|选填|可选|required|optional)\)$/u,'')
const aliases = workbookFields.map((name,i)=>new Set([name,...synonyms[i]].map(normalize)))

export function columnName(index){
  let name=''
  for(let n=index+1;n>0;n=Math.floor((n-1)/26))name=String.fromCharCode(65+(n-1)%26)+name
  return name
}

export function suggestColumns(rows,numbers,mapping){
  const candidates=[]
  for(let i=0;i<Math.min(rows.length-1,20);i++){
    if(mapping && numbers[i]!==mapping[0])continue
    const labels=Array.from(rows[i],v=>(v||'').trim())
    const matches=aliases.map(()=>[])
    labels.forEach((label,j)=>{
      const key=normalize(label)
      const k=aliases.findIndex(set=>set.has(key))
      if(k>=0)matches[k].push(j)
    })
    const columns=matches.map(indices=>indices.length===1?indices[0]:-1)
    const ambiguous=workbookFields.filter((_,k)=>matches[k].length>1)
    const score=(matches[1].length?10:0)+matches.filter(v=>v.length).length
    candidates.push({i,labels,columns,ambiguous,score})
  }
  const best=candidates.sort((a,b)=>b.score-a.score||b.labels.filter(Boolean).length-a.labels.filter(Boolean).length)[0]
  if(!best)throw Error('用例 Excel：请指定前 20 个非空行中的表头行，表头下方须有用例。')
  const {i,labels,columns,ambiguous}=best
  const width=rows.slice(i).reduce((max,row)=>Math.max(max,row.length),0)
  const info={row:numbers[i],labels:Array.from({length:width},(_,j)=>(labels[j]||'').slice(0,120)),columns,ambiguous}
  if(mapping?.length===8){
    const selected=mapping.slice(1)
    const used=selected.filter(n=>n!==-1)
    if(selected[1]<0||selected.some(n=>!Number.isInteger(n)||n< -1||n>=width)||new Set(used).size!==used.length)
      throw Error('用例 Excel：请选择测试验证项，同一列不能重复使用。')
    info.columns=selected
    info.ambiguous=[]
  }else if(mapping||ambiguous.length||columns[1]<0){
    const reason=mapping?'请核对所选表头':ambiguous.length?'多列可能对应'+ambiguous.join('、'):'未识别到测试验证项'
    throw Object.assign(Error('用例 Excel：'+reason+'，请手动选择对应列。'),{importInfo:info})
  }
  return {i,info}
}
