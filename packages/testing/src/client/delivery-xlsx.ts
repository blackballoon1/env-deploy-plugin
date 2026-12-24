import {chartType,chartXml,excelCharts} from './delivery-charts.js'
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
const cellStyles={title:1,note:2,head:3,data:4}
const edges=['left','right','top','bottom'].map(side=>
  `<${side} style="thin"><color rgb="FFCBD9E2"/></${side}>`).join('')
const styles=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="${main}">
  <fonts count="3">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><color rgb="FFFFFFFF"/><sz val="12"/><name val="Calibri"/></font>
    <font><b/><color rgb="FF164660"/><sz val="11"/><name val="Calibri"/></font>
  </fonts>
  <fills count="4">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF164660"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFE9F2F7"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>${edges}<diagonal/></border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="5">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1">
      <alignment horizontal="left" indent="1" vertical="center"/>
    </xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1">
      <alignment vertical="center" wrapText="1"/>
    </xf>
    <xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">
      <alignment horizontal="center" vertical="center" wrapText="1"/>
    </xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1">
      <alignment vertical="center" wrapText="1"/>
    </xf>
  </cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`


// Stack the entire report on a single sheet. Reserve physical rows for each
// floating chart so subsequent tables stay below it when the file opens.
export function makeXlsx(report:ReportDocument):Uint8Array{
  const files:Record<string,string>={'xl/styles.xml':styles}
  const rows:string[]=[],merges:string[]=[],anchors:{id:number;row:number}[]=[]
  let overrides='',number=0
  const lengths=(s:string)=>s.replace(/[^\x00-\x7f]/g,'xx').length
  function add(values:string[],kind:'title'|'note'|'head'|'data'='note'){
    const line=++number
    const merged=kind==='title'||kind==='note'
    const style=cellStyles[kind]
    if(merged)merges.push(`<mergeCell ref="A${line}:G${line}"/>`)
    const cells=values.map((v,i)=>{
      const ref=column(i+1)+line
      // Numeric measurements can be sorted and calculated. Arbitrary strings
      // (including anything starting with "=") never become formulas.
      if(kind==='data'&&/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(v)&&v.length<=15){
        return `<c r="${ref}" s="${style}" t="n"><v>${v}</v></c>`
      }
      return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`
    })
    const lines=Math.max(1,...values.map(v=>Math.ceil(lengths(v)/(merged?114:16))))
    const height=kind==='title'?27:Math.min(405,lines*17+7)
    rows.push(`<row r="${line}" ht="${height}" customHeight="1">${cells.join('')}</row>`)
  }
  add([report.title],'title')
  add([report.subtitle+' · '+report.generated])
  report.summary.forEach(v=>add([v]))
  for(const section of report.sections){
    number++
    add([section.heading],'title')
    section.notes.forEach(v=>add([v]))
    for(const curve of section.charts??[]){
      const id=anchors.length+1,path=`xl/charts/chart${id}.xml`
      files[path]=chartXml(curve)
      overrides+=chartType(path)
      anchors.push({id,row:number})
      number+=14
    }
    for(const table of section.tables){
      add(table.headers,'head')
      for(const values of table.rows)add(values,'data')
      number++
    }
  }
  if(report.footnotes.length)add(['报告说明'],'title')
  report.footnotes.forEach(v=>add([v]))
  if(anchors.length)overrides+=excelCharts(files,1,anchors)
  const links=(items:string[][])=>`<Relationships xmlns="${pkg}">${items.map(([type,target],i)=>`<Relationship Id="rId${i+1}" Type="${rel}/${type}" Target="${target}"/>`).join('')}</Relationships>`
  files['_rels/.rels']=links([['officeDocument','xl/workbook.xml']])
  files['xl/_rels/workbook.xml.rels']=links([['worksheet','worksheets/sheet1.xml'],['styles','styles.xml']])
  files['xl/workbook.xml']=`<workbook xmlns="${main}" xmlns:r="${rel}"><bookViews><workbookView/></bookViews><sheets><sheet name="测试报告" sheetId="1" r:id="rId1"/></sheets></workbook>`
  files['[Content_Types].xml']=`<Types xmlns="${types}">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="xml" ContentType="application/xml"/>
    <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
    <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
    <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${overrides}</Types>`
  files['xl/worksheets/sheet1.xml']=`<worksheet xmlns="${main}" xmlns:r="${rel}">
    <sheetViews><sheetView workbookViewId="0" showGridLines="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
    <sheetFormatPr defaultRowHeight="18" defaultColWidth="20"/>
    <sheetData>${rows.join('')}</sheetData><mergeCells count="${merges.length}">${merges.join('')}</mergeCells>
    ${anchors.length?'<drawing r:id="drawing"/>':''}</worksheet>`
  return storeZip(files)
}
