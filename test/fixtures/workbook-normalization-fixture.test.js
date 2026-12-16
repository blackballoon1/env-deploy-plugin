import {createRequire} from 'node:module'
import {writeFileSync,readFileSync} from 'node:fs'
import {Workbook} from 'exceljs'
import {minimumWorkbookRecords} from './workbook-normalization.test-data.js'

const require=createRequire(import.meta.url),fixture=process.argv[2]
const zip=require('yauzl'),crc=require('node:zlib').crc32
const wb=new Workbook(),ws=wb.addWorksheet('Sheet1')
for(const row of minimumWorkbookRecords)ws.addRow(row)
await wb.xlsx.writeFile(fixture)
// Rename the worksheet part to a normal, valid non-sheet1 name to exercise relationship traversal.
const input=readFileSync(fixture)
await new Promise((resolve,reject)=>zip.fromBuffer(input,{lazyEntries:true},(err,z)=>{
 if(err)return reject(err)
 const entries=[]
 z.readEntry();z.on('entry',e=>{const chunks=[];z.openReadStream(e,(e2,r)=>{if(e2)return reject(e2);r.on('data',b=>chunks.push(b));r.on('end',()=>{entries.push([e.fileName,Buffer.concat(chunks)]);z.readEntry()})})})
 z.on('end',()=>{
  const updated=entries.map(([name,body])=>[name.replace('sheet1.xml','sheet2.xml'),body.toString().replaceAll('worksheets/sheet1.xml','worksheets/sheet2.xml').replaceAll('sheet1.xml','sheet2.xml')])
  const local=[],central=[];let offset=0
  for(const [nameStr,content] of updated){const name=Buffer.from(nameStr),body=Buffer.from(content),l=Buffer.alloc(30),c=Buffer.alloc(46);l.writeUInt32LE(0x04034b50);l.writeUInt16LE(20,4);l.writeUInt32LE(crc(body),14);l.writeUInt32LE(body.length,18);l.writeUInt32LE(body.length,22);l.writeUInt16LE(name.length,26);c.writeUInt32LE(0x02014b50);c.writeUInt16LE(20,4);l.copy(c,6,4,30);c.writeUInt32LE(offset,42);local.push(l,name,body);central.push(c,name);offset+=l.length+name.length+body.length}
  const cd=Buffer.concat(central),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(updated.length,8);end.writeUInt16LE(updated.length,10);end.writeUInt32LE(cd.length,12);end.writeUInt32LE(offset,16);writeFileSync(fixture,Buffer.concat([...local,cd,end]));resolve()
 })
 z.on('error',reject)
}))
