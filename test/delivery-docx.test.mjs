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
