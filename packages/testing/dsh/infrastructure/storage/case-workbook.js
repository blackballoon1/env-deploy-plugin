import {columnName,suggestColumns} from '../../domain/workbook-columns.js'
import {crc32} from 'node:zlib'
import yauzl from 'yauzl'
import { SaxesParser } from 'saxes'
import {storeZip} from '../../shared/delivery-zip.js'

export const maxWorkbookBytes = 10 * 1024 * 1024
const maxExpanded = 40 * 1024 * 1024
// Shared strings/styles/workbook parts are parsed as UTF-8 text; reject invalid ZIP sizes before reading.
const maxZipEntryBytes = 20 * 1024 * 1024
const fail = reason => { throw new Error(`用例 Excel：${reason}`) }
const sheetNS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const allowPart = /^(?:\[Content_Types\]\.xml|_rels\/(?:\.rels|[^/]+\.rels)|docProps\/(?:app|core)\.xml|xl\/(?:workbook|styles|sharedStrings|theme\/theme1)\.xml|xl\/_rels\/workbook\.xml\.rels)$/
const worksheetPart = /^xl\/worksheets\/sheet\d+\.xml$/
const sheetRels = /^xl\/worksheets\/_rels\/(sheet\d+\.xml)\.rels$/
const relNS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const workbookMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml'
const headers = new Map(Object.entries({ id:'id',用例编号:'id',用例ID:'id', title:'title',用例名称:'title', kind:'kind',类型:'kind',测试类型:'kind', dataset:'dataset',数据集:'dataset', threshold:'threshold',精度阈值:'threshold',阈值:'threshold',scope:'scope',范围:'scope',测试范围:'scope' }))
const pocHeaders = new Map([['编号','id'],['模块','module'],['事项','title'],['操作步骤','steps'],['结果','result']])
const baselineHeaders = new Map([['模块','module'],['测试验证项','title'],['预置条件','preconditions'],['测试步骤','steps'],['预期结果','expectedResult'],['测试结果','result'],['执行时间','executedAt']])
const kinds = new Map(Object.entries({accuracy:'accuracy',精度:'accuracy',精度测试:'accuracy',performance:'performance',性能:'performance',性能测试:'performance',stability:'stability',长稳:'stability',长稳测试:'stability',可靠性:'reliability',可靠性测试:'reliability',reliability:'reliability'}))

function parseXml(xml, onOpen, onText, onClose, {sheet=false,links=false}={}) {
  const p = new SaxesParser({xmlns:true})
  let depth = 0, nodes = 0
  p.on('doctype', () => fail('禁止 DTD 和实体声明'))
  p.on('processinginstruction', () => fail('不支持 XML 处理指令'))
  p.on('opentag', t => {
    if (++depth > 48 || ++nodes > 90000) fail('XML 超出复杂度限制')
    if (/^(?:f|.*formula.*|definedName|externalReference|oleObject)$/i.test(t.local)) fail('不接受含公式或外部引用的清单')
    if (/^hyperlink$/i.test(t.local) && !(sheet && t.uri===sheetNS && t.local==='hyperlink')) fail('超链接位置无效')
    const a = Object.fromEntries(Object.values(t.attributes).map(x=>[x.name,x.value]))
    if (!links && a.TargetMode && a.TargetMode !== 'Internal') fail('不接受外部关系')
    onOpen?.(t, a, depth, p.position)
  })
  p.on('text', str => onText?.(str)); p.on('cdata', str => onText?.(str))
  p.on('closetag', t => {onClose?.(t,p.position); depth--})
  p.write(xml).close()
}

// Keep cell text only. Never follow a link or copy its relationship into a result workbook.
function readLinks(xml) {
  const ids=new Set()
  parseXml(xml,(t,a,depth)=>{
    if(t.uri!=='http://schemas.openxmlformats.org/package/2006/relationships')fail('工作表关系格式无效')
    if(depth===1 && t.local==='Relationships')return
    if(depth!==2 || t.local!=='Relationship' || !a.Id || ids.has(a.Id) ||
       a.Type!==relNS+'/hyperlink' || a.TargetMode!=='External' || !/^(?:https?:\/\/|mailto:)/i.test(a.Target))
      fail('不支持此工作表关系或外部引用')
    ids.add(a.Id)
  },undefined,undefined,{links:true})
  return ids
}

function table(xml, shared, percentStyles, {layout,mapping,metadata,links}) {
  let linkStart
  const numbers=[], merges=[]
  const rows = []; let cells, cell, capture = false, lastRow = 0
  parseXml(xml,(t,a,depth,end)=>{
    if (depth === 1 && (t.local !== 'worksheet' || t.uri !== sheetNS)) fail('工作表格式不正确')
    if (t.uri !== sheetNS) return
    if(t.local==='hyperlinks'){
      if(depth!==2 || layout?.hyperlinks)fail('超链接位置无效')
      linkStart=xml.lastIndexOf('<',end-1)
    }else if(t.local==='hyperlink'){
      const id=Object.values(t.attributes).find(x=>x.uri===relNS && x.local==='id')?.value
      if(linkStart===undefined || depth!==3 || !links.has(id))fail('超链接关系无效')
    }else if(linkStart!==undefined)fail('超链接内容无效')
    if(layout&&t.local==='dimension'){
      if(!t.isSelfClosing)fail('无法更新工作表范围')
      layout.dimension=[xml.lastIndexOf('<',end-1),end]
    }
    if(t.local==='mergeCell'){
      const match=/^([A-Z]{1,2})([1-9]\d*):([A-Z]{1,2})([1-9]\d*)$/.exec(a.ref||'')
      if(match&&match[1]===match[3])merges.push([match[1],Number(match[2]),Number(match[4])])
    }
    if (t.local === 'row') {
      const rn = Number(a.r)
      if (cells || !Number.isSafeInteger(rn) || rn <= lastRow || rn > 5001) fail('行号非法或超过 5000 条用例')
      lastRow = rn; cells = []
    }
    if (t.local === 'c') {
      const ref = /^([A-Z]{1,2})([1-9]\d*)$/.exec(a.r || '')
      if (!cells || cell || !ref || Number(ref[2]) !== lastRow) fail('单元格超出清单范围')
      const index = [...ref[1]].reduce((n,c)=>26*n+c.charCodeAt(0)-64,0)-1
      if(index>=128)fail('工作表超过 128 列，请删除无关列后重试')
      if(layout)layout.width=Math.max(layout.width,index+1)
      if (index in cells || !['n','s','inlineStr',undefined].includes(a.t)) fail('单元格重复或类型不支持')
      cell = {index, type:a.t, style:Number(a.s || 0), value:''}
    }
    if (cell && (t.local === 'v' || t.local === 't')) capture = true
  },s=>{if (capture && cell) {cell.value += s; if (cell.value.length > 8192) fail('单元格超过 8192 字符')}}, (t,end)=>{
    if (t.uri !== sheetNS) return
    if(t.local==='hyperlinks'){
      if(layout)layout.hyperlinks=[linkStart,end]
      linkStart=undefined
    }
    if (t.local === 'v' || t.local === 't') capture = false
    if (t.local === 'c' && cell) {
      let value = cell.value
      if (cell.type === 's') {
        if (!/^\d+$/.test(value) || shared[Number(value)] === undefined) fail('共享字符串索引无效')
        value = shared[Number(value)]
      } else if ((!cell.type || cell.type === 'n') && value && percentStyles.has(cell.style)) {
        value = `${Number((Number(value)*100).toPrecision(14))}%`
      }
      cells[cell.index] = value; cell = undefined
    }
    if (t.local === 'row') {
      if(cells.some(v=>v.trim())){
        numbers.push(lastRow)
        rows.push(cells)
        if(layout)layout.rows.push({number:lastRow,offset:xml.lastIndexOf('</',end-1)})
      }
      cells = undefined
    }
  },{sheet:true})
  if (rows.length < 2) fail('缺少表头或用例')
  const labels = Array.from(rows[0], s=>(s || '').trim())
  while(labels.length&&!labels.at(-1))labels.pop()
  const poc = labels.length === 5 && labels.every(s=>pocHeaders.has(s))
  const columns = labels.map(s=>(poc ? pocHeaders : headers).get(s)), names = new Set(columns)
  const legacy = labels.length===6 && ['id','kind','title','dataset','scope','threshold'].every(x=>names.has(x))
  if(mapping || (!poc && !legacy)){
    const {i,info}=suggestColumns(rows,numbers,mapping)
    const keys=[...baselineHeaders.values()]
    const moduleColumn=info.columns[0]
    const merged=new Map()
    for(const [col,start,end] of merges){
      if(col!==columnName(moduleColumn)||start<=info.row||end>5001)continue
      for(let n=start+1;n<=end;n++){
        if(merged.has(n))fail('模块合并区域重叠')
        merged.set(n,start)
      }
    }
    const byNumber=new Map(rows.map((row,j)=>[numbers[j],row]))
    if(layout)layout.rows.splice(0,i)
    let unclassified=0
    const cases=rows.slice(i+1).map((row,j)=>{
      const number=numbers[i+1+j]
      const raw=Object.fromEntries(keys.map((key,k)=>[key,row[info.columns[k]]||'']))
      if(!raw.title.trim())throw Object.assign(Error(`用例 Excel：第 ${number} 行缺少测试验证项，请核对所选列或补充用例名称。`),{importInfo:info})
      const module=raw.module.trim()||byNumber.get(merged.get(number))?.[moduleColumn]?.trim()
      if(!module)unclassified++
      return {...raw,module:module||'未分类',id:`POC-${String(j+1).padStart(4,'0')}`,schema:'poc-v2',
        kind:kinds.get(module?.toLowerCase())||'other',dataset:'',scope:'unspecified',threshold:null}
    })
    if(mapping||i||unclassified||labels.length!==7||!labels.every(s=>baselineHeaders.has(s))||info.labels.length!==7)
      metadata.importInfo={...info,unclassified}
    return cases
  }
  if(names.size!==columns.length)fail('旧模板表头重复')
  rows.shift()
  const seen = new Set()
  return rows.map((row,i)=>{
    if (row.slice(columns.length).some(Boolean)) fail(`第 ${i+1} 条含无表头的值`)
    const raw = Object.fromEntries(columns.map((c,j)=>[c,row[j] || '']))
    const id = poc ? raw.id : raw.id.trim()
    if (!/^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,95}$/u.test(id) || seen.has(id) || !raw.title.trim()) fail(`第 ${i+1} 条编号重复、无效或缺少事项`)
    seen.add(id)
    if (poc) {
      if(!raw.module.trim()) fail(`第 ${i+1} 条缺少模块`)
      return {id,schema:'poc-v1',module:raw.module,title:raw.title,steps:raw.steps,result:raw.result,kind:kinds.get(raw.module.trim().toLowerCase()) || 'other',dataset:'',scope:'unspecified',threshold:null}
    }
    const {title,kind:rawKind,dataset,scope,threshold} = Object.fromEntries(Object.entries(raw).map(([k,v])=>[k,v.trim()]))
    const kind = kinds.get(rawKind)
    if (!kind) fail(`第 ${i+1} 条旧模板类型无效`)
    const ds = dataset.toLowerCase()
    if (kind === 'accuracy' && !ds) fail(`第 ${i+1} 条精度用例缺少数据集`)
    const pct = threshold ? Number(threshold.replace(/%$/,'')) : null
    if (threshold && (!/^\d+(?:\.\d+)?%?$/.test(threshold) || pct > 100 || kind !== 'accuracy')) fail(`第 ${i+1} 条精度阈值应为 0–100 的百分数，仅用于精度用例`)
    return {id,schema:'legacy-v1',module:rawKind,steps:'',result:'',title,kind,dataset:ds,scope:['full','全量'].includes(scope) ? 'full' : scope || 'unspecified',threshold:pct}
  })
}

async function readWorkbook(bytes,layout,mapping) {
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > maxWorkbookBytes) fail('需要不超过 10 MiB 的 XLSX 文件')
  let zip
  try {
    zip = await yauzl.fromBufferPromise(Buffer.from(bytes), {strictFileNames:true})
    if (zip.entryCount > 40) fail('文件部件过多')
    const parts = new Map(); let total = 0
    for await (const e of zip.eachEntry()) {
      const name = e.fileName
      if (!allowPart.test(name) && !worksheetPart.test(name) && !sheetRels.test(name)) fail(`不支持工作簿部件：${name}`)
      if (parts.has(name) || e.isEncrypted() || ![0,8].includes(e.compressionMethod)) fail('文件部件重复、加密或压缩方式不支持')
      if (e.uncompressedSize > maxZipEntryBytes || total + e.uncompressedSize > maxExpanded) fail('解压大小超限')
      const chunks = []; let length = 0
      for await (const chunk of await zip.openReadStreamPromise(e)) {
        length += chunk.length; total += chunk.length
        if (length > e.uncompressedSize || total > maxExpanded) fail('解压大小超限')
        chunks.push(chunk)
      }
      if (length !== e.uncompressedSize) fail('部件不完整')
      const content = Buffer.concat(chunks)
      if (crc32(content) !== e.crc32) fail('部件校验失败')
      parts.set(name,new TextDecoder('utf-8',{fatal:true}).decode(content))
    }
    for (const part of ['[Content_Types].xml','_rels/.rels','xl/workbook.xml','xl/_rels/workbook.xml.rels']) if (!parts.has(part)) fail('缺少必要工作簿部件')

    const worksheetParts=[...parts.keys()].filter(name=>worksheetPart.test(name))
    if(worksheetParts.length!==1)fail('仅支持一个工作表文件')
    let links=new Set()
    for(const [part,xml] of parts){
      const match=sheetRels.exec(part)
      if(!match)continue
      if('xl/worksheets/'+match[1]!==worksheetParts[0])fail('工作表关系文件不匹配')
      links=readLinks(xml)
      parts.delete(part)
    }
    let sheet, sheetId, workbookOK = false, rootRelOK = false, sheetRel
    let str = '', inText = false, cellXfs = false
    const shared = [], formats = new Map(), styles = []
    for (const [part,xml] of parts) {
      if(worksheetPart.test(part))continue
      parseXml(xml,(t,a)=>{
        if (part === '[Content_Types].xml') {
          if (/macroenabled|vbaproject|activex/i.test(a.ContentType || '')) fail('不接受宏工作簿')
          if (a.PartName === '/xl/workbook.xml' && a.ContentType === workbookMime) workbookOK = true
          if(a.PartName && worksheetPart.test(a.PartName.slice(1)) && a.ContentType!=='application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml')fail('工作表内容类型无效')
        }
        if (part.endsWith('.rels') && t.local === 'Relationship') {
          const absoluteWorksheet=/^\/xl\/worksheets\/sheet\d+\.xml$/.test(a.Target||'')
          if (!a.Target || a.TargetMode && a.TargetMode!=='Internal' || !absoluteWorksheet && /(?:^\w+:|\\|\.{2}(?:\/|$)|^\/\/)/.test(a.Target)) fail('关系目标无效或包含外部引用')
          if (part === '_rels/.rels' && a.Type?.endsWith('/officeDocument') && /^\/?xl\/workbook\.xml$/.test(a.Target)) rootRelOK = true
          if (part === 'xl/_rels/workbook.xml.rels' && a.Type?.endsWith('/worksheet')) {
            const normalized=a.Target.replace(/^\/+/,''),target=normalized.startsWith('xl/')?normalized:'xl/'+normalized
            if(!worksheetPart.test(target)||sheetRel)fail('仅支持一个工作表文件')
            sheetRel=target
          }
        }
        if (part === 'xl/workbook.xml' && t.local === 'sheet') {
          if (sheet || !a.name || a.state && a.state !== 'visible') fail('仅支持一个可见工作表')
          sheet = a.name; sheetId = Object.values(t.attributes).find(attr=>attr.local==='id' && attr.uri.endsWith('/relationships'))?.value
        }
        if (part === 'xl/sharedStrings.xml') {if(t.local === 'si') str = ''; if(t.local === 't') inText = true}
        if (part === 'xl/styles.xml') {
          if(t.local === 'numFmt') formats.set(Number(a.numFmtId),a.formatCode)
          if(t.local === 'cellXfs') cellXfs = true
          if(cellXfs && t.local === 'xf') styles.push(Number(a.numFmtId))
        }
      },s=>{if(inText){str += s; if(str.length>8192) fail('共享字符串过长')}}, t=>{
        if (part === 'xl/sharedStrings.xml') {if(t.local === 't') inText = false; if(t.local==='si') shared.push(str)}
        if (part === 'xl/styles.xml' && t.local === 'cellXfs') cellXfs = false
      })
    }
    const selected=sheetRel?.replace(/^xl\//,'')
    if (!workbookOK || !rootRelOK || !sheetId || !selected || !worksheetParts.includes('xl/'+selected)) fail('工作簿与清单工作表的关系不正确')
    const percentStyles = new Set(styles.flatMap((id,i)=>[9,10].includes(id) || /%/.test((formats.get(id)||'').replace(/"[^"]*"|\\./g,'')) ? [i] : []))
    const path='xl/'+selected
    if(layout)Object.assign(layout,{parts,path})
    const metadata={}
    const cases=table(parts.get(path),shared,percentStyles,{layout,mapping,metadata,links})
    return {name:sheet,cases,...metadata}
  } catch (error) { if (String(error.message).startsWith('用例 Excel：')) throw error; fail('不是有效的无宏 XLSX 清单') }
  finally {zip?.close()}
}

export const parseCaseWorkbook=(bytes,mapping)=>readWorkbook(bytes,undefined,mapping)

// Append only fixed labels. Existing cells (including customer results), styles,
// shared strings and blank rows are kept in the original worksheet.
export async function resultWorkbook(bytes,catalog,coverage){
  const layout={width:0,rows:[]}
  const info=catalog.importInfo
  const original=await readWorkbook(bytes,layout,catalog.columnMapping??(info?[info.row,...info.columns]:undefined))
  const {parts,path,width,rows}=layout,xml=parts.get(path)
  const states=new Map(Object.entries({pending:'待执行',running:'执行中',completed:'已完成',error:'执行异常',unverified:'待核验',blocked:'阻塞',excluded:'不适用'}))
  const verdicts=new Map([['passed','通过'],['failed','未通过'],['measured','仅测量'],[null,'无结论']])
  const results=new Map(coverage.rows.map(r=>[r.id,r]))
  if(coverage.catalogVersion!==catalog.version||results.size!==catalog.cases.length||results.size!==coverage.rows.length||original.cases.length!==results.size)fail('当前清单和结果不一致')
  const edits=[]
  // Dimension is optional. Omit the old range so readers discover the new columns.
  if(layout.dimension)edits.push([...layout.dimension,''])
  for(const [index,{number,offset}] of rows.entries()){
    let values=['POC 执行状态','POC 验收结论']
    if(index){
      const id=original.cases[index-1].id,row=results.get(id)
      if(catalog.cases[index-1].id!==id||!row||!states.has(row.state)||!verdicts.has(row.verdict))fail('用例编号或结果不一致')
      values=[states.get(row.state),verdicts.get(row.verdict)]
    }
    const cells=values.map((value,i)=>`<c xmlns="${sheetNS}" r="${columnName(width+i)}${number}" t="inlineStr"><is><t>${value}</t></is></c>`).join('')
    edits.push([offset,offset,cells])
  }
  if(layout.hyperlinks)edits.push([...layout.hyperlinks,''])
  const chunks=[]
  let cursor=0
  for(const [start,end,replacement] of edits){
    if(start<cursor)fail('无法确定回填位置')
    chunks.push(xml.slice(cursor,start),replacement)
    cursor=end
  }
  parts.set(path,chunks.join('')+xml.slice(cursor))
  return storeZip(Object.fromEntries(parts))
}
