import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {Readable} from 'node:stream'
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createCaseCatalog,builtinWorkbookPath} from '../packages/testing/dsh/case-catalog.js'
import {evaluationBindings} from '../packages/testing/dsh/evaluation-api.js'
import {evaluationProjects} from '../packages/testing/dsh/evaluation-project.js'
import {createEvaluationService} from '../packages/testing/dsh/evaluation.js'

// Exercise the production resource handler over HTTP and the registered dialogue tool
// against the same persistent catalog, project index and run store. Only inference is fake.
test('HTTP preview → dialogue activation and plan → HTTP run → project coverage across sessions',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'eval-http-'));t.after(()=>rm(dir,{recursive:true,force:true}))
  for(const project of ['A','B'])await mkdir(join(dir,project))
  const sessions=new Map(['s1','s2','s3'].map((id,i)=>[id,{id,header:{cwd:join(dir,i===2?'B':'A')}}]))
  const ctx={sessions,tools:{register:t=>t}},projects=evaluationProjects(ctx,join(dir,'index'))
  const catalogs=createCaseCatalog(dir),cfg='fixture_chat';await writeFile(join(dir,'allowed-model-configs.json'),JSON.stringify([cfg]))
  let executions=0,resolveFinished;const finished=new Promise(r=>resolveFinished=r)
  const source='outputs/stamp/results/chat/gsm8k.json'
  const service=createEvaluationService({rootDir:dir,platform:'linux',executeRun:async()=>{
    executions++;return {metrics:[{metric:'accuracy',value:100,dataset:'gsm8k',source}],evidence:{expected:1319,valid:1319,correct:1319,source,splitBlob:'e4c2ff4942b9a78bd74f04141224c11e28d12dc9'}}
  },onUpdate:(_,r)=>{if(r.status!=='running')resolveFinished(r)}});t.after(()=>service.dispose())
  const api=evaluationBindings(service,new Map(),{catalogs,projects,templatePath:builtinWorkbookPath});const tool=api.tool(ctx)
  const chat=(owner,input)=>tool.execute(input,{agent:{session:sessions.get(owner)}})
  const server=createServer(async(req,res)=>{try {
    const url=`http://127.0.0.1:${server.address().port}${req.url}`
    const response=await api.resource(new Request(url,{method:req.method,headers:req.headers,...(req.method==='POST'&&{body:Readable.toWeb(req),duplex:'half'})}))
    res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()))
  }catch{res.writeHead(500);res.end()}});server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>server.close(resolve)))
  const origin=`http://127.0.0.1:${server.address().port}`,url=origin+'/evaluations'
  const get=async(id='s1')=>(await fetch(`${url}?sessionId=${id}&modelConfig=${cfg}`)).json()
  const submit=(input)=>fetch(url,{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(input)})
  const bytes=await readFile(new URL('./fixtures/evaluation-acceptance.xlsx',import.meta.url))
  const preview=async(sessionId)=>{const res=await fetch(`${url}?action=preview&sessionId=${sessionId}&filename=customer.xlsx`,{method:'POST',headers:{origin,'content-type':'application/octet-stream'},body:bytes});assert.equal(res.status,200);return res.json()}
  const template=await fetch(`${url}?sessionId=s1&view=template`)
  assert.equal(template.status,200);assert.match(template.headers.get('content-disposition'),/attachment;.*\.xlsx/);assert.match(template.headers.get('content-type'),/spreadsheetml/)
  assert.deepEqual(Buffer.from(await template.arrayBuffer()),await readFile(builtinWorkbookPath))
  const baseline=(await get()).catalog.version,uploaded=await preview('s1')
  assert.notEqual(baseline,uploaded.version);assert.equal((await get('s2')).catalog.version,baseline)
  await assert.rejects(chat('s2',{action:'activate',catalogVersion:uploaded.version}),/确认/)
  await chat('s2',{action:'activate',confirmed:true,catalogVersion:uploaded.version})
  const plan=await chat('s1',{action:'plan',modelConfig:cfg,dataset:'gsm8k'});assert.equal(plan.executes,false);assert.equal(plan.catalogVersion,uploaded.version)
  assert.equal(plan.cases.length,1);assert.equal(plan.cases[0].threshold,85)
  assert.deepEqual((await get()).plan,plan.cases);assert.deepEqual((await get()).runs,[])
  const input={sessionId:'s1',confirmed:true,modelConfig:cfg,location:'local',dataset:'gsm8k'}
  assert.equal((await submit({...input,catalogVersion:baseline})).status,400);assert.equal((await submit(input)).status,400)
  assert.deepEqual(await service.list('s1'),[]);assert.equal(executions,0)
  const res=await submit({...input,catalogVersion:plan.catalogVersion});assert.equal(res.status,202);const {run}=await res.json();await finished
  const status=await chat('s1',{action:'status',runId:run.runId});assert.equal(status.caseCoverage.covered,1);assert.equal(status.caseCoverage.cases[0].status,'passed')
  const query={action:'coverage',modelConfig:cfg},same=await chat('s2',query);assert.deepEqual(same.coveredIds,[plan.cases[0].id]);assert.deepEqual((await get('s2')).coverage,same)
  assert.deepEqual((await get('s2')).runs,[]);assert.equal((await get('s3')).catalog.version,baseline)
  // Even when another project uses identical workbook bytes/version and model, no evidence crosses projects.
  const other=await preview('s3');assert.equal(other.version,uploaded.version);await chat('s3',{action:'activate',confirmed:true,catalogVersion:other.version})
  assert.equal((await chat('s3',query)).covered,0)
  // Moving the origin session to B must not let its local, formerly A-owned runs count toward B.
  sessions.get('s1').header.cwd=join(dir,'B');assert.equal((await chat('s1',query)).covered,0);assert.equal((await chat('s2',query)).covered,1)
  assert.equal(executions,1)
})
