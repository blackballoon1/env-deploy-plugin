import {storeZip} from '../../dsh/shared/delivery-zip.js'
import type {ReportDocument} from './report-reports'

const main='http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const rel='http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const pkg='http://schemas.openxmlformats.org/package/2006/relationships'
const types='http://schemas.openxmlformats.org/package/2006/content-types'

function xml(value:string){
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g,'�')
    .replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&apos;')
}
function column(n:number){
  let value=''
  for(;n;n=Math.floor((n-1)/26))value=String.fromCharCode(65+(n-1)%26)+value
  return value
}
function worksheet(rows:string[][]){
  const body=rows.map((row,r)=>`<row r="${r+1}">${row.map((value,c)=>`<c r="${column(c+1)}${r+1}" t="inlineStr"${r===0?' s="1"':''}><is><t xml:space="preserve">${xml(value)}</t></is></c>`).join('')}</row>`).join('')
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="${main}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="18"/><sheetData>${body}</sheetData><autoFilter ref="A1:${column(Math.max(1,...rows.map(r=>r.length)))}${Math.max(1,rows.length)}"/></worksheet>`
}
function safeSheetName(value:string,used:Set<string>){
  const base=(value.replace(/[\\/?*:[\]]/g,' ').trim().slice(0,31)||'报告')
  let name=base,index=2
  while(used.has(name.toLocaleLowerCase())){
    const suffix=` ${index++}`
    name=base.slice(0,31-suffix.length)+suffix
  }
  used.add(name.toLocaleLowerCase())
  return name
}

/** Build a macro-free XLSX entirely in memory; report values are always literal text. */
export function makeXlsx(report:ReportDocument):Uint8Array{
  const used=new Set<string>()
  const sheets:{name:string;rows:string[][]}[]=[{name:safeSheetName('报告摘要',used),rows:[['项目','内容'],['报告名称',report.title],['报告说明',report.subtitle],['生成时间',report.generated],...report.summary.map((line,i)=>[`摘要 ${i+1}`,line]),...report.footnotes.map((line,i)=>[`说明 ${i+1}`,line])]}]
  for(const section of report.sections){
    const rows:string[][]=[[section.heading]]
    for(const note of section.notes)rows.push([note])
    for(const table of section.tables){
      rows.push([])
      rows.push(table.headers)
      rows.push(...table.rows)
    }
    sheets.push({name:safeSheetName(section.heading,used),rows})
  }
  const sheetRefs=sheets.map((s,i)=>`<sheet name="${xml(s.name)}" sheetId="${i+1}" r:id="rId${i+1}"/>`).join('')
  const workbook=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="${main}" xmlns:r="${rel}"><bookViews><workbookView/></bookViews><sheets>${sheetRefs}</sheets><calcPr calcId="191029"/></workbook>`
  const relationships=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${pkg}">${sheets.map((_,i)=>`<Relationship Id="rId${i+1}" Type="${rel}/worksheet" Target="worksheets/sheet${i+1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length+1}" Type="${rel}/styles" Target="styles.xml"/></Relationships>`
  const contentTypes=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="${types}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_,i)=>`<Override PartName="/xl/worksheets/sheet${i+1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`
  const styles=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="${main}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF164660"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`
  const files:Record<string,string>={'[Content_Types].xml':contentTypes,'_rels/.rels':`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${pkg}"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,'xl/workbook.xml':workbook,'xl/_rels/workbook.xml.rels':relationships,'xl/styles.xml':styles}
  sheets.forEach((sheet,i)=>files[`xl/worksheets/sheet${i+1}.xml`]=worksheet(sheet.rows))
  return storeZip(files)
}
