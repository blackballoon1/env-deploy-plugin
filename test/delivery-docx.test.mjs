import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {promisify} from 'node:util'
import yauzl from 'yauzl'
import {SaxesParser} from 'saxes'
import {makeDocx} from '../packages/testing/src/client/delivery-docx.ts'
import {build} from 'esbuild'

const fixture={title:'昇腾大模型 POC 测试报告',subtitle:'交付版',generated:'2026-12-18 02:00:00 UTC',
  summary:['绑定用例按运行计次。'],sections:[{heading:'性能观测',notes:['第一行\r\n第二行\t🧪\x00'],
    tables:[{headers:['轮次','模型','场景与数据集','证据结论','验收'],rows:Array.from({length:80},(_,i)=>[
      `${i+1}`,'M1','定长前缀对照 · 128K','耗时 1.5 s，延迟 < 2 s & 成功率 > 98%',i?'已测量':'</w:t><w:instrText>注入'])}]}],
  footnotes:['示例数据，仅用于测试。']}

async function parts(input){
  const zip=await promisify(yauzl.fromBuffer)(Buffer.from(input),{lazyEntries:true})
  const out={}
  try{
    for await(const entry of zip.eachEntry()){
      const stream=await promisify(zip.openReadStream.bind(zip))(entry)
      const chunks=[]
      for await(const chunk of stream)chunks.push(chunk)
      const value=Buffer.concat(chunks).toString('utf8')
      new SaxesParser({xmlns:true}).write(value).close()
      out[entry.fileName]=value
    }
    return out
  }finally{zip.close()}
}

test('native Word package preserves Chinese text, inert values, repeating table headers and A4 pagination',async()=>{
  const bytes=makeDocx({...fixture,raw:'PRIVATE_TOKEN'})
  assert.ok(bytes instanceof Uint8Array)
  assert.deepEqual(bytes,makeDocx(fixture))
  const entries=await parts(bytes)
  const document=entries['word/document.xml']
  assert.equal(Object.keys(entries).length,7)
  assert.doesNotMatch(Object.values(entries).join(''),/PRIVATE_TOKEN|TargetMode="External"|<w:instrText/)
  assert.match(document,/&lt;\/w:t&gt;&lt;w:instrText&gt;注入/)
  assert.match(document,/第一行.*<w:br\/>.*第二行.*<w:tab\/>.*🧪�/)
  assert.match(document,/w:pgSz w:w="11906" w:h="16838"/)
  assert.match(document,/w:tblHeader/)
  assert.equal(document.match(/<w:tr>/g)?.length,81)
  assert.match(entries['word/styles.xml'],/w:eastAsia="Microsoft YaHei"/)
  assert.match(entries['word/header.xml'],/昇腾大模型/)
  assert.match(entries['word/footer.xml'],/w:instr="PAGE".*w:instr="NUMPAGES"/)
  assert.match(entries['word/_rels/document.xml.rels'],/Target="footer.xml"/)
})

test('two filtered accuracy runs export the real seven-column overview and both scores',async()=>{
  const built=await build({entryPoints:['packages/testing/src/client/report-reports.ts'],bundle:true,format:'esm',write:false})
  const {reportDocument}=await import('data:text/javascript;base64,'+Buffer.from(built.outputFiles[0].contents).toString('base64'))
  const rows=[85,92].map(value=>({mode:'精度测试',dataset:'GSM8K',model:'PRIVATE_MODEL',state:'已完成',summary:`${value}%`,verified:true,
    acceptance:{passed:1,failed:0,measured:0,unverified:0},metrics:[{label:'准确率',value,unit:'%'}]}))
  const doc=(await parts(makeDocx(reportDocument(rows))))['word/document.xml']
  assert.equal(doc.split('</w:tbl>')[0].match(/<w:gridCol /g).length,7)
  assert.match(doc,/绑定用例[\s\S]*85%[\s\S]*92%[\s\S]*精度验收 1[\s\S]*精度验收 2/)
  assert.doesNotMatch(doc,/PRIVATE_MODEL/)
})

test('wide grids preserve every field and repeat the row key within A4 width',async()=>{
  const report=structuredClone(fixture)
  const headers=Array.from({length:70},(_,i)=>`字段${i}`)
  report.sections[0].tables=[{headers,rows:[headers.map((_,i)=>`值${i}`)]}]
  const doc=(await parts(makeDocx(report)))['word/document.xml']
  const tables=doc.match(/<w:tbl>[\s\S]*?<\/w:tbl>/g)
  for(const table of tables){
    assert.match(table,/>值0</)
    assert.equal([...table.matchAll(/<w:gridCol w:w="(\d+)"/g)].reduce((n,m)=>n+Number(m[1]),0),9638)
  }
  assert.deepEqual([...doc.matchAll(/>值([1-9]\d*)</g)].map(m=>Number(m[1])),headers.slice(1).map((_,i)=>i+1))
})

test('invalid grids fail before producing a misleading report',()=>{
  for(const headers of [[],['单列'],Array(6).fill('a')]){
    const report=structuredClone(fixture)
    report.sections[0].tables[0].headers=headers
    assert.throws(()=>makeDocx(report),/列数/)
  }
})

test('python-docx opens the generated report with the expected structure',{skip:!process.env.DSH_OFFICE_PYTHON},()=>{
  const code=`from io import BytesIO
from docx import Document
import sys, zipfile
data = BytesIO(sys.stdin.buffer.read())
assert zipfile.ZipFile(data).testzip() is None
doc = Document(data)
assert doc.paragraphs[0].text == '昇腾大模型 POC 测试报告'
assert 'POC' in doc.sections[0].header.paragraphs[0].text
assert 'NUMPAGES' in doc.sections[0].footer._element.xml
assert len(doc.tables[0].rows) == 81 and len(doc.tables[0].columns) == 5
assert doc.tables[0].cell(1,4).text == '</w:t><w:instrText>注入'
assert doc.tables[0].cell(80,0).text == '80'`
  const check=spawnSync(process.env.DSH_OFFICE_PYTHON,['-B','-X','utf8','-c',code],{input:makeDocx(fixture),encoding:'utf8'})
  assert.equal(check.status,0,check.error?.message??check.stderr)
})

import {makeXlsx} from '../packages/testing/src/client/delivery-xlsx.ts'
import {reportRows} from '../packages/testing/src/client/report-model.ts'
import {suiteLoad,schedule,verifyPoint} from '../packages/testing/dsh/domain/evalscope-suite.js'

test('Word and Excel keep verified SLA tables, first-round curves and missing cache gaps',async()=>{
  const built=await build({entryPoints:['packages/testing/src/client/report-reports.ts'],bundle:true,format:'esm',write:false})
  const {reportDocument}=await import('data:text/javascript;base64,'+Buffer.from(built.outputFiles[0].contents).toString('base64'))
  const load=suiteLoad({strategy:'sla',source:'gsm8k',levels:[4,8,16],ttft:10,cards:4,scenario:'three',lengths:[4096],weights:[100]})
  const it=schedule(load),rows=[]
  let next=it.next()
  while(!next.done){
    const p=next.value
    const stats={avg:6,p50:5,p90:8,p95:p.c===16?11:10,p99:12}
    const row=verifyPoint(load.suite,p,{ttft:stats,tpot:stats,e2e:stats,identity:'a'.repeat(64),
      count:p.count,concurrency:p.c,success:p.count,input:4096,buckets:[{tokens:4096,n:p.count,ttft:stats,tpot:stats}],
      output:100,rps:4,throughput:p.warm?999999:400,totalRate:1424,cache:p.c===8?null:25})
    rows.push(row)
    next=it.next(row)
  }
  const run={sessionId:'s',runId:'PRIVATE',modelConfig:'PRIVATE',location:'local',testType:'performance',engine:'evalscope',
    dataset:'evalscope_suite',performance:load,suiteResult:{rows},status:'completed',exitCode:0,createdAt:'2026-01-01'}
  const compact=reportDocument(reportRows([run],'s'))
  assert.equal(compact.sections[1].tables[0].headers.length,8)
  assert.doesNotMatch(JSON.stringify(compact),/端到端 ms p99|缓存 %|实际占比 %/)
  const doc=reportDocument(reportRows([run],'s'),[],new Date(),true)
  assert.equal(doc.sections[1].charts.length,12)
  for(const [dir,make] of [['word',makeDocx],['xl',makeXlsx]]){
    const files=await parts(make(doc)),xml=Object.values(files).join('')
    for(const name of ['复测波动','端到端 ms p99','8 / 单前缀 / 2','实际占比 %','超限','最高复核达标并发 8'])assert.ok(xml.includes(name),name)
    assert.doesNotMatch(xml,/PRIVATE|a{64}|999999/)
    const cache=files[dir+'/charts/chart4.xml']
    assert.match(cache,/<c:ptCount val="3"\/>/)
    assert.doesNotMatch(cache.split('<c:val>')[1].split('</c:val>')[0],/idx="1"/)
    for(let i=1;i<=12;i++){
      assert.ok(xml.includes('r:id="chart'+i+'"'))
      assert.ok(xml.includes('charts/chart'+i+'.xml"'))
    }
    if(dir==='xl')assert.ok(files['xl/worksheets/sheet1.xml'].includes('<drawing '))
  }
  rows.pop()
  assert.equal(reportDocument(reportRows([run],'s')).sections.length,1)
})
