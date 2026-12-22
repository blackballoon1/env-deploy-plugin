import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {crc32} from 'node:zlib'
import yauzl from 'yauzl'
import {evaluationBindings} from '../packages/testing/dsh/evaluation-api.js'
import {SaxesParser} from 'saxes'
import {legacyBuiltinWorkbookPath,templateWorkbookPath,builtinExecutionRow,createCaseCatalog,maxWorkbookBytes} from '../packages/testing/dsh/case-catalog.js'

// Create stored (uncompressed) XML test variants of the genuine editable baseline.
async function variant(change, path=legacyBuiltinWorkbookPath) {
  const zip = await yauzl.fromBufferPromise(await readFile(path))
  const entries = new Map()
  for await(const e of zip.eachEntry()) {
    const chunks=[]; for await(const b of await zip.openReadStreamPromise(e)) chunks.push(b)
    entries.set(e.fileName,Buffer.concat(chunks).toString())
  }
  zip.close(); change(entries)
  const pieces=[],directory=[]; let offset=0
  for(const [name,s] of entries) {
    const n=Buffer.from(name), body=Buffer.from(s), l=Buffer.alloc(30), c=Buffer.alloc(46)
    l.writeUInt32LE(0x04034b50); l.writeUInt16LE(20,4); l.writeUInt32LE(crc32(body),14); l.writeUInt32LE(body.length,18); l.writeUInt32LE(body.length,22); l.writeUInt16LE(n.length,26)
    c.writeUInt32LE(0x02014b50); c.writeUInt16LE(20,4); l.copy(c,6,4,30); c.writeUInt32LE(offset,42)
    pieces.push(l,n,body); directory.push(c,n); offset+=l.length+n.length+body.length
  }
  const cd=Buffer.concat(directory), end=Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.size,8); end.writeUInt16LE(entries.size,10); end.writeUInt32LE(cd.length,12); end.writeUInt32LE(offset,16)
  return Buffer.concat([...pieces,cd,end])
}
const ws='xl/worksheets/sheet1.xml'
async function worksheet(bytes){
  const zip=await yauzl.fromBufferPromise(Buffer.from(bytes))
  try{
    for await(const e of zip.eachEntry())if(e.fileName===ws){
      const data=[]
      for await(const chunk of await zip.openReadStreamPromise(e))data.push(chunk)
      const xml=Buffer.concat(data).toString()
      new SaxesParser({xmlns:true}).write(xml).close()
      return xml
    }
  }finally{zip.close()}
}
async function customSheet(rows,merges=''){
  const data=rows.map((values,i)=>`<row r="${i+1}">${Object.entries(values).map(([col,v])=>`<c r="${col}${i+1}" t="inlineStr"><is><t>${v}</t></is></c>`).join('')}</row>`).join('')
  return variant(parts=>parts.set(ws,`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${data}</sheetData>${merges}</worksheet>`))
}
const resultsFor=catalog=>({catalogVersion:catalog.version,rows:catalog.cases.map((c,i)=>({id:c.id,state:i?'pending':'completed',verdict:i?null:'passed'}))})
test('customer sheet maps aliases, merged modules, title rows and wide columns without losing the original',async t=>{
  const [catalogs]=await store(t)
  const file=await customSheet([{A:'客户验收计划'}, {},{A:'序号',B:' *用例 名称（必填）',D:'所属模块',E:'前置条件',F:'Test Steps',G:'期望结果',H:'实际结果',AA:'备注'},
    {A:'100',B:'性能测试 A',D:'性能',E:'联网',F:'请求',G:'正常',H:'客户填写',AA:'保留原文'},{A:'200',B:'性能测试 B'}],
    '<mergeCells count="1"><mergeCell ref="D4:D5"/></mergeCells>')
  const draft=await catalogs.preview('one',file)
  assert.deepEqual(draft.importInfo.columns,[3,1,4,5,6,7,-1])
  assert.equal(draft.importInfo.row,3)
  assert.equal(draft.cases[1].module,'性能')
  assert.deepEqual(draft.cases[0],{module:'性能',title:'性能测试 A',preconditions:'联网',steps:'请求',expectedResult:'正常',result:'客户填写',executedAt:'',id:'POC-0001',schema:'poc-v2',kind:'performance',scope:'unspecified',threshold:null,dataset:''})
  await catalogs.activate('one',draft.version)
  const xml=await worksheet(await catalogs.exportResults('one',resultsFor(draft)))
  assert.match(xml,/保留原文/)
  assert.doesNotMatch(xml,/r="AB1"/)
  assert.match(xml,/r="AB3".*POC 执行状态/)
  assert.match(xml,/r="AC4"[^>]*><is><t>通过/)
  assert.match(xml,/r="AB5"[^>]*><is><t>待执行/)
})
test('unrecognized or ambiguous headers prompt for mapping; revisions and exported rows bind the selected columns',async t=>{
  const [catalogs,dir]=await store(t)
  const bytes=await customSheet([{A:'检查对象',B:'测试结果',C:'执行结果'},{A:'服务健康',B:'旧记录',C:'新记录'}])
  const api=evaluationBindings({configs:()=>[],list:async()=>[]},new Map(),{catalogs,projects:{resolve:async()=>({key:'p'}),members:async()=>['one']}})
  const preview=mapping=>api.resource(new Request('http://localhost/evaluations?sessionId=one&action=preview'+(mapping?'&mapping='+mapping:''),{method:'POST',headers:{origin:'http://localhost','content-type':'application/octet-stream'},body:bytes}))
  const response=await preview()
  assert.equal(response.status,422)
  assert.deepEqual((await response.json()).importInfo.ambiguous,['测试结果'])
  assert.equal((await catalogs.active('p')).source,'builtin')
  assert.equal((await preview('1,-1,0,-1,-1,-1,0,-1')).status,400)
  assert.equal((await preview('1,-1,8,-1,-1,-1,1,-1')).status,400)
  const first=await (await preview('1,-1,0,-1,-1,-1,1,-1')).json()
  const second=await (await preview('1,-1,0,-1,-1,-1,2,-1')).json()
  assert.notEqual(first.version,second.version)
  assert.equal(first.cases[0].result,'旧记录')
  assert.equal(second.cases[0].result,'新记录')
  assert.equal(second.cases[0].module,'未分类')
  await catalogs.activate('p',second.version)
  const xml=await worksheet(await createCaseCatalog(dir).exportResults('p',resultsFor(second)))
  assert.match(xml,/旧记录.*新记录.*已完成/)
  const minimal=await catalogs.preview('p',await customSheet([{A:'测试项'},{A:'可用性'}]))
  assert.equal(minimal.cases[0].steps,'')
  assert.equal(minimal.cases[0].module,'未分类')
  await assert.rejects(catalogs.preview('p',await customSheet([{A:'用例名称',B:'执行结果'},{B:'未测试'}])),/第 2 行/)
})
test('chat import can request header analysis and retry with an explicit mapping before activation',async t=>{
  const [catalogs,dir]=await store(t)
  await writeFile(join(dir,'customer.xlsx'),await customSheet([{A:'业务域',B:'核验目标'},{A:'性能',B:'测时延'}]))
  const api=evaluationBindings({configs:()=>[],list:async()=>[]},new Map(),{catalogs,projects:{resolve:async()=>({key:'p',directory:dir})}})
  const tool=api.tool({tools:{register:x=>x}})
  const preview=columnMapping=>tool.execute({action:'import_preview',file:'./customer.xlsx',columnMapping},{agent:{session:{id:'one'}}})
  const request=await preview()
  assert.equal(request.status,'mapping_required')
  assert.deepEqual(request.importInfo.labels,['业务域','核验目标'])
  const draft=await preview([1,0,1,-1,-1,-1,-1,-1])
  assert.equal(draft.cases[0].title,'测时延')
  assert.equal((await catalogs.active('p')).source,'builtin')
})
test('result copy binds active upload and model, preserves customer fields and rejects stale or supplied results',async t=>{
  const [catalogs,dir]=await store(t)
  const original=await variant(m=>m.set(ws,m.get(ws).replace('</sheetData>','<row r="12"/></sheetData>')),templateWorkbookPath)
  const upload=await catalogs.preview('p',original,'customer.xlsx')
  await catalogs.activate('p',upload.version)
  const api=evaluationBindings({configs:()=>['demo'],list:async()=>[]},new Map(),{catalogs,
    projects:{resolve:async()=>({key:'p'}),members:async()=>['one']},
    records:{list:async()=>[{caseId:upload.cases[0].id,method:'manual',state:'completed',verdict:'failed',at:'2026-01-01',note:'PRIVATE'}]}})
  const request=patch=>api.resource(new Request('http://localhost/evaluations',{method:'POST',headers:{origin:'http://localhost','content-type':'application/json'},
    body:JSON.stringify({action:'export_results',sessionId:'one',modelConfig:'demo',catalogVersion:upload.version,...patch})}))
  for(const patch of [{modelConfig:'other'},{catalogVersion:'stale'},{rows:[]}])assert.equal((await request(patch)).status,400)
  const response=await request({})
  assert.equal(response.status,200)
  const xml=await worksheet(await response.arrayBuffer())
  assert.match(xml,/r="I2"[^>]*><is><t>未通过/)
  assert.match(xml,/r="H3"[^>]*><is><t>待执行/)
  assert.doesNotMatch(xml,/PRIVATE|r="H12"/)
  const [owner]=await readdir(join(dir,'case-catalogs'))
  const file=join(dir,'case-catalogs',owner,upload.version+'.xlsx')
  assert.deepEqual(await readFile(file),original)
  await writeFile(file,'damaged')
  assert.equal((await request({})).status,400)
})
async function store(t) {const dir=await mkdtemp(join(tmpdir(),'catalog-'));t.after(()=>rm(dir,{recursive:true,force:true}));return [createCaseCatalog(dir),dir]}

test('baseline, isolated preview, explicit activation, immutable original, restart and restore',async t=>{
  const [catalog,dir]=await store(t), original=await readFile(legacyBuiltinWorkbookPath)
  const base=await catalog.active('one'); assert.equal(base.source,'builtin');assert.equal(base.cases[0].scope,'full');assert.equal(base.cases[0].threshold,80);assert.deepEqual(base.cases.map(c=>c.kind),['accuracy','accuracy','performance','stability','reliability'])
  assert.deepEqual(base.cases.slice(0,2).map(c=>[c.id,c.dataset,c.scope,c.threshold]),[['ACC-GSM8K','gsm8k','full',80],['ACC-AIME2024','aime2024','full',null]])
  const upload=await catalog.preview('one',original,'C:\\fakepath\\客户.xlsx');assert.equal(upload.source,'uploaded');assert.equal(upload.name,'客户.xlsx');assert.ok(upload.cases.every(c=>c.threshold===null && c.dataset==='' && c.scope==='unspecified'));assert.equal(upload.cases[0].result,base.cases[0].expectedResult);assert.equal(upload.cases[0].schema,'poc-v1')
  assert.deepEqual(await catalog.active('one'),base);await assert.rejects(catalog.activate('other',upload.version));await assert.rejects(catalog.activate('../other','builtin'))
  await catalog.activate('one',upload.version);assert.deepEqual(await createCaseCatalog(dir).active('one'),upload)
  const [owner]=await readdir(join(dir,'case-catalogs'));assert.deepEqual(await readFile(join(dir,'case-catalogs',owner,upload.version+'.xlsx')),original)
  assert.deepEqual(await catalog.activate('one','builtin'),base);assert.deepEqual(await catalog.activate('one',upload.version),upload)
})
test('confirmed performance rules create immutable project-scoped versions, never modify the source workbook',async t=>{
  const [catalog,dir]=await store(t)
  const rule={dataset:'gsm8k',inputLength:'natural',concurrency:4,numPrompts:32,metrics:['ttft_p95'],thresholds:[{metric:'ttft_p95',op:'<=',value:500}]}
  const bytes=await variant(m=>m.set(ws,m.get(ws).replace('PERF-001','PERF-APP').replace(/(<c r="D4"[^>]*><is><t>)[^<]*/, '$1GSM8K 自然长度，4 并发 32 请求，记录 P95 首 token 延迟。')))
  const owner='project',row=c=>c.cases.find(x=>x.id==='PERF-APP'),base=await catalog.active(owner)
  await assert.rejects(catalog.previewPerformanceRule(owner,base.version,'PERF-001',rule))
  const original=await catalog.preview(owner,bytes,'app.xlsx');await catalog.activate(owner,original.version)
  await assert.rejects(catalog.previewPerformanceRule(owner,base.version,'PERF-APP',rule))
  await assert.rejects(catalog.previewPerformanceRule(owner,original.version,'ACC-GSM8K',rule))
  await assert.rejects(catalog.previewPerformanceRule(owner,original.version,'PERF-APP',{...rule,fixedOutput:64}))
  const proposal=await catalog.previewPerformanceRule(owner,original.version,'PERF-APP',rule)
  const alternative=await catalog.previewPerformanceRule(owner,original.version,'PERF-APP',{...rule,numPrompts:16})
  assert.equal(row(await catalog.active(owner)).performanceRule,undefined)
  assert.deepEqual(row(proposal).performanceRule,rule)
  await assert.rejects(catalog.activate('other',proposal.version))
  await catalog.activate(owner,proposal.version)
  const copy=await catalog.exportResults(owner,{catalogVersion:proposal.version,rows:proposal.cases.map(({id})=>({id,state:'completed',verdict:'passed'})).reverse()})
  assert.match(await worksheet(copy),/r="G4"[^>]*><is><t>通过/)
  assert.deepEqual(row(await createCaseCatalog(dir).active(owner)).performanceRule,rule)
  await assert.rejects(catalog.activate(owner,alternative.version),/旧清单/)
  assert.equal(row(await catalog.activate(owner,original.version)).performanceRule,undefined)
})
test('unknown modules and operational text are preserved verbatim, never interpreted',async t=>{
  const [catalog]=await store(t)
  const bytes=await variant(e=>e.set(ws,e.get(ws).replace(/(<c r="B2"[^>]*><is><t>)[^<]*/, '$1 自定义模块 ').replace(/(<c r="D2"[^>]*><is><t>)[^<]*/, '$1  GSM8K FULL\n 100% ').replace(/(<c r="E2"[^>]*><is><t>)[^<]*/, '$1通过 100%')))
  const [row]=(await catalog.preview('one',bytes)).cases
  assert.equal(row.kind,'other');assert.equal(row.module,' 自定义模块 ');assert.equal(row.steps,'  GSM8K FULL\n 100% ');assert.equal(row.result,'通过 100%');assert.equal(row.threshold,null);assert.equal(row.dataset,'');assert.equal(row.scope,'unspecified')
})
test('builtin execution contract must match every definition field exactly',async t=>{
  const [catalog]=await store(t);const [row]=(await catalog.active('one')).cases
  assert.equal(row.dataset,'gsm8k');for(const key of ['id','title','module','steps','expectedResult','result','preconditions','executedAt']){
    const changed=builtinExecutionRow({...row,[key]:row[key]+' '});assert.equal(changed.dataset,'');assert.equal(changed.threshold,null);assert.equal(changed.scope,'unspecified')
  }
})
test('legacy six columns and activated pre-upgrade manifest preserve original explicit execution fields', async t=>{
  const [catalog,dir]=await store(t), bytes=await readFile(new URL('./fixtures/evaluation-acceptance.xlsx',import.meta.url))
  const upload=await catalog.preview('one',bytes),row=upload.cases[0];assert.equal(row.schema,'legacy-v1');assert.equal(row.threshold,85);assert.equal(row.scope,'full');assert.equal(row.dataset,'gsm8k');assert.equal(row.steps,'')
  await catalog.activate('one',upload.version);const [owner]=await readdir(join(dir,'case-catalogs'))
  const old={...upload,cases:upload.cases.map(({schema,module,steps,result,...legacy})=>legacy)}
  await writeFile(join(dir,'case-catalogs',owner,upload.version+'.json'),JSON.stringify(old));const restored=await createCaseCatalog(dir).active('one');assert.equal(restored.version,old.version);assert.equal(restored.cases[0].module,'精度');assert.equal(restored.cases[0].schema,'legacy-v1');assert.equal(restored.cases[0].threshold,85)
})
test('rejects malformed files, macros, external targets, DTD, formulas, duplicates and oversized data without changing active',async t=>{
  const [catalog]=await store(t)
  for(const bytes of [Buffer.from('hello'),Buffer.alloc(maxWorkbookBytes+1),
    ...await Promise.all([
      m=>m.set('xl/vbaProject.bin','extra'),
      m=>m.set('_rels/.rels',m.get('_rels/.rels').replace('<Relationship ','<Relationship TargetMode="External" ')),
      m=>m.set(ws,'<!DOCTYPE worksheet>'+m.get(ws)),
      m=>m.set(ws,m.get(ws).replace('<is>','<f>1+1</f><is>')),
      m=>m.set(ws,m.get(ws).replace('ACC-AIME2024','ACC-GSM8K')),
      m=>m.set(ws,m.get(ws).replace('r="D2"','r="XFD2"'))
    ].map(change=>variant(change)))]) await assert.rejects(catalog.preview('one',bytes))
  assert.equal((await catalog.active('one')).source,'builtin')
})

test('legacy default pointer resolves to v2, but the old version cannot be activated',async t=>{
  const [catalog,dir]=await store(t)
  await catalog.activate('one','builtin')
  const [owner]=await readdir(join(dir,'case-catalogs'))
  const old='builtin-poc-v1-787947e9460e8ad4a27caa31e0dd6e469c55767643dfa6feb890d48b71b148fa'
  await writeFile(join(dir,'case-catalogs',owner,'active.json'),JSON.stringify(old))
  const current=await createCaseCatalog(dir).active('one')
  assert.match(current.version,/^builtin-poc-v2-/)
  assert.ok(current.cases.every(row=>row.schema==='poc-v2'))
  assert.deepEqual(current.cases.map(row=>row.id),['ACC-GSM8K','ACC-AIME2024','PERF-001','STAB-001','REL-001'])
  await assert.rejects(catalog.activate('one',old),/版本无效/)
})

test('seven-column download imports with separate original fields and stable IDs',async t=>{
  const [catalog,dir]=await store(t), original=await catalog.active('one')
  const draft=await catalog.preview('one',await readFile(templateWorkbookPath),'seven.xlsx')
  assert.deepEqual(draft.cases.map(c=>c.id),['POC-0001','POC-0002','POC-0003','POC-0004','POC-0005'])
  const [row]=draft.cases
  assert.deepEqual(row,{id:'POC-0001',schema:'poc-v2',module:'精度',title:original.cases[0].title,preconditions:'',steps:original.cases[0].steps,expectedResult:original.cases[0].expectedResult,result:'',executedAt:'',kind:'accuracy',dataset:'',scope:'unspecified',threshold:null})
  assert.deepEqual(await catalog.active('one'),original)
  await catalog.activate('one',draft.version)
  assert.deepEqual(await createCaseCatalog(dir).active('one'),draft)
  await assert.rejects(catalog.previewPerformanceRule('one',draft.version,'POC-0003',{dataset:'gsm8k',inputLength:'natural',concurrency:4,numPrompts:32,metrics:['ttft_p95']}),/固定输入长度/)
  const filled=await variant(m=>m.set(ws,m.get(ws).replace(/<row r="6"[^>]*>.*?<\/row>/,row=>row.replace(/<c r="[FG]6"[^>]*><\/c>/g,'').replace('</row>','<c r="F6" t="inlineStr"><is><t>PASS</t></is></c><c r="G6" t="inlineStr"><is><t>2026-12-11 14:00</t></is></c></row>'))),templateWorkbookPath)
  const last=(await catalog.preview('one',filled)).cases.at(-1)
  assert.equal(last.result,'PASS'); assert.equal(last.executedAt,'2026-12-11 14:00')
})
