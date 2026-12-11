import {crc32} from 'node:zlib'
import yauzl from 'yauzl'
import { SaxesParser } from 'saxes'

export const maxWorkbookBytes = 1024 * 1024
const maxExpanded = 8 * 1024 * 1024
const fail = reason => { throw new Error(`用例 Excel：${reason}`) }
const sheetNS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const allowPart = /^(?:\[Content_Types\]\.xml|_rels\/\.rels|docProps\/(?:app|core)\.xml|xl\/(?:workbook|styles|sharedStrings|worksheets\/sheet1|theme\/theme1)\.xml|xl\/_rels\/workbook\.xml\.rels)$/
const workbookMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml'
const headers = new Map(Object.entries({ id:'id',用例编号:'id',用例ID:'id', title:'title',用例名称:'title', kind:'kind',类型:'kind',测试类型:'kind', dataset:'dataset',数据集:'dataset', threshold:'threshold',精度阈值:'threshold',阈值:'threshold',scope:'scope',范围:'scope',测试范围:'scope' }))
const pocHeaders = new Map([['编号','id'],['模块','module'],['事项','title'],['操作步骤','steps'],['结果','result']])
const baselineHeaders = new Map([['模块','module'],['测试验证项','title'],['预置条件','preconditions'],['测试步骤','steps'],['预期结果','expectedResult'],['测试结果','result'],['执行时间','executedAt']])
const kinds = new Map(Object.entries({accuracy:'accuracy',精度:'accuracy',精度测试:'accuracy',performance:'performance',性能:'performance',性能测试:'performance',stability:'stability',长稳:'stability',长稳测试:'stability',可靠性:'reliability',可靠性测试:'reliability',reliability:'reliability'}))

function parseXml(xml, onOpen, onText, onClose) {
  const p = new SaxesParser({xmlns:true})
  let depth = 0, nodes = 0
  p.on('doctype', () => fail('禁止 DTD 和实体声明'))
  p.on('processinginstruction', () => fail('不支持 XML 处理指令'))
  p.on('opentag', t => {
    if (++depth > 48 || ++nodes > 90000) fail('XML 超出复杂度限制')
    if (['f','formula','definedName','formula1','formula2','externalReference','hyperlink','oleObject'].includes(t.local)) fail('不接受含公式、超链接或外部引用的清单')
    const a = Object.fromEntries(Object.values(t.attributes).map(x=>[x.name,x.value]))
    if (a.TargetMode && a.TargetMode !== 'Internal') fail('不接受外部关系')
    onOpen?.(t, a, depth)
  })
  p.on('text', str => onText?.(str)); p.on('cdata', str => onText?.(str))
  p.on('closetag', t => {onClose?.(t); depth--})
  p.write(xml).close()
}

function table(xml, shared, percentStyles) {
  const rows = []; let cells, cell, capture = false, lastRow = 0
  parseXml(xml,(t,a,depth)=>{
    if (depth === 1 && (t.local !== 'worksheet' || t.uri !== sheetNS)) fail('工作表格式不正确')
    if (t.uri !== sheetNS) return
    if (t.local === 'row') {
      const rn = Number(a.r)
      if (cells || !Number.isSafeInteger(rn) || rn <= lastRow || rn > 5001) fail('行号非法或超过 5000 条用例')
      lastRow = rn; cells = []
    }
    if (t.local === 'c') {
      const ref = /^([A-Z])([1-9]\d*)$/.exec(a.r || '')
      if (!cells || cell || !ref || Number(ref[2]) !== lastRow || ref[1] > 'P') fail('单元格超出清单范围')
      const index = ref[1].charCodeAt(0)-65
      if (index in cells || !['n','s','inlineStr',undefined].includes(a.t)) fail('单元格重复或类型不支持')
      cell = {index, type:a.t, style:Number(a.s || 0), value:''}
    }
    if (cell && (t.local === 'v' || t.local === 't')) capture = true
  },s=>{if (capture && cell) {cell.value += s; if (cell.value.length > 8192) fail('单元格超过 8192 字符')}}, t=>{
    if (t.uri !== sheetNS) return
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
    if (t.local === 'row') {if (cells.some(Boolean)) rows.push(cells); cells = undefined}
  })
  if (rows.length < 2) fail('缺少表头或用例')
  const labels = Array.from(rows.shift(), s=>(s || '').trim())
  const poc = labels.length === 5 && labels.every(s=>pocHeaders.has(s))
  const baseline = labels.length === 7 && labels.every(s=>baselineHeaders.has(s))
  const columns = labels.map(s=>(baseline ? baselineHeaders : poc ? pocHeaders : headers).get(s)), names = new Set(columns)
  if (names.size !== columns.length || names.has(undefined) || (!baseline && !poc && (labels.length !== 6 || !['id','kind','title','dataset','scope','threshold'].every(x=>names.has(x))))) fail('需要七个唯一表头：模块、测试验证项、预置条件、测试步骤、预期结果、测试结果、执行时间；也支持旧五列及六列模板')
  const seen = new Set()
  return rows.map((row,i)=>{
    if (row.slice(columns.length).some(Boolean)) fail(`第 ${i+1} 条含无表头的值`)
    const raw = Object.fromEntries(columns.map((c,j)=>[c,row[j] || '']))
    const id = baseline ? `POC-${String(i+1).padStart(4,'0')}` : poc ? raw.id : raw.id.trim()
    if (!/^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,95}$/u.test(id) || seen.has(id) || !raw.title.trim()) fail(`第 ${i+1} 条编号重复、无效或缺少事项`)
    seen.add(id)
    if (poc || baseline) {
      if(!raw.module.trim()) fail(`第 ${i+1} 条缺少模块`)
      if(baseline) return {...raw,id,schema:'poc-v2',kind:kinds.get(raw.module.trim().toLowerCase()) || 'other',dataset:'',scope:'unspecified',threshold:null}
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

export async function parseCaseWorkbook(bytes) {
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > maxWorkbookBytes) fail('需要不超过 1 MiB 的 XLSX 文件')
  let zip
  try {
    zip = await yauzl.fromBufferPromise(Buffer.from(bytes), {strictFileNames:true})
    if (zip.entryCount > 40) fail('文件部件过多')
    const parts = new Map(); let total = 0
    for await (const e of zip.eachEntry()) {
      const name = e.fileName
      if (!allowPart.test(name) || parts.has(name) || e.isEncrypted() || ![0,8].includes(e.compressionMethod)) fail('仅接受单工作表、无宏、无附件的标准 XLSX 清单')
      if (e.uncompressedSize > 4*1024*1024 || total + e.uncompressedSize > maxExpanded) fail('解压大小超限')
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
    for (const p of ['[Content_Types].xml','_rels/.rels','xl/workbook.xml','xl/_rels/workbook.xml.rels','xl/worksheets/sheet1.xml']) if (!parts.has(p)) fail('缺少必要工作簿部件')
    let sheet, sheetId, workbookOK = false, rootRelOK = false, sheetRel, str = '', inText = false, cellXfs = false
    const shared = [], formats = new Map(), styles = []
    for (const [part,xml] of parts) {
      if (part === 'xl/worksheets/sheet1.xml') continue
      parseXml(xml,(t,a)=>{
        if (part === '[Content_Types].xml') {
          if (/macroenabled|vbaproject|activex/i.test(a.ContentType || '')) fail('不接受宏工作簿')
          if (a.PartName === '/xl/workbook.xml' && a.ContentType === workbookMime) workbookOK = true
        }
        if (part.endsWith('.rels') && t.local === 'Relationship') {
          if (!a.Target || /(?:^\w+:|\\|\.\.|^\/\/)/.test(a.Target)) fail('关系目标无效')
          if (part === '_rels/.rels' && a.Type?.endsWith('/officeDocument') && /^\/?xl\/workbook\.xml$/.test(a.Target)) rootRelOK = true
          if (part === 'xl/_rels/workbook.xml.rels' && a.Type?.endsWith('/worksheet') && ['worksheets/sheet1.xml','/xl/worksheets/sheet1.xml'].includes(a.Target)) sheetRel = a.Id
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
    if (!workbookOK || !rootRelOK || !sheetId || sheetRel !== sheetId) fail('工作簿与清单工作表的关系不正确')
    const percentStyles = new Set(styles.flatMap((id,i)=>[9,10].includes(id) || /%/.test((formats.get(id)||'').replace(/"[^"]*"|\\./g,'')) ? [i] : []))
    return {name:sheet,cases:table(parts.get('xl/worksheets/sheet1.xml'),shared,percentStyles)}
  } catch (error) { if (String(error.message).startsWith('用例 Excel：')) throw error; fail('不是有效的无宏 XLSX 清单') }
  finally {zip?.close()}
}
