const drawing='http://schemas.openxmlformats.org/drawingml/2006'
const rel='http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const pkg='http://schemas.openxmlformats.org/package/2006/relationships'
const chart=drawing+'/chart'
const ns=`xmlns:a="${drawing}/main" xmlns:c="${chart}" xmlns:r="${rel}"`

// Literal series keep documents self-contained, with no external data links.
/** @param {import('./report-reports').Curve} curve */
export function chartXml({title,points}){
  const label=title.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
  const count=`<c:ptCount val="${points.length}"/>`
  const series=key=>points.map((p,i)=>Number.isFinite(p[key])?`<c:pt idx="${i}"><c:v>${p[key]}</c:v></c:pt>`:'').join('')
  const axis=(id,pos,cross)=>`<c:axId val="${id}"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="${pos}"/><c:crossAx val="${cross}"/>`
  return `<c:chartSpace ${ns}><c:chart>
    <c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="1200" b="1"/><a:t>${label}</a:t></a:r></a:p></c:rich></c:tx></c:title>
    <c:plotArea><c:layout/><c:lineChart><c:grouping val="standard"/>
    <c:ser><c:idx val="0"/><c:order val="0"/><c:tx><c:v>${label}</c:v></c:tx>
    <c:spPr><a:ln w="25400"><a:solidFill><a:srgbClr val="167899"/></a:solidFill></a:ln></c:spPr>
    <c:marker><c:symbol val="circle"/><c:size val="5"/></c:marker>
    <c:cat><c:strLit>${count}${series('c')}</c:strLit></c:cat>
    <c:val><c:numLit><c:formatCode>General</c:formatCode>${count}${series('v')}</c:numLit></c:val>
    <c:smooth val="0"/></c:ser><c:axId val="1"/><c:axId val="2"/></c:lineChart>
    <c:catAx>${axis(1,'b',2)}</c:catAx><c:valAx>${axis(2,'l',1)}</c:valAx>
    </c:plotArea><c:dispBlanksAs val="gap"/></c:chart></c:chartSpace>`
}
export function chartType(path){
  return `<Override PartName="/${path}" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`
}
function graphic(id){
  return `<a:graphic ${ns}><a:graphicData uri="${chart}"><c:chart r:id="chart${id}"/></a:graphicData></a:graphic>`
}
export function wordChart(id){
  return `<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
    <wp:extent cx="5800000" cy="2580000"/><wp:docPr id="${id}" name="Chart ${id}"/>${graphic(id)}
    </wp:inline></w:drawing></w:r></w:p>`
}
export function excelCharts(files,sheet,anchorsByRow){
  const relationships=items=>`<Relationships xmlns="${pkg}">${items}</Relationships>`
  files[`xl/worksheets/_rels/sheet${sheet}.xml.rels`]=relationships(`<Relationship Id="drawing" Type="${rel}/drawing" Target="../drawings/drawing${sheet}.xml"/>`)
  files[`xl/drawings/_rels/drawing${sheet}.xml.rels`]=relationships(anchorsByRow.map(({id})=>
    `<Relationship Id="chart${id}" Type="${rel}/chart" Target="../charts/chart${id}.xml"/>`).join(''))
  const anchors=anchorsByRow.map(({id,row})=>`<xdr:oneCellAnchor>
    <xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
    <xdr:ext cx="6400000" cy="2900000"/><xdr:graphicFrame>
    <xdr:nvGraphicFramePr><xdr:cNvPr id="${id}" name="Chart ${id}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>
    <xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>${graphic(id)}
    </xdr:graphicFrame><xdr:clientData/></xdr:oneCellAnchor>`).join('')
  files[`xl/drawings/drawing${sheet}.xml`]=`<xdr:wsDr xmlns:xdr="${drawing}/spreadsheetDrawing" ${ns}>${anchors}</xdr:wsDr>`
  return `<Override PartName="/xl/drawings/drawing${sheet}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`
}
