import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,writeFile,mkdir,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {chatWorkbook,workbookLimit} from '../packages/testing/dsh/evaluation-project.js'

const bytes=Buffer.from('test'), ref={name:'客户.xlsx',bytes:4,attachmentId:'sha256:'+'a'.repeat(64)}
const event=(seq,attachment,kind='user')=>({seq,type:'user/message',data:{role:'user',source:{kind},content:[{type:'file',attachment}]}})
async function fixture(t){
  const dir=await mkdtemp(join(tmpdir(),'chat-workbook-'));t.after(()=>rm(dir,{recursive:true,force:true}));const project=join(dir,'project');await mkdir(project)
  let disposed=0,reads=0; const agent={session:{id:'current'}},events=[event(0,{...ref,name:'继承.xlsx'}),event(1,{...ref,name:'模拟.xlsx'},'agent'),event(2,ref)],storePath=join(dir,'attachments',ref.name)
  const ctx={sessionQuery:{async observeSession(id,opts){assert.equal(id,'current');assert.equal(opts.projectionMode,'none');return {events,inheritedEventCount:1,[Symbol.dispose](){disposed++}}}},attachments:{fileHostPath:r=>join(dir,'attachments',r.name),async *readFileStream(){reads++;yield bytes}}}
  return {ctx,dir,project,storePath,events,agent,disposed:()=>disposed,reads:()=>reads,read:(file,signal)=>chatWorkbook(project,file,agent,ctx,signal)}
}
test('chat upload: exact user attachment name or trusted host alias, no direct external reads',async t=>{
  const f=await fixture(t);assert.deepEqual(await f.read(ref.name),bytes);assert.deepEqual(await f.read(f.storePath),bytes)
  await writeFile(join(f.dir,ref.name),'untrusted');await assert.rejects(f.read(join(f.dir,ref.name)));await assert.rejects(f.read('继承.xlsx'));await assert.rejects(f.read('模拟.xlsx'))
  assert.equal(f.reads(),2);assert.equal(f.disposed(),5)
  await writeFile(join(f.project,'local.xlsx'),'local');assert.equal(String(await f.read('./local.xlsx')),'local');assert.equal(String(await f.read('local.xlsx')),'local')
})
test('reject duplicate names, oversized or truncated streams and cancellation',async t=>{
  const f=await fixture(t);f.events.push(event(3,{...ref,attachmentId:'sha256:'+'b'.repeat(64)}));await assert.rejects(f.read(ref.name),/同名/);f.events.pop()
  f.events[2]=event(2,{...ref,bytes:workbookLimit+1});await assert.rejects(f.read(ref.name),/10 MiB/);assert.equal(f.reads(),0)
  f.events[2]=event(2,{...ref,bytes:2});await assert.rejects(f.read(ref.name),/超出/)
  f.events[2]=event(2,{...ref,bytes:5});await assert.rejects(f.read(ref.name),/不完整/)
  await assert.rejects(f.read(ref.name,AbortSignal.abort()),{name:'AbortError'})
})
