import type {Curve,ReportDocument} from './report-reports'
import {pageTables} from './delivery-grid.js'

// A4 dimensions in points. Rasterizing with the local font stack avoids sending
// report text to a conversion service or relying on viewer-specific CJK fonts.
const width=595.28,height=841.89,scale=2,margin=38,top=55,bottom=793
const content=width-2*margin,bodyHeight=bottom-top
const ink='#172f45',teal='#006f69',muted='#456077'
const limit='报告超过 PDF 导出上限，请缩小范围或分批导出。'

// Only fixed PDF operators and integer object IDs are emitted. Even untrusted
// table text is image data, never PDF syntax, links, scripts, or metadata.
function pdf(images:Uint8Array[],pixelsWide:number,pixelsHigh:number){
  const encoder=new TextEncoder(),parts:Uint8Array[]=[],offsets:number[]=[]
  let size=0
  function push(data:string|Uint8Array){
    const bytes=typeof data==='string'?encoder.encode(data):data
    parts.push(bytes);size+=bytes.length
  }
  function object(body:string,stream?:Uint8Array){
    offsets.push(size)
    push(`${offsets.length} 0 obj\n<< ${body}`)
    if(stream){
      push(` /Length ${stream.length} >>\nstream\n`);push(stream);push('\nendstream')
    }else push(' >>')
    push('\nendobj\n')
  }
  push('%PDF-1.4\n%');push(new Uint8Array([226,227,207,211,10]))
  object('/Type /Catalog /Pages 2 0 R')
  object(`/Type /Pages /Count ${images.length} /Kids [${images.map((_,i)=>`${4+2*i} 0 R`).join(' ')}]`)
  object('',encoder.encode(`q ${width} 0 0 ${height} 0 0 cm /PageImage Do Q`))
  for(const image of images){
    object(`/Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Contents 3 0 R /Resources << /XObject << /PageImage ${offsets.length+2} 0 R >> >>`)
    object(`/Type /XObject /Subtype /Image /Width ${pixelsWide} /Height ${pixelsHigh} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`,image)
  }
  const xref=size
  push(`xref\n0 ${offsets.length+1}\n0000000000 65535 f \n`)
  for(const offset of offsets)push(`${String(offset).padStart(10,'0')} 00000 n \n`)
  push(`trailer\n<< /Size ${offsets.length+1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`)
  const result=new Uint8Array(size)
  let cursor=0
  for(const part of parts){result.set(part,cursor);cursor+=part.length}
  return result
}

export async function makePdf(report:ReportDocument):Promise<Uint8Array>{
  const canvas=document.createElement('canvas')
  canvas.width=Math.round(width*scale);canvas.height=Math.round(height*scale)
  const ctx=canvas.getContext('2d',{alpha:false})
  if(!ctx)throw Error('当前浏览器不支持画布，无法导出 PDF。')
  const c=ctx,images:Uint8Array[]=[]
  c.scale(scale,scale);c.textBaseline='middle'
  let y=top,totalBytes=0,characters=0
  function font(size:number,bold=false){
    c.font=`${bold?600:400} ${size}px "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif`
  }
  function rect(x:number,t:number,w:number,h:number,color:string){c.fillStyle=color;c.fillRect(x,t,w,h)}
  function text(value:string,x:number,mid:number,color:string){c.fillStyle=color;c.fillText(value,x,mid)}
  function startPage(){
    rect(0,0,width+1,height+1,'#fff');rect(margin,24,4,12,teal)
    font(10,true);text('昇腾大模型   /   POC 测试',margin+10,30,ink)
    rect(margin,43,content,.7,'#b8cbd8');rect(margin,805,content,.7,'#b8cbd8')
    font(9);text('POC    /    测试结果与验收记录',margin,819,muted)
    const page=`第 ${images.length+1} 页`
    text(page,width-margin-c.measureText(page).width,819,muted);y=top
  }
  async function savePage(){
    if(images.length>=64)throw Error(limit)
    const url=canvas.toDataURL('image/jpeg',.94)
    if(!url.startsWith('data:image/jpeg;base64,'))throw Error('浏览器无法编码 PDF 页面。')
    const data=atob(url.slice(url.indexOf(',')+1))
    totalBytes+=data.length
    if(totalBytes>24*1024*1024)throw Error(limit)
    const bytes=new Uint8Array(data.length)
    for(let i=0;i<bytes.length;i++)bytes[i]=data.charCodeAt(i)
    images.push(bytes)
  }
  async function nextPage(){
    await savePage()
    if(images.length>=64)throw Error(limit)
    // Yield between pages and reuse the same backing bitmap throughout.
    await new Promise<void>(resolve=>setTimeout(resolve,0))
    startPage()
  }
  function lines(value:string,max:number){
    characters+=value.length+1
    if(value.length>16384||characters>200000)throw Error(limit)
    const result:string[]=[]
    for(const paragraph of value.replace(/\r\n?/g,'\n').split('\n')){
      let line=''
      for(const ch of paragraph){
        if(line&&c.measureText(line+ch).width>max){result.push(line);line=''}
        line+=ch
      }
      result.push(line)
    }
    return result
  }
  async function paragraph(value:string,size:number,color:string,bold=false,keep=0){
    if(!value)return
    const step=Math.ceil(size*1.65)
    font(size,bold)
    const wrapped=lines(value,content-2)
    if(y+Math.min(bodyHeight,wrapped.length*step+keep)>bottom&&y>top)await nextPage()
    for(const line of wrapped){
      if(y+step>bottom)await nextPage()
      font(size,bold);text(line,margin,y+step/2,color);y+=step
    }
    y+=5
  }
  async function charts(curves:Curve[]){
    const gap=10,w=(content-gap)/2,h=155
    for(let i=0;i<curves.length;i+=2){
      const pair=curves.slice(i,i+2)
      font(10,true)
      const titles=pair.map(chart=>lines(chart.title,w-18))
      const header=12+14*Math.max(...titles.map(t=>t.length))
      if(header+h>bodyHeight)throw Error(limit)
      if(y+header+h>bottom)await nextPage()
      pair.forEach(({points},j)=>{
        const left=margin+j*(w+gap),right=left+w-14,base=y+header+h-34
        const peak=Math.max(...points.map(p=>p.v??0))
        if(!peak||points.length<2)return
        rect(left,y,w,header+h,'#f1f7f9')
        font(10,true)
        titles[j].forEach((line,k)=>text(line,left+9,y+13+14*k,ink))
        font(8)
        const labels=[0,peak/2,peak].map(n=>String(+n.toPrecision(4)))
        const axis=left+13+Math.max(...labels.map(s=>c.measureText(s).width))
        labels.forEach((s,k)=>{
          const mid=base-k*54
          text(s,axis-5-c.measureText(s).width,mid,muted)
          rect(axis,mid,right-axis,.7,'#c6d9e0')
        })
        const step=(right-axis)/(points.length-1)
        const stride=Math.max(1,Math.ceil(Math.max(...points.map(p=>c.measureText(String(p.c)).width+6))/step))
        c.strokeStyle=teal;c.lineWidth=1.6
        points.forEach(({c:level,v},n)=>{
          const x=axis+n*step,prev=points[n-1]?.v
          if(v!=null){
            const mid=base-108*v/peak
            if(prev!=null){
              c.beginPath();c.moveTo(x-step,base-108*prev/peak);c.lineTo(x,mid);c.stroke()
            }
            c.beginPath();c.arc(x,mid,2.5,0,2*Math.PI);c.fillStyle=teal;c.fill()
          }
          const last=points.length-1
          if(n===last||(n%stride===0&&last-n>=stride)){
            const label=String(level)
            text(label,x-c.measureText(label).width/2,base+11,muted)
          }
        })
        text('并发',left+w/2-8,base+25,muted)
      })
      y+=header+h+gap
    }
  }
  async function table(headers:string[],rows:string[][]){
    if(rows.length>2500)throw Error('PDF 单表不超过 2500 行。')
    const pad=6,step=15,base=content/headers.length
    // Reserve a minimum width for short numeric cells and give the rest to text.
    font(9.5)
    const weights=headers.map((label,i)=>Math.max(45,...[label,...rows.slice(0,24).map(row=>row[i]??'')].map(v=>Math.min(210,c.measureText(v.slice(0,64)).width+pad*2))))
    const sum=weights.reduce((a,b)=>a+b,0),widths=weights.map(w=>base*.45+content*.55*w/sum)
    function wrap(row:string[],bold:boolean){
      font(9.5,bold)
      return row.map((cell,i)=>lines(cell,widths[i]-pad*2))
    }
    function draw(cells:string[][],from:number,n:number,index:number){
      const h=step*n+pad*2,head=index<0
      rect(margin,y,content,h,head?ink:index%2?'#eff5f8':'#f9fbfc')
      font(9.5,head)
      let x=margin
      cells.forEach((cell,i)=>{
        if(i)rect(x,y,.6,h,head?'#526b80':'#d2e0e8')
        cell.slice(from,from+n).forEach((s,j)=>text(s,x+pad,y+pad+(j+.5)*step,head?'#fff':ink))
        x+=widths[i]
      })
      y+=h;rect(margin,y-.6,content,.6,'#cfdee7')
    }
    const header=wrap(headers,true),count=Math.max(...header.map(col=>col.length)),headHeight=count*step+pad*2
    if(headHeight>bodyHeight/2)throw Error('PDF 表头过长，请缩短列标题。')
    const full=Math.floor((bodyHeight-headHeight-pad*2)/step)
    let headerNeeded=true
    for(const [index,row] of rows.entries()){
      const cells=wrap(row,false),length=Math.max(...cells.map(col=>col.length))
      let from=0
      while(from<length){
        const space=bottom-y-(headerNeeded?headHeight:0)-pad*2
        if(space<step||(length<=full&&space<length*step)){await nextPage();headerNeeded=true}
        if(headerNeeded){draw(header,0,count,-1);headerNeeded=false}
        const n=Math.min(length-from,Math.floor((bottom-y-pad*2)/step))
        draw(cells,from,n,index);from+=n
      }
    }
    if(!rows.length){
      if(y+headHeight+step+pad*2>bottom)await nextPage()
      draw(header,0,count,-1);draw([['暂无记录']],0,1,0)
    }
    y+=12
  }
  try{
    startPage()
    await paragraph(report.title,22,ink,true,40)
    await paragraph(report.subtitle,12,teal)
    await paragraph(report.generated,9,muted)
    for(const item of report.summary)await paragraph(item,11,ink)
    for(const section of report.sections){
      y+=6
      await paragraph(section.heading,14,teal,true,65)
      for(const note of section.notes)await paragraph(note,10,ink)
      if(section.charts?.length)await charts(section.charts)
      for(const data of section.tables)for(const {headers,rows} of pageTables(data))await table(headers,rows)
    }
    if(report.footnotes.length)await paragraph('说明',12,teal,true,24)
    for(const note of report.footnotes)await paragraph(note,9,muted)
    await savePage()
    return pdf(images,canvas.width,canvas.height)
  }finally{canvas.width=canvas.height=0}
}
