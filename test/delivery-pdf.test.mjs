import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {build} from 'esbuild'

const chrome=[process.env.CHROME_BIN,'C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/google-chrome','/usr/bin/chromium','/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p=>p&&existsSync(p))
const python=process.env.DSH_TEST_PYTHON
const run=promisify(execFile)

async function renderFixture(){
  const calls=[]
  const fillText=CanvasRenderingContext2D.prototype.fillText
  CanvasRenderingContext2D.prototype.fillText=function(value,x,y,...rest){
    if(x+this.measureText(value).width>559||y>824||x<35||y<20)throw Error('off page: '+value)
    calls.push(value)
    return fillText.call(this,value,x,y,...rest)
  }
  const row=['编号 001','性能验收结果','准确率 ≥ 80%','3.2 ms','中英文 mixed / a_long_unbroken_token_'.repeat(2)]
  const table={headers:['统计行号','场景','门槛','实测','备注'],rows:Array.from({length:12},()=>row)}
  const report={title:'昇腾大模型 POC 验收报告',subtitle:'精度与性能',generated:'2026-01-01',summary:['结果摘要','风险说明\n请复核'],sections:[{heading:'测试明细',notes:['只展示已核验记录'],tables:[table]}],footnotes:['结束标记']}
  const rejected=async bad=>{try{await makePdf(bad)}catch{return true}return false}
  const invalid=await rejected({...report,title:'a'.repeat(17000)})
  const incomplete=await rejected({...report,sections:[{heading:'测试',notes:[],tables:[{headers:['a'],rows:[['1','2']]}]}]})
  if(!invalid||!incomplete)throw Error('unbounded or malformed content accepted')
  const charts=Array.from({length:13},(_,i)=>({title:'并发曲线 '+i,points:[
    {c:1,v:9},{c:2,v:null},{c:4,v:6},{c:8,v:12},
  ]}))
  let dots=0,segments=0
  const proto=CanvasRenderingContext2D.prototype
  const {arc,lineTo}=proto
  proto.arc=function(...args){dots++;return arc.apply(this,args)}
  proto.lineTo=function(...args){segments++;return lineTo.apply(this,args)}
  await makePdf({...report,sections:[{heading:'性能',notes:[],charts,tables:[table]}]})
  proto.arc=arc;proto.lineTo=lineTo
  if(dots!==39||segments!==13||charts.some(chart=>!calls.includes(chart.title))||!calls.includes('统计行号')){
    throw Error('missing charts, bridged gaps or missing details')
  }
  table.rows.push(['长行','跨页验证','均值','—','甲'.repeat(1100)+'末'])
  calls.length=0
  const pdf=await makePdf(report)
  const rendered=calls.slice()
  const zip=await archive(report)
  calls.splice(0,calls.length,...rendered)
  let packed=''
  for(let i=0;i<zip.length;i+=8192)packed+=String.fromCharCode(...zip.subarray(i,i+8192))
  document.documentElement.setAttribute('data-archive',btoa(packed))
  let binary=''
  for(let i=0;i<pdf.length;i+=8192)binary+=String.fromCharCode(...pdf.subarray(i,i+8192))
  const count=token=>calls.filter(value=>value===token).length
  if(!calls.join('').includes('甲'.repeat(12))||calls.join('').split('甲').length!==1101||!calls.join('').includes('末')||count('结束标记')!==1||count('编号 001')!==12)throw Error('missing table content')
  document.title=`PASS ${count('统计行号')}`
  document.body.textContent=btoa(binary)
}

test('browser creates bounded Chinese A4 PDF with repeated headers, split cells and correct byte offsets',{skip:chrome?false:'Set CHROME_BIN to run browser PDF test'},async t=>{
  const dir=await mkdtemp(resolve('.poc-pdf-'))
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:4}))
  const script="import {archive} from './packages/testing/src/client/DeliveryPanel.tsx';import {makePdf} from './packages/testing/src/client/delivery-pdf.ts'; ("+renderFixture.toString()+")().catch(e=>document.title='FAIL '+e.message)"
  await build({stdin:{contents:script,resolveDir:resolve('.')},bundle:true,outfile:join(dir,'test.js')})
  const html=join(dir,'test.html')
  await writeFile(html,'<!doctype html><meta charset=utf-8><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'self\'"><title>WAIT</title><body><script src="test.js"></script>')
  const {stdout}=await run(chrome,['--headless','--disable-gpu','--disable-background-networking','--no-first-run',`--user-data-dir=${join(dir,'profile')}`,'--virtual-time-budget=10000','--dump-dom',pathToFileURL(html).href],{timeout:30000,maxBuffer:12*1024*1024})
  const title=stdout.match(/<title>(.*?)<\/title>/)?.[1]
  assert.match(title,/^PASS \d+$/)
  const bytes=Buffer.from(stdout.match(/<body>([A-Za-z0-9+/=]+)<\/body>/)[1],'base64')
  const data=bytes.toString('latin1')
  assert.ok(data.startsWith('%PDF-1.4'))
  const pages=Number(data.match(/\/Type \/Pages \/Count (\d+)/)[1])
  assert.ok(pages>=3);assert.equal(pages,Number(title.slice(5)))
  const xref=Number(data.match(/startxref\n(\d+)\n%%EOF\n$/)[1])
  const lines=data.slice(xref).split('\n')
  assert.equal(lines[0],'xref');assert.equal(lines[1],`0 ${4+2*pages}`)
  for(let id=1;id<=3+2*pages;id++)assert.ok(data.startsWith(`${id} 0 obj\n`,Number(lines[id+2].slice(0,10))))
  if(python){
    const file=join(dir,'report.pdf')
    await writeFile(file,bytes)
    const check=['from pypdf import PdfReader','import sys','reader=PdfReader(sys.argv[1],strict=True)','assert len(reader.pages)==int(sys.argv[2])','for page in reader.pages:','    assert abs(float(page.mediabox.width)-595.28)<0.01 and abs(float(page.mediabox.height)-841.89)<0.01','    assert page.get_contents().get_data().endswith(b"/PageImage Do Q")','    assert len(page.images)==1','    image=page.images[0].image','    assert image.size==(1191,1684) and image.getextrema()[0][0]<100'].join('\n')
    await run(python,['-B','-c',check,file,String(pages)])
    const zip=join(dir,'report.zip')
    await writeFile(zip,Buffer.from(stdout.match(/data-archive="([A-Za-z0-9+/=]+)"/)[1],'base64'))
    const verify=['import sys,zipfile,hashlib,json','z=zipfile.ZipFile(sys.argv[1])','assert z.testzip() is None','assert set(z.namelist())=={"report.xlsx","report.docx","report.pdf","evidence.json","SHA256SUMS"}','lines=z.read("SHA256SUMS").decode().splitlines()','assert len(lines)==4','for row in lines:','    digest,path=row.split()','    assert hashlib.sha256(z.read(path)).hexdigest()==digest','assert json.loads(z.read("evidence.json"))["title"].endswith("验收报告")'].join('\n')
    await run(python,['-B','-c',verify,zip])
  }else t.diagnostic('Set DSH_TEST_PYTHON with pypdf and Pillow for independent parse and image checks.')
})
