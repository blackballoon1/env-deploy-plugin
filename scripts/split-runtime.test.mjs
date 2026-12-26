import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {EventEmitter} from 'node:events'
import {createServer} from 'node:http'

const profile=await mkdtemp(join(tmpdir(),'split-host-'))
Object.assign(process.env,{DSH_HOME:profile,DSH_PROFILE_DIR:profile,DSH_DEPLOY_SSH_CONFIG_DIR:profile,DSH_DEPLOY_SSH_TRUST:'{}',DSH_DEPLOY_SERVICE_URL:'http://127.0.0.1:1',DSH_AISBENCH_MODEL_CONFIGS:'verified_chat',DSH_ENABLED_PACKAGES:''})
const base=process.env.SPLIT_INSTALL ? pathToFileURL(join(process.env.SPLIT_INSTALL,'node_modules','dsh-plugin-ascend-'+process.env.SPLIT_KIND,'dsh','host.js')) : null
const entry=k=>base??new URL(`../packages/${k}/dsh/host.js`,import.meta.url)
const session={id:'example-session',header:{cwd:profile}}, agent={session}
const peer={principal:{kind:'owner'}}
if(!base)test('machine UI rejects empty or malformed replies without leaking JSON errors',async()=>{
  const {machineResponse}=await import('../packages/testing/src/client/evaluator-machine.ts')
  await assert.rejects(machineResponse(new Response(null,{status:405}),'bind'),/HTTP 405/)
  await assert.rejects(machineResponse(new Response('unauthorized',{status:401}),'list'),/登录/)
  await assert.rejects(machineResponse(new Response('{'),'bind'),/不完整/)
  await machineResponse(Response.json({machine:{target:'example'}},{status:201}),'bind')
  await machineResponse(Response.json({removed:true}),'remove')
})
for(const kind of ['testing','deployment']) {
  if(base && (kind==='testing'?'test':'deploy')!==process.env.SPLIT_KIND)continue
  test(`${kind}: register Host, exercise routes and dispose`,async t=>{
    const host=await import(entry(kind)), off=[]
    const registry=()=>{const map=new Map();return {map,register(item){const key=item.name??item.path;assert.ok(!map.has(key),key);map.set(key,item);return ()=>map.delete(key)}}}
    const tools=registry(),skills=registry(),webServer=registry()
    const ctx={tools,skills,webServer,provide(){},effect(fn){off.push(fn())},sessions:new Map([[session.id,session]])}
    t.after(async()=>{for(const fn of off.reverse())if(typeof fn==='function')await fn()})
    for(const legacy of ['dsh-plugin-poctest','dsh-plugin-model-deployment']) {
      process.env.DSH_ENABLED_PACKAGES=`other, ${legacy}`
      await assert.rejects(host.apply(ctx),/停用旧插件/)
      assert.equal(off.length,0)
    }
    process.env.DSH_ENABLED_PACKAGES=''
    await host.apply(ctx)
    const route=kind==='testing'?'/model-testing':'/ascend-deploy'
    const request=(path,init)=>new Request('http://localhost'+route+path,init)
    const updates=webServer.map.get(route+'/plugin-update')
    assert.equal(updates.auth,'required')
    assert.equal((await updates.resource(request('/plugin-update'),{principal:{kind:'guest'}})).status,403)
    assert.equal((await updates.resource(request('/plugin-update',{method:'DELETE'}),peer)).status,405)
    for(const file of ['/','/favicon.png','/assets/index.js','/assets/index.css'])assert.equal((await webServer.map.get(route).resource(request(file))).status,200)
    if(kind==='deployment'){
      assert.ok(tools.map.has('ssh_exec'));assert.ok(!tools.map.has('run_ascend_evaluation'))
      assert.equal(skills.map.size,3)
      const cloud=skills.map.get('huawei-cloud-modelarts-vllm-ascend-model-deploy')
      assert.match(cloud.description,/ModelArts/)
      assert.match(cloud.content,/modelarts_10_3121/)
      for(const file of ['references/modelarts-console-guide.md','scripts/check_artifacts.py','templates/start_vllm_single.sh','templates/start_vllm_master.sh','templates/start_vllm_decode.sh']){
        const data=await readFile(join(cloud.resourceBase.path,file),'utf8')
        assert.ok(data.length,file)
        if(file.endsWith('.sh'))assert.doesNotMatch(data,/\r/)
      }
      return
    }
    assert.ok(skills.map.get('bare-metal-soak').content)
    assert.deepEqual([...tools.map.keys()].sort(),['connect_poc_test_evaluator','list_poc_test_evaluators','poc_ssh_exec','poc_ssh_scp','remove_poc_test_evaluator','run_ascend_evaluation','run_poc_script','run_poc_soak'])
    const server=createServer((req,res)=>{
      const endpoint=webServer.map.get(new URL(req.url,'http://localhost').pathname)
      return endpoint.handler(req,res,req.headers['x-test-guest']?{principal:{kind:'guest'}}:peer)
    })
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
    t.after(()=>server.close())
    const origin=`http://127.0.0.1:${server.address().port}`
    for(const path of ['/test-machines','/evaluations']) {
      const endpoint=webServer.map.get(route+path)
      assert.equal(endpoint.auth,'required')
      assert.equal(typeof endpoint.handler,'function')
      assert.ok(!('resource' in endpoint))
    }
    const query='?sessionId='+session.id
    const machines=origin+route+'/test-machines'+query
    const post=(input,source=origin)=>({method:'POST',headers:{origin:source,'content-type':'application/json'},body:JSON.stringify(input)})
    assert.equal((await fetch(machines,{headers:{'x-test-guest':'1'}})).status,403)
    assert.deepEqual(await (await fetch(machines)).json(),{machines:[]})
    assert.deepEqual(await (await fetch(machines+'&saved=1')).json(),{machines:[],canRemember:process.platform==='win32',saved:[]})
    for(const action of ['remember','restore','forget']){
      assert.equal((await fetch(machines,post({sessionId:session.id,action,target:'test'}))).status,403)
    }
    assert.equal((await fetch(machines,post({sessionId:session.id,action:'maintenance',enabled:true}))).status,403)
    assert.equal((await fetch(machines,post({sessionId:'other'}))).status,403)
    assert.equal((await fetch(machines,post({sessionId:session.id},'https://other.invalid'))).status,403)
    const browserPost=(source,site)=>{
      const req=post({sessionId:'other'},source)
      req.headers['sec-fetch-site']=site
      return fetch(machines,req)
    }
    for(const source of ['null','https://public-workbench.invalid']) {
      const reply=await browserPost(source,'same-origin')
      assert.equal(reply.status,403)
      // Passed the origin guard and reached the independent session check.
      assert.match((await reply.json()).error,/请求会话与当前会话不匹配/)
    }
    for(const site of ['cross-site','same-site','none']) {
      const reply=await browserPost(origin,site)
      assert.equal(reply.status,403)
      assert.match((await reply.json()).error,/评测机请求来源校验失败/)
    }
    const opaque=await fetch(machines,post({sessionId:session.id},'null'))
    assert.equal(opaque.status,403)
    assert.match((await opaque.json()).error,/评测机请求来源校验失败/)
    const invalid=await fetch(machines,post({sessionId:session.id}))
    assert.equal(invalid.status,400)
    assert.match((await invalid.json()).error,/评测机/)
    const proof=webServer.map.get(route+'/write-token')
    assert.equal(proof.auth,'required')
    assert.equal((await proof.resource(request('/write-token'),{principal:{kind:'guest'}})).status,403)
    const tokenResponse=await proof.resource(request('/write-token'),peer)
    assert.equal(tokenResponse.headers.get('cache-control'),'no-store')
    const {writeToken}=await tokenResponse.json()
    assert.ok(writeToken)
    const opaquePost=post({sessionId:session.id},'null')
    opaquePost.headers['x-poc-write-token']=writeToken
    const accepted=await fetch(machines,opaquePost)
    assert.equal(accepted.status,400) // missing SSH fields, not an origin rejection
    assert.match((await accepted.json()).error,/认证信息/)
    for(const extra of [{origin:'https://other.invalid'},{'sec-fetch-site':'cross-site'},{'x-poc-write-token':'wrong'},{'x-test-guest':'1'}]) {
      assert.equal((await fetch(machines,{...opaquePost,headers:{...opaquePost.headers,...extra}})).status,403)
    }
    const api=origin+route+'/evaluations'
    const upload=api+'?action=preview&sessionId='+session.id+'&filename=baseline.xlsx'
    const {builtinWorkbookPath}=await import(new URL('./case-catalog.js',entry(kind)))
    const workbook=await readFile(builtinWorkbookPath)
    const uploadHeaders={'content-type':'application/octet-stream','x-poc-write-token':writeToken}
    const preview=await fetch(upload,{method:'POST',headers:uploadHeaders,body:workbook})
    assert.equal(preview.status,200)
    assert.ok((await preview.json()).cases.length)
    assert.equal((await fetch(upload,{method:'POST',headers:{...uploadHeaders,'sec-fetch-site':'cross-site'},body:workbook})).status,403)
    const data=await (await fetch(api+query)).json()
    assert.ok(data.catalog?.cases?.length,JSON.stringify(data.error))
    const evaluate=args=>tools.map.get('run_ascend_evaluation').execute(args,{agent})
    const options=await evaluate({action:'options'})
    assert.deepEqual(options.modelConfigs,['verified_chat'])
    assert.deepEqual(await evaluate({action:'coverage'}),await evaluate({action:'coverage',modelConfig:'__project__'}))
    assert.ok((await evaluate({action:'coverage',modelConfig:'verified_chat'})).byModule)
    const plan={action:'plan',dataset:'gsm8k',modelConfig:'verified_chat'}
    assert.equal((await evaluate(plan)).executes,false)
    await assert.rejects(evaluate({...plan,modelConfig:'unknown'}))
    await assert.rejects(evaluate({...plan,location:'ssh',target:'unknown'}))
    assert.equal((await evaluate({action:'status'})).status,'not-found')
  })
}
if(!base||process.env.SPLIT_KIND==='test')test('fake SSH: session isolation, fixed worker, revoke and rebind',async t=>{
  const {createTestEvaluator}=await import(new URL('./test-evaluator.js',entry('testing')))
  let execs=0
  class Client extends EventEmitter {
    connect(options){assert.equal(options.port,2222);queueMicrotask(()=>this.emit('ready'))}
    exec(){execs++;throw Error('unexpected traffic')}
    destroy(){this.emit('close')}
  }
  const evaluator=createTestEvaluator({profileDir:profile,createClient:async()=>new Client()})
  t.after(()=>evaluator.dispose())
  const input={hostname:'example.invalid',port:2222,username:'tester',password:'dummy'}
  const {target}=await evaluator.register(input,'A')
  assert.match(target,/^ssh-[a-f0-9]{32}$/)
  assert.deepEqual(evaluator.targets.get('B'),[])
  assert.ok(!JSON.stringify(evaluator.targets.get('A')).includes('dummy'))
  const script=await readFile(new URL('./evaluation-worker.py',entry('testing')),'utf8')
  const opts={sessionId:'A',kind:'aisbench',port:2222}
  await assert.rejects(evaluator.run(target,script,{}, {...opts,sessionId:'B'}))
  await assert.rejects(evaluator.run(target,script,{}, {...opts,port:22}))
  await assert.rejects(evaluator.run(target,'other',{},opts))
  await evaluator.register(input,'B');evaluator.remove('A',target)
  assert.equal(evaluator.targets.get('B').length,1)
  await assert.rejects(evaluator.run(target,script,{},opts))
  assert.equal((await evaluator.register(input,'A')).target,target)
  const {createEvaluationService}=await import(new URL('./evaluation.js',entry('testing')))
  const {evaluationBindings}=await import(new URL('./evaluation-api.js',entry('testing')))
  const {createCaseCatalog}=await import(new URL('./case-catalog.js',entry('testing')))
  const service=createEvaluationService({rootDir:profile,sshStream:evaluator.run})
  t.after(()=>service.dispose())
  const bindings=evaluationBindings(service,evaluator.targets,{catalogs:createCaseCatalog(profile),projects:{resolve:async()=>({key:'example',directory:profile})}})
  let tool
  bindings.tool({tools:{register(item){tool=item}}})
  const preview=()=>tool.execute({action:'plan',location:'ssh',target,dataset:'gsm8k',modelConfig:'verified_chat'},{agent:{session:{id:'A'}}})
  assert.equal((await preview()).executes,false)
  evaluator.remove('A',target)
  await assert.rejects(preview())
  assert.equal(execs,0)
})
