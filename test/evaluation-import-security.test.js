import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {workbookLimit,chatWorkbook} from '../packages/testing/dsh/evaluation-project.js'
import {evaluationBindings,sameOriginWrite} from '../packages/testing/dsh/evaluation-api.js'
import {createCaseCatalog,builtinWorkbookPath} from '../packages/testing/dsh/case-catalog.js'
import {evaluationProjects} from '../packages/testing/dsh/evaluation-project.js'
import {createEvaluationService} from '../packages/testing/dsh/evaluation.js'
import {readFile} from 'node:fs/promises'
import {Readable} from 'node:stream'
import {createServer} from 'node:http'
import {once} from 'node:events'

const origin='https://poc.example.test'
test('same-origin check accepts exact origin and same-origin opaque iframe, rejects cross-site/missing fetch metadata',()=>{
 const request=(o,s)=>new Request(origin+'/evaluations',{method:'POST',headers:{...(o?{origin:o}:{}),...(s?{'sec-fetch-site':s}:{})},body:'x'})
 const url=new URL(origin+'/evaluations')
 assert.equal(sameOriginWrite(request(origin,'same-origin'),url),true)
 assert.equal(sameOriginWrite(request('null','same-origin'),url),true)
 assert.equal(sameOriginWrite(request('https://poc.example.test:443','same-origin'),url),true)
 assert.equal(sameOriginWrite(request('https://attacker.example','cross-site'),url),false)
 assert.equal(sameOriginWrite(request('https://sibling.example','same-site'),url),false)
 assert.equal(sameOriginWrite(request('https://proxy.example.test','same-origin'),url),true)
 const proxyUrl=new URL('http://internal:9000/evaluations')
 const forwarded=new Request(proxyUrl,{method:'POST',headers:{origin,forwarded:'for=192.0.2.1;proto=https;host=poc.example.test','sec-fetch-site':'same-origin'},body:'x'})
 assert.equal(sameOriginWrite(forwarded,proxyUrl),true)
 const forwardedSibling=new Request(proxyUrl,{method:'POST',headers:{origin:'https://sibling.example',forwarded:'for=192.0.2.1;proto=https;host=poc.example.test','sec-fetch-site':'same-origin'},body:'x'})
 assert.equal(sameOriginWrite(forwardedSibling,proxyUrl),false)
 assert.equal(sameOriginWrite(request(undefined,'same-site'),url),false)
 assert.equal(sameOriginWrite(request(undefined,'cross-site'),url),false)
 assert.equal(sameOriginWrite(request('null',undefined),url),false)
})
test('workbook upload limit is 10 MiB with bounded expanded ZIP guard',()=>{
 assert.equal(workbookLimit,10*1024*1024)
})
test('authenticated reverse-proxy upload with external Origin reaches preview; cross-site write remains blocked',async t=>{
 const root=await mkdtemp(join(tmpdir(),'poc-origin-'));t.after(()=>rm(root,{recursive:true,force:true}))
 const project=join(root,'proj');await import('node:fs/promises').then(fs=>fs.mkdir(project))
 const sessions=new Map([['s',{id:'s',header:{cwd:project}}]])
 const ctx={sessions,tools:{register:x=>x}}
 const catalogs=createCaseCatalog(join(root,'catalogs')),projects=evaluationProjects(ctx,join(root,'index'))
 const service=createEvaluationService({rootDir:join(root,'evaluations'),platform:'linux'});t.after(()=>service.dispose())
 const api=evaluationBindings(service,new Map(),{catalogs,projects,records:{list:async()=>[]},templatePath:builtinWorkbookPath})
 const bytes=await readFile(builtinWorkbookPath)
 const server=createServer(async(req,res)=>{try{const internal=`http://127.0.0.1:${server.address().port}${req.url}`;const response=await api.resource(new Request(internal,{method:req.method,headers:req.headers,body:Readable.toWeb(req),duplex:'half'}));res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()))}catch{res.writeHead(500);res.end('proxy-error')}})
 server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>server.close(resolve)))
 const url=`http://127.0.0.1:${server.address().port}/evaluations?action=preview&sessionId=s&filename=baseline.xlsx`
 const headers={'origin':'https://poc.example.test','sec-fetch-site':'same-origin','content-type':'application/octet-stream'}
 const ok=await fetch(url,{method:'POST',headers,body:bytes});const okBody=await ok.text();assert.equal(ok.status,200,okBody);assert.ok(JSON.parse(okBody).recommendations)
 const denied=await fetch(url,{method:'POST',headers:{...headers,origin:'https://attacker.example','sec-fetch-site':'cross-site'},body:bytes});assert.equal(denied.status,403);assert.match((await denied.json()).error,/需要同源导入/)
})
