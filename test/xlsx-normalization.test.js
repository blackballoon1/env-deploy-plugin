import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {crc32} from 'node:zlib'
import yauzl from 'yauzl'
import {builtinWorkbookPath,createCaseCatalog,maxWorkbookBytes} from '../packages/testing/dsh/case-catalog.js'
import {parseCaseWorkbook,resultWorkbook} from '../packages/testing/dsh/infrastructure/storage/case-workbook.js'
const rels='xl/worksheets/_rels/sheet1.xml.rels'
const relNS='http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const relationships=body=>`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`
const link=(url,type='hyperlink')=>relationships(`<Relationship Id="rId1" Type="${relNS}/${type}" TargetMode="External" Target="${url}"/>`)

test('sheet relationships keep cell labels and strip web links from result workbooks',async()=>{
  const empty=await rewriteWorkbook(e=>e.set(rels,relationships('')))
  const original=await parseCaseWorkbook(empty)
  const bytes=await rewriteWorkbook(e=>{
    e.set(rels,link('https://example.org/info'))
    const path='xl/worksheets/sheet1.xml'
    e.set(path,e.get(path).replace('</worksheet>',`<hyperlinks xmlns:r="${relNS}"><hyperlink ref="B2" r:id="rId1"/></hyperlinks></worksheet>`))
  })
  assert.deepEqual(await parseCaseWorkbook(bytes),original)
  const output=await resultWorkbook(bytes,{...original,version:'v'},{catalogVersion:'v',rows:original.cases.map(({id})=>({id,state:'pending',verdict:null}))})
  const zip=await yauzl.fromBufferPromise(Buffer.from(output))
  for await(const entry of zip.eachEntry()){
    assert.notEqual(entry.fileName,rels)
    const chunks=[]
    for await(const chunk of await zip.openReadStreamPromise(entry))chunks.push(chunk)
    assert.doesNotMatch(Buffer.concat(chunks).toString(),/example\.org|<hyperlinks?\b/)
  }
  zip.close()
  assert.equal((await parseCaseWorkbook(output)).cases.length,original.cases.length)
})
test('reject unrelated sheet relationships, local files and external data',async()=>{
  for(const [name,xml] of [[rels.replace('sheet1','sheet2'),relationships('')],[rels,link('file:///x')],[rels,link('https://example.org','externalLink')]]){
    await assert.rejects(parseCaseWorkbook(await rewriteWorkbook(e=>e.set(name,xml))),/工作表关系/)
  }
})
async function rewriteWorkbook(change){
 const zip=await yauzl.fromBufferPromise(await readFile(builtinWorkbookPath)),entries=new Map()
 for await(const e of zip.eachEntry()){const chunks=[];for await(const b of await zip.openReadStreamPromise(e))chunks.push(b);entries.set(e.fileName,Buffer.concat(chunks).toString('utf8'))}zip.close();change(entries)
 const pieces=[],directory=[];let offset=0
 for(const [name,text] of entries){const n=Buffer.from(name),body=Buffer.from(text),l=Buffer.alloc(30),c=Buffer.alloc(46);l.writeUInt32LE(0x04034b50);l.writeUInt16LE(20,4);l.writeUInt32LE(crc32(body),14);l.writeUInt32LE(body.length,18);l.writeUInt32LE(body.length,22);l.writeUInt16LE(n.length,26);c.writeUInt32LE(0x02014b50);c.writeUInt16LE(20,4);l.copy(c,6,4,30);c.writeUInt32LE(offset,42);pieces.push(l,n,body);directory.push(c,n);offset+=l.length+n.length+body.length}
 const cd=Buffer.concat(directory),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(entries.size,8);end.writeUInt16LE(entries.size,10);end.writeUInt32LE(cd.length,12);end.writeUInt32LE(offset,16);return Buffer.concat([...pieces,cd,end])
}
async function renamedSheet(name,target){return rewriteWorkbook(entries=>{const old='xl/worksheets/sheet1.xml',part='xl/worksheets/'+name+'.xml';if(part!==old){entries.set(part,entries.get(old));entries.delete(old)}entries.set('[Content_Types].xml',entries.get('[Content_Types].xml').replace('/'+old,'/'+part));entries.set('xl/_rels/workbook.xml.rels',entries.get('xl/_rels/workbook.xml.rels').replace('Target="/xl/worksheets/sheet1.xml"',`Target="${target}"`))})}
test('accept standard single-sheet XLSX with different worksheet filenames and relation targets',async()=>{for(const [n,t] of [['sheet2','/xl/worksheets/sheet2.xml'],['sheet9','worksheets/sheet9.xml'],['sheet1','/xl/worksheets/sheet1.xml']]){const r=await parseCaseWorkbook(await renamedSheet(n,t));assert.equal(r.cases.length,5);assert.equal(r.cases[1].title,'AIME 2024 全量精度测量')}})
test('rejects multi-sheet workbooks even when sheets are normal',async()=>{const b=await rewriteWorkbook(e=>{const x=e.get('xl/worksheets/sheet1.xml');e.set('xl/worksheets/sheet2.xml',x);e.set('[Content_Types].xml',e.get('[Content_Types].xml').replace('</Types>','<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'));e.set('xl/workbook.xml',e.get('xl/workbook.xml').replace('</sheets>','<sheet name="Second" sheetId="2" r:id="rId9"/></sheets>'));e.set('xl/_rels/workbook.xml.rels',e.get('xl/_rels/workbook.xml.rels').replace('</Relationships>','<Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml" Id="rId9"/></Relationships>'))});await assert.rejects(parseCaseWorkbook(b),/仅支持一个/)})
test('uses the 10 MiB upload limit',async()=>{assert.equal(maxWorkbookBytes,10*1024*1024);await assert.rejects(parseCaseWorkbook(Buffer.alloc(maxWorkbookBytes+1)),/10 MiB/)})
test('renamed single-sheet workbook can be previewed by the case catalog',async t=>{const d=await mkdtemp(join(tmpdir(),'xlsx-normalized-'));t.after(()=>rm(d,{recursive:true,force:true}));const c=createCaseCatalog(d),r=await c.preview('s',await renamedSheet('sheet3','/xl/worksheets/sheet3.xml'),'normalized.xlsx');assert.equal(r.cases.length,5);assert.equal(r.recommendations.length,5)})
