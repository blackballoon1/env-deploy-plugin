import {chartType,chartXml,wordChart} from './delivery-charts.js'
import {storeZip} from '../../dsh/shared/delivery-zip.js'
import {pageTables} from './delivery-grid.js'
import type {ReportDocument as Delivery} from './report-reports'

const xml='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const word='http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const rel='http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const width=9638 // A4 minus two 1134-twip (20 mm) margins
const fonts='<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Microsoft YaHei"/>'

// Report values only appear in w:t; never interpolate them into a field, URL,
// relationship or style name. Keep tabs and manual line breaks as Word elements.
function text(value:string){
  const safe=value.replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu,'�')
    .replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
  const open='<w:t xml:space="preserve">'
  return open+safe.replace(/\r\n?|\n|\t/g,c=>`</w:t>${c==='\t'?'<w:tab/>':'<w:br/>'}${open}`)+'</w:t>'
}

const formats={
  Normal:[21,'22354A',false,0,100], Title:[40,'12334F',true,80,80],
  Subtitle:[23,'315B75',false,0,80], Meta:[18,'50697B',false,0,160],
  Heading1:[27,'10676B',true,230,110], Summary:[22,'12334F',true,60,100],
  HeadCell:[19,'FFFFFF',true,0,0], Cell:[19,'22354A',false,0,0], Note:[18,'435C70',false,0,55],
} as const
type Format=keyof typeof formats
function style(id:Format){
  const [size,color,bold,before,after]=formats[id]
  const name=id==='Heading1'?'heading 1':id
  const keep=['Title','Subtitle','Heading1','HeadCell'].includes(id)
  return `<w:style w:type="paragraph" w:styleId="${id}"${id==='Normal'?' w:default="1"':''}>
    <w:name w:val="${name}"/><w:next w:val="Normal"/><w:qFormat/>
    <w:pPr>${keep?'<w:keepNext/><w:keepLines/>':''}<w:widowControl/><w:wordWrap w:val="0"/>
      <w:spacing w:before="${before}" w:after="${after}" w:line="310" w:lineRule="auto"/>
      ${id==='Heading1'?'<w:outlineLvl w:val="0"/>':''}</w:pPr>
    <w:rPr>${fonts}${bold?'<w:b/>':''}<w:color w:val="${color}"/><w:sz w:val="${size}"/><w:lang w:val="en-US" w:eastAsia="zh-CN"/></w:rPr>
  </w:style>`
}
function paragraph(value:string,id:Format='Normal'){
  return `<w:p><w:pPr><w:pStyle w:val="${id}"/></w:pPr><w:r>${text(value)}</w:r></w:p>`
}

function table({headers,rows}:Delivery['sections'][number]['tables'][number]){
  // Fixed grid prevents a long model name from pushing other cells off-page.
  const weights=headers.map((label,index)=>{
    let longest=label.length
    for(const row of rows)longest=Math.max(longest,row[index].length)
    return Math.min(22,Math.max(10,longest))
  })
  const total=weights.reduce((sum,w)=>sum+w,0)
  const widths=weights.map(weight=>Math.floor(width*weight/total))
  widths[0]+=width-widths.reduce((sum,w)=>sum+w,0)
  function row(values:string[],index:number){
    const head=index===0,fill=head?'164660':index%2?'F0F6F8':'FFFFFF'
    const props=head?'<w:cantSplit/><w:tblHeader/>':values.every(s=>s.length<120&&!/[\r\n]/.test(s))?'<w:cantSplit/>':''
    return `<w:tr><w:trPr>${props}</w:trPr>${values.map((value,i)=>`<w:tc><w:tcPr>
      <w:tcW w:w="${widths[i]}" w:type="dxa"/><w:shd w:val="clear" w:fill="${fill}"/><w:vAlign w:val="center"/>
      </w:tcPr>${paragraph(value,head?'HeadCell':'Cell')}</w:tc>`).join('')}</w:tr>`
  }
  const margins=['top','left','bottom','right'].map(side=>`<w:${side} w:w="90" w:type="dxa"/>`).join('')
  return `<w:tbl><w:tblPr><w:tblW w:w="${width}" w:type="dxa"/>
    <w:tblBorders><w:bottom w:val="single" w:sz="6" w:color="B7D3D9"/><w:insideH w:val="single" w:sz="4" w:color="D6E4E9"/></w:tblBorders>
    <w:tblLayout w:type="fixed"/><w:tblCellMar>${margins}</w:tblCellMar></w:tblPr>
    <w:tblGrid>${widths.map(w=>`<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>
    ${[headers,...rows].map(row).join('')}</w:tbl><w:p><w:pPr><w:spacing w:line="95" w:lineRule="exact"/></w:pPr></w:p>`
}

function relationships(entries:Record<string,string>){
  return xml+`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${Object.entries(entries).map(([type,target])=>`<Relationship Id="${type}" Type="${rel}/${type.startsWith('chart')?'chart':type}" Target="${target}"/>`).join('')}</Relationships>`
}

export function makeDocx(report:Delivery):Uint8Array{
  const body=[paragraph(report.title,'Title'),paragraph(report.subtitle,'Subtitle'),paragraph(report.generated.startsWith('生成时间')?report.generated:`生成时间：${report.generated}`,'Meta')]
  if(report.summary.length)body.push(paragraph('测试摘要','Heading1'),...report.summary.map(s=>paragraph(s,'Summary')))
  const files:Record<string,string>={},links:Record<string,string>={}
  let index=0
  for(const section of report.sections){
    body.push(paragraph(section.heading,'Heading1'))
    for(const note of section.notes)body.push(paragraph(note))
    for(const curve of section.charts??[]){
      const name='chart'+(++index)
      links[name]='charts/'+name+'.xml'
      files['word/'+links[name]]=chartXml(curve)
      body.push(wordChart(index))
    }
    for(const data of section.tables)for(const grid of pageTables(data))body.push(table(grid))
  }
  if(report.footnotes.length)body.push(paragraph('报告说明','Heading1'),...report.footnotes.map(s=>paragraph(s,'Note')))
  const contentTypes={document:'document.main',styles:'styles',header:'header',footer:'footer'}
  return storeZip({
    ...files,
    '[Content_Types].xml':xml+`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      ${Object.keys(files).map(chartType).join('')}${Object.entries(contentTypes).map(([file,type])=>`<Override PartName="/word/${file}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${type}+xml"/>`).join('')}</Types>`,
    '_rels/.rels':relationships({officeDocument:'word/document.xml'}),
    'word/_rels/document.xml.rels':relationships({styles:'styles.xml',header:'header.xml',footer:'footer.xml',...links}),
    'word/styles.xml':xml+`<w:styles xmlns:w="${word}">${(Object.keys(formats) as Format[]).map(style).join('')}</w:styles>`,
    'word/header.xml':xml+`<w:hdr xmlns:w="${word}"><w:p><w:pPr><w:pStyle w:val="Note"/><w:pBdr><w:bottom w:val="single" w:sz="8" w:space="5" w:color="297E84"/></w:pBdr></w:pPr><w:r>${text('昇腾大模型   /   POC 测试报告')}</w:r></w:p></w:hdr>`,
    'word/footer.xml':xml+`<w:ftr xmlns:w="${word}"><w:p><w:pPr><w:pStyle w:val="Note"/><w:jc w:val="right"/></w:pPr>
      <w:r>${text('第 ')}</w:r><w:fldSimple w:instr="PAGE"/><w:r>${text(' 页，共 ')}</w:r><w:fldSimple w:instr="NUMPAGES"/><w:r>${text(' 页')}</w:r></w:p></w:ftr>`,
    'word/document.xml':xml+`<w:document xmlns:w="${word}" xmlns:r="${rel}"><w:body>${body.join('')}
      <w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/>
      <w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1361" w:right="1134" w:bottom="1361" w:left="1134" w:header="680" w:footer="680" w:gutter="0"/>
      </w:sectPr></w:body></w:document>`,
  })
}
