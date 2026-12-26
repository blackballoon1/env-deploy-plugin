import {readFile,readdir} from 'node:fs/promises'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createEvaluationService} from './evaluation.js'
import {createCaseRecords} from './case-management.js'
import {randomBytes} from 'node:crypto'
import {evaluationBindings,sameOriginWrite} from './evaluation-api.js'
import {evaluationProjects} from './evaluation-project.js'
import {createCaseCatalog,templateWorkbookPath} from './case-catalog.js'
import {ownerResource} from './infrastructure/http/workbench-access.js'
import {apiHandler} from './infrastructure/http/api-handler.js'
import {createTestEvaluator} from './test-evaluator.js'
import {metricStore} from '../dist/host/metric-store.js'
import {createSoak} from './soak.js'
import {registerSoak} from './tools/soak.js'
import {registerTestMachineTool} from './tools/test-machine.js'
import {assertSplitPluginCompatibility,pluginDefinitions} from '../dist/host/plugin-manifest.js'
import {pluginUpdateResource} from '../dist/host/plugin-update.js'
const definition=pluginDefinitions.testing,route=definition.route,dist=new URL('../dist/',import.meta.url),home=process.env.DSH_HOME||join(homedir(),'.dsh'),profileDir=process.env.DSH_PROFILE_DIR||home
const contentTypes=new Map([['css','text/css; charset=utf-8'],['js','text/javascript; charset=utf-8']])
const headers={'cache-control':'no-store','content-security-policy':"default-src 'none'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'",'referrer-policy':'no-referrer','x-content-type-options':'nosniff'}
export const name=definition.patchId
export const inject=['webServer','connection','skills','tools','sessions','workingDirectory','attachments','sessionQuery']
export async function apply(ctx){
 assertSplitPluginCompatibility(definition,{enabledPackages:process.env.DSH_ENABLED_PACKAGES?.split(',').filter(Boolean)??[]})
 const assets=new Map(),entryFiles=[['index.html','text/html; charset=utf-8'],['favicon.png','image/png']]
 try{for(const file of await readdir(new URL('assets/',dist),{withFileTypes:true})){const type=contentTypes.get(file.name.split('.').pop());if(file.isFile()&&type)entryFiles.push([`assets/${file.name}`,type])}await Promise.all(entryFiles.map(async([file,type])=>assets.set(file==='index.html'?`${route}/`:`${route}/${file}`,{type,body:await readFile(new URL(file,dist))})))}catch(cause){throw new Error('POC 测试前端产物加载失败。请先构建测试插件。',{cause})}
 const build=(entryFiles.find(([file])=>file.startsWith('assets/')&&file.endsWith('.js'))?.[0]??'dev').replace(/^assets\//,'').replace(/\.js$/,'').replace(/[^\w-]/g,'')||'dev'
 ctx.effect(()=>ctx.webServer.register({kind:'exact',path:`${route}/version`,auth:'anonymous',resource:()=>Response.json({build},{headers:{'cache-control':'no-store'}})}))
 const {version}=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'))
 ctx.effect(()=>ctx.webServer.register({kind:'exact',path:`${route}/plugin-update`,auth:'required',resource:ownerResource(ctx.connection,pluginUpdateResource(version,'testing'))}))
 for(const skillName of definition.skillNames){const dir=new URL(`../skills/${skillName}/`,import.meta.url),file=new URL('SKILL.md',dir),text=await readFile(file,'utf8'),[,meta,content]=text.split(/^---\r?$/m);ctx.effect(()=>ctx.skills.register({name:skillName,description:meta.match(/^description: (.+)$/m)?.[1]??skillName,content:content.trim(),path:fileURLToPath(file),resourceBase:{kind:'directory',path:fileURLToPath(dir)},source:'runtime'}))}
 const evaluator=createTestEvaluator({profileDir,onRegistered:id=>evaluation.recover(id)}),targets=evaluator.targets,records=createCaseRecords(join(profileDir,'model-deployment-case-records')),catalogs=createCaseCatalog(join(profileDir,'model-deployment-catalogs')),projects=evaluationProjects(ctx,join(profileDir,'model-deployment-project-index'))
   const service=createEvaluationService({rootDir:join(profileDir,'model-deployment-evaluations'),sshStream:evaluator.run,soakBusy:id=>soak.busy(id),
     sshStopStability:(target,{runId,sessionId,port})=>evaluator.requestStabilityStop(sessionId,target,{runId,port})})
  const writeToken=randomBytes(32).toString('hex')
  const soak=createSoak({store:metricStore(join(profileDir,'poc-soak')),evaluator,evaluationBusy:service.busy})
  ctx.effect(()=>()=>soak.dispose())
  ctx.effect(()=>registerSoak(ctx,soak))
  ctx.effect(()=>ctx.webServer.register({kind:'exact',path:`${route}/write-token`,auth:'required',resource:ownerResource(ctx.connection,async request=>{
    if(request.method!=='GET')return new Response(null,{status:405})
    return Response.json({writeToken},{headers:{'cache-control':'no-store','cross-origin-resource-policy':'same-origin','x-content-type-options':'nosniff'}})
  })}))
  const evaluation=evaluationBindings(service,targets,{records,catalogs,projects,templatePath:templateWorkbookPath,evaluator,writeToken})
 ctx.effect(()=>()=>service.dispose());ctx.effect(()=>()=>evaluator.dispose());ctx.effect(()=>registerTestMachineTool(ctx,evaluator));ctx.effect(()=>evaluation.tool(ctx))
 const bodyLimit=128*1024
 async function readBoundedJson(request){const len=Number(request.headers.get('content-length')??0);if(Number.isFinite(len)&&len>bodyLimit)throw Error('评测机登记请求体过大。');const reader=request.body?.getReader();if(!reader)throw Error('请求体为空。');const chunks=[];let total=0;try{while(true){const{done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>bodyLimit){await reader.cancel();throw Error('评测机登记请求体过大。')}chunks.push(value)}}finally{reader.releaseLock?.()}const bytes=new Uint8Array(total);let off=0;for(const c of chunks){bytes.set(c,off);off+=c.byteLength}return JSON.parse(new TextDecoder().decode(bytes))}
 const owner=async sessionId=>{if(typeof sessionId!=='string'||sessionId.length<1||sessionId.length>160)throw Error('需要当前 DSH 会话标识。');const session=ctx.sessions.get(sessionId);if(!session||session.id!==sessionId)throw Error('当前会话无权访问评测机。');return session}
 const safe=fn=>async(request,peer)=>{const admission=peer?{peer}:ctx.connection.admit(request);if(admission.peer?.principal.kind!=='owner')return Response.json({error:'当前请求无权访问测试工作台。'},{status:admission.rejection??403});try{return await fn(request,admission.peer)}catch(error){return Response.json({error:'评测机操作失败，请核对会话、地址及认证信息。'},{status:400,headers:{'cache-control':'no-store'}})}}
 ctx.effect(()=>ctx.webServer.register({kind:'exact',path:`${route}/evaluations`,auth:'required',handler:apiHandler(ownerResource(ctx.connection,evaluation.resource))}))
  ctx.effect(()=>ctx.webServer.register({kind:'exact',path:`${route}/test-machines`,auth:'required',handler:apiHandler(safe(async(request,peer)=>{
    const url=new URL(request.url),sessionId=url.searchParams.get('sessionId'),session=await owner(sessionId);if(peer?.session?.id&&peer.session.id!==session.id)return Response.json({error:'请求会话与当前登录会话不匹配。'},{status:403})
    if(request.method==='GET')return Response.json({machines:targets.get(session.id),
      ...(url.searchParams.get('saved')==='1'&&evaluator.savedLogins(session.id))},{headers:{'cache-control':'no-store'}})
     if(request.method!=='POST')return Response.json({error:'评测机接口仅支持查询和提交。'},{status:405,headers:{allow:'GET, POST'}})
     if(!sameOriginWrite(request,url,writeToken))return Response.json({error:'评测机请求来源校验失败，请重新打开 POC 测试工作台；若使用代理，请检查转发的工作台地址。'},{status:403})
     if(!/^application\/json(?:;|$)/i.test(request.headers.get('content-type')??''))return Response.json({error:'评测机登记需要 JSON 请求。'},{status:415})
    const input=await readBoundedJson(request);if(input.sessionId!==session.id)return Response.json({error:'请求会话与当前会话不匹配。'},{status:403})
    if(['remember','restore','forget'].includes(input.action)){
      if(request.headers.get('x-poc-write-token')!==writeToken)return Response.json({error:'请从当前工作台管理登录。'},{status:403})
      try{return Response.json(await evaluator.loginAction(session.id,input,request.signal),{headers:{'cache-control':'no-store'}})}
      catch{return Response.json({error:input.action==='restore'?'连接失败，请检查网络、凭据和主机密钥。密钥变更后请先核实机器身份，再重新登记。':'未能更新保存的登录，请刷新列表并检查 Windows 账户权限。'},{status:400,headers:{'cache-control':'no-store'}})}
    }
    if(input.action==='soak'){
      if(request.headers.get('x-poc-write-token')!==writeToken)return Response.json({error:'请从当前工作台操作。'},{status:403})
      try{return Response.json(await soak.action(session.id,input.operation),{headers:{'cache-control':'no-store'}})}
      catch(error){return Response.json({error:error.message},{status:400})}
    }
    if(input.action==='prepare_evalscope'){
      if(request.headers.get('x-poc-write-token')!==writeToken||!input.bindingId)return Response.json({error:'请在当前工作台确认安装。'},{status:403})
      const job=evaluator.maintenance(session.id,input.target,input.bindingId).prepareEvalScope(input,request.signal)
      return Response.json(job,{headers:{'cache-control':'no-store'}})
    }
    if(input.action==='maintenance'){
      if(request.headers.get('x-poc-write-token')!==writeToken)return Response.json({error:'请在当前工作台操作运维权限。'},{status:403})
      const machine=evaluator.setMaintenance(session.id,input.target,input.bindingId,input.enabled)
      return Response.json({machine},{headers:{'cache-control':'no-store'}})
    }
    if(input.action==='remove'){evaluator.remove(session.id,input.target);return Response.json({removed:true},{headers:{'cache-control':'no-store'}})}
    const{sessionId:_sid,action:_action,...data}=input;return Response.json({machine:await evaluator.register(data,session.id,{signal:request.signal})},{status:201,headers:{'cache-control':'no-store'}})
  }))}))
 ctx.effect(()=>ctx.webServer.register({kind:'prefix',path:route,auth:'anonymous',async resource(request){if(request.method!=='GET'&&request.method!=='HEAD')return new Response(null,{status:405,headers:{...headers,allow:'GET, HEAD'}});const url=new URL(request.url);if(url.pathname===route)return new Response(null,{status:308,headers:{...headers,location:`${route}/${url.search}`}});const asset=assets.get(url.pathname);if(!asset)return new Response(null,{status:404,headers});return new Response(request.method==='HEAD'?null:asset.body,{headers:{...headers,'content-type':asset.type,'content-length':String(asset.body.length)}})} }))
}
