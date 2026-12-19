import {stabilitySchema} from './domain/stability.js'
import {loadsSchema} from './domain/batch-loads.js'
import {projectTasks} from './domain/project-tasks.js'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { performanceOptions, evaluationLoad } from './domain/performance-evaluation.js'
import { planPerformanceCases, performanceCaseMetrics } from './domain/performance-cases.js'
import { datasetConfigs, evaluationDatasetIds, performanceDatasetConfigs } from './evaluation.js'
import { accuracyRulesSchema, describeCatalog } from './domain/case-suggestions.js'
import { planCases, verifiedSplitLabel } from './case-coverage.js'
import { managedCoverage, caseHistory, recordSchema, projectScope } from './case-management.js'
import { fixedPerformanceRuleSchema } from './domain/performance-cases.js'
import { workbookLimit, chatWorkbook } from './evaluation-project.js'
import { fixedPrefixSchema } from './domain/fixed-prefix.js'
import {engines,engineFor} from './domain/evaluation-engines.js'
import {catalogPlan} from './domain/catalog-plan.js'
import {inspectEnvironment} from './inspect-environment.js'

const batchActions=['batch_plan','batch_start','batch_list','batch_stop']
const extraActions=[...batchActions,'project_tasks','inspect_environment','catalog_plan']

const metricField={type:'string',enum:performanceCaseMetrics}
const performanceRuleSchema={type:'object',additionalProperties:false,required:['dataset','concurrency','numPrompts','inputLength','metrics'],properties:{dataset:{type:'string',enum:performanceOptions.datasets},concurrency:{type:'integer',minimum:1,maximum:64},numPrompts:{type:'integer',minimum:1,maximum:1319},inputLength:{type:'string',enum:['natural']},metrics:{type:'array',minItems:1,maxItems:6,uniqueItems:true,items:metricField},modelConfig:{type:'string',maxLength:120},thresholds:{type:'array',maxItems:12,items:{type:'object',required:['metric','op','value'],additionalProperties:false,properties:{metric:metricField,op:{type:'string',enum:['>=','<=']},value:{type:'number',minimum:0}}}}}}
const name = 'run_ascend_evaluation'
const brief = r => ({runId:r.runId, engine:r.engine??(r.performanceMode==='fixed_prefix'?'fixed':'aisbench'), status:r.status, phase:r.phase, dataset:r.dataset, modelConfig:r.modelConfig,
  ...(r.stability&&{testType:'stability',stability:r.stability,progress:r.progress,stopReason:r.stopReason,stopRequestedAt:r.stopRequestedAt,stabilityResult:r.stabilityResult,catalogVersion:r.catalogVersion}),
  ...(r.performance && {testType:'performance',performance:r.performance,catalogVersion:r.catalogVersion,...(r.performanceEvidence && {performanceEvidence:r.performanceEvidence})}),
  ...(r.performanceMode==='fixed_prefix' && {performanceMode:r.performanceMode,location:r.location,...(r.target && {target:r.target}),...(r.fixedPrefixResult && {fixedPrefixResult:r.fixedPrefixResult}),...(r.rampResult && {rampResult:r.rampResult})}),
  ...(r.caseCoverage && {caseCoverage:r.caseCoverage}), metrics:(Array.isArray(r.metrics)?r.metrics:[]).slice(0,r.performance?32:3).map(({metric,value,unit})=>({metric,value,...(unit && {unit})})),
  ...(r.evidence && {samples: {expected:r.evidence.expected, valid:r.evidence.valid, correct:r.evidence.correct}}), ...(r.error && {note:r.error})})
// 旧记录可能没有 metrics 字段；这里兜底成空数组，避免整份运行列表因为一条旧记录读不出来。
const workbenchRun = r => ({...r, logs:(r.logs??[]).slice(-5).map(line => line.slice(0,300)), metrics:Array.isArray(r.metrics)?r.metrics.slice(0,40):[]})
const ownerId = id => {
  if(typeof id!=='string' || !/^[a-zA-Z0-9][\w.:-]{0,199}$/.test(id)) throw new Error('需要有效的当前 DSH 会话。')
  return id
}
export const maxImportBodyBytes=10*1024*1024
async function readBounded(request,max) {
  const declared=request.headers.get('content-length')
  if(declared!==null && (!/^\d+$/.test(declared) || Number(declared)>max)) throw new Error('请求过大。')
  const reader=request.body?.getReader(), chunks=[]; let size=0
  if(!reader) throw new Error('空请求。')
  try {while(true){const {done,value}=await reader.read(); if(done)break; size+=value.length; if(size>max){await reader.cancel();throw new Error('请求过大。')} chunks.push(value)}} finally {reader.releaseLock()}
  return Buffer.concat(chunks,size)
}
export function sameOriginWrite(request,url) {
  const origin=request.headers.get('origin'),fetchSite=request.headers.get('sec-fetch-site')
  const proxyOrigin=()=>{
    // Trust only standard single-hop proxy metadata; request ownership is also authenticated.
    const forwarded=request.headers.get('forwarded')?.split(',')[0]
    const proto=forwarded?.match(/(?:^|;)\s*proto=(?:"([^"]+)"|([^;]+))/i)
    const host=forwarded?.match(/(?:^|;)\s*host=(?:"([^"]+)"|([^;]+))/i)
    const xHost=request.headers.get('x-forwarded-host')?.split(',')[0]?.trim()
    const xProto=request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim()
    try {const h=host?.[1]||host?.[2]?.trim()||xHost;const p=proto?.[1]||proto?.[2]?.trim()||xProto;if(h&&p)return new URL(p+'://'+h).origin}catch{}
    return null
  }
  if(origin && origin!=='null') {
    let parsed;try{parsed=new URL(origin)}catch{return false}
    if(parsed.origin===url.origin)return true
    const external=proxyOrigin()
    // When proxy metadata is present it is authoritative; a mismatch must fail
    // closed rather than falling back to a spoofable Origin/Fetch-Metadata pair.
    if(external)return parsed.origin===external
    return fetchSite==='same-origin'
  }
  return fetchSite==='same-origin'
}

export function evaluationBindings(service,targets,{catalogs,projects,templatePath,records,evaluator}={}) {
  const options = (owner,agent) => {
    const sshTargets=targets.get(agent?.session?.id??owner)??[]
    return {engines:{...engines,evalscope:{...engines.evalscope,configured:!!process.env.DSH_EVALSCOPE_CWD}},performance:performanceOptions,sshTargets,allowedTargets:sshTargets.map(m=>m.target),localAvailable:service.localAvailable,modelConfigs:service.configs?.()??[],datasets:service.datasets?.()??Object.keys(datasetConfigs).filter(id=>id!=='livecodebench')}
  }
  const describe=(owner,catalog)=>describeCatalog(catalog,options(owner).datasets,verifiedSplitLabel)
  const context=async(owner,agent)=>{
    if(!catalogs)return {}
    const project=await projects.resolve(owner,agent)
    return {project,catalog:await catalogs.active(project.key)}
  }
  async function history(project,owner,local) {
    const rows=[...local]; for(const id of await projects.members(project.key)) if(id!==owner)rows.push(...await service.list(id))
    return rows.filter(r=>r.projectKey===project.key)
  }
  const scope=(c,modelConfig)=>({projectKey:c.project.key,catalogVersion:c.catalog.version,modelConfig})
  async function management(owner,c,modelConfig,local) {
    if(typeof modelConfig!=='string'||!modelConfig||modelConfig.length>120)throw Error('请指定要统计的模型配置。')
    const all=await history(c.project,owner,local??await service.list(owner))
    const manual=await records?.list(scope(c,modelConfig))??[]
    return managedCoverage(c.catalog,all,modelConfig,manual)
  }
  async function workbenchAction(owner,c,agent,input,signal) {
    const {action,...payload}=input,opts=options(owner,agent)
    if(action==='project_tasks'){
      if(!c.project?.key||!c.catalog?.version)throw Error('缺少测试项目。')
      const runs=await history(c.project,owner,await service.list(owner))
      return projectTasks(runs,c.project.key,owner,c.catalog.version,payload)
    }
    if(action==='inspect_environment')return inspectEnvironment(payload,opts,{sessionId:owner,sshStream:evaluator?.run,signal})
    if(action==='catalog_plan'){
      if(!opts.modelConfigs.includes(payload.modelConfig))throw Error('请先选择已授权的模型配置。')
      if(payload.catalogVersion!==c.catalog.version)throw Error('请重新核对当前清单版本。')
      return catalogPlan(c.catalog,await management(owner,c,payload.modelConfig),opts.datasets)
    }
    if(!batchActions.includes(action)||!service.batch)throw Error('当前服务不支持该批量操作。')
    if(action==='batch_start'&&input.confirmed===true&&c.project)await projects.remember(c.project.key,owner)
    const currentOptions=async()=>{
      const current=await context(owner)
      return {...options(owner),catalog:current.catalog,projectKey:current.project?.key}
    }
    return service.batch(owner,input,{...opts,catalog:c.catalog,projectKey:c.project?.key,currentOptions})
  }
  async function caseAction(owner,c,input) {
    const {action,caseId,modelConfig,catalogVersion,record,confirmed}=input
    if(action==='case_history' && c.catalog && c.catalog.version!==catalogVersion && catalogs.version && typeof catalogVersion==='string') {
      c={...c,catalog:await catalogs.version(c.project.key,catalogVersion)}
    }
    if(!c.catalog || c.catalog.version!==catalogVersion)throw Error('清单已变更，请刷新核对后再操作。')
    if(action==='accuracy_rules_preview')return describe(owner,await catalogs.previewAccuracyRules(c.project.key,catalogVersion,input.accuracyRules))
    if(!caseId||!c.catalog.cases.some(row=>row.id===caseId))throw Error('当前清单不存在该用例。')
    if(action==='rule_preview')return describe(owner,await catalogs.previewPerformanceRule(c.project.key,catalogVersion,caseId,input.performanceRule))
    if(!records)throw Error('当前宿主未接入人工记录存储。')
    if(!options(owner).modelConfigs.includes(modelConfig) && modelConfig!==projectScope)throw Error('请选择有效的模型配置或项目范围。')
    const key=scope(c,modelConfig)
    if(action==='case_history')return {caseId,modelConfig,catalogVersion,history:caseHistory(c.catalog,await history(c.project,owner,await service.list(owner)),modelConfig,await records.list(key),caseId)}
    if(action!=='record_case'||confirmed!==true)throw Error('请明确确认用例、结果、来源与记录范围。')
    const entry=await records.append(key,caseId,record)
    return {entry,catalogVersion,modelConfig}
  }
  async function start(owner,input,c,agent) {
    if(c.catalog && input.catalogVersion!==c.catalog.version) throw new Error('清单已变更或尚未核对。请重新预览计划。')
    if(c.project) await projects.remember(c.project.key,owner)
    return service.start(owner,input,{...options(owner,agent),catalog:c.catalog,projectKey:c.project?.key})
  }
  async function verifyExisting(owner,runId,input,c,agent) {
    if (input.confirmed !== true || !c.catalog || input.catalogVersion !== c.catalog.version) throw new Error('请核对当前清单并确认复核原产物。')
    return service.verifyExisting(owner,runId,{...options(owner,agent),catalog:c.catalog,projectKey:c.project.key})
  }
  return {
    tool(ctx) {return ctx.tools.register({name,description:'停止长稳用 action=stop、runId、confirmed:true，只阻止后续请求并核验已完成样本，不宣称终止在途服务请求。长稳 testType=stability，指定 durationSeconds、intervalSeconds、windowSeconds、maxConsecutiveErrors、模型、位置及清单版本，先 plan，确认后原参数加 planId 与 confirmed:true start。project_tasks 只读查同项目跨会话运行摘要，可按 modelConfig 过滤，下一页传 cursor=nextCursor；inspect_environment 只读检查指定评测机的工具环境；catalog_plan 按 modelConfig、catalogVersion 规划待测清单，不执行。混合批量用 batch_plan 传 loads（按序 1–16 个完整精度、自然长度性能或定长单档负载，不传 datasets），核预算并明确确认后 batch_start。纯精度批量用 batch_plan 传 datasets、模型、位置、清单版本；确认整批后 batch_start 原参数加 planId、confirmed:true；batch_list 查询，batch_stop 传 batchId 和 confirmed:true 仅停止后续。定长性能使用 performanceMode=fixed_prefix、testType=performance，无 dataset；plan 先核对模型/位置、inputTokens/outputTokens/multiPrefixes/concurrency/numPrompts(每组)，再用返回的 planId、原参数和明确确认 start。按已确认规则逐场景绑定用例，证据不足不计覆盖。摸高增加 ramp:true、slaTtftMs/slaTpotMs 正数平均值阈值，concurrency 为硬上限，先预览全部潜在档含预热的最坏预算；首个未达标档停止。POC 离线清单、覆盖与 AISBench 精度/性能评测。性能需明确 testType=performance、concurrency 和 numPrompts，先 plan 核对负载；与精度共用评测机和模型配置；TextVQA 为图文数据集，仅支持性能测试，首版样本上限 32。options 查环境和当前清单；plan 零推理预览用例；import_preview 预览项目内 Excel；catalog 包含全表能力推荐；accuracy_rules_preview 以 catalogVersion 与 accuracyRules 批量预览已启用上传清单的全量精度关联（每项 caseId,dataset,scope:full,threshold:百分数或 null），不自动启用或推理；rule_preview 为性能编号预览自然长度、定长或摸高新版本规则，不启用，不按原文自动推断；activate 经确认切换项目清单；coverage 查各模块进度、能力和验收；case_history 查指定用例历史；record_case 仅经明确确认保存人工、辅助、外部报告记录或阻塞、不适用等状态，需 caseId、modelConfig、catalogVersion、record、confirmed:true，不启动推理。无模型时人工范围用 __project__；start 真实运行；status 查结果；verify_existing 只复核本会话已有的 AIME 2024 原产物。',
      parameters:{type:'object',required:['action'],additionalProperties:false,properties:{...stabilitySchema,...fixedPrefixSchema,loads:loadsSchema,cursor:{type:'string',maxLength:36},datasets:{type:'array',minItems:1,maxItems:8,uniqueItems:true,items:{type:'string',enum:Object.keys(datasetConfigs)}},batchId:{type:'string',maxLength:36},engine:{type:'string',enum:Object.keys(engines),description:'EvalScope 仅支持 engine=evalscope、dataset=evalscope_prompt、testType=performance，先 plan，再以原参数及 planId 确认 start。'},action:{type:'string',enum:[...extraActions,'options','catalog','plan','import_preview','rule_preview','accuracy_rules_preview','activate','coverage','record_case','case_history','start','stop','status','verify_existing']},testType:{type:'string',enum:['accuracy','performance','stability']},concurrency:{type:'integer',minimum:1,maximum:64},numPrompts:{type:'integer',minimum:1,maximum:1319},caseId:{type:'string',maxLength:96},caseThreshold:{type:'number',minimum:0,maximum:100},accuracyRules:accuracyRulesSchema,record:recordSchema,performanceRule:{oneOf:[performanceRuleSchema,fixedPerformanceRuleSchema]},file:{type:'string'},catalogVersion:{type:'string'},confirmed:{type:'boolean'},location:{type:'string',enum:['local','ssh']},target:{type:'string'},modelConfig:{type:'string'},dataset:{type:'string',enum:[...evaluationDatasetIds,engines.evalscope.dataset]},runId:{type:'string'}}},output:{schema:{type:'object',additionalProperties:true},render:(_args,result)=>[{type:'text',text:JSON.stringify(result)}]},
      async execute({action,runId,file,...input},{agent,signal}) {
        signal?.throwIfAborted(); const owner=ownerId(agent?.session?.id)
        if(action==='stop'){
          if(input.confirmed!==true||!runId)throw Error('停止长稳测试需要 runId 和 confirmed:true。')
          const result=await service.stop(owner,runId,{confirmed:true,sshTargets:options(owner,agent).sshTargets})
          return {accepted:true,run:brief(result.run),note:result.note}
        }
        if(action==='status'){const r=runId?await service.get(owner,runId):(await service.list(owner))[0];return r?brief(r):{status:'not-found'}}
        const c=await context(owner,agent), opts=options(owner,agent)
        if(extraActions.includes(action))return workbenchAction(owner,c,agent,{action,...input},signal)
        if(action==='catalog')return {active:describe(owner,c.catalog),pending:describe(owner,await catalogs.pending(c.project.key))}
        if(action==='options')return {...opts,...(c.catalog&&{catalog:{name:c.catalog.name,version:c.catalog.version,source:c.catalog.source,total:c.catalog.cases.length}})}
        if(action==='import_preview')return describe(owner,await catalogs.preview(c.project.key,await chatWorkbook(c.project.directory,file,agent,ctx,signal),basename(file)))
        if(['record_case','case_history','rule_preview','accuracy_rules_preview'].includes(action))return caseAction(owner,c,{...input,action})
        if(input.performanceRule!==undefined)throw new Error('请先用 rule_preview 核对规则，再单独确认启用该版本。')
        if(action==='activate'){if(input.confirmed!==true)throw new Error('请先确认切换项目清单。');return catalogs.activate(c.project.key,input.catalogVersion)}
        if(action==='verify_existing')return brief(await verifyExisting(owner,runId,input,c,agent))
        if(action==='plan'){
          if(input.testType==='stability')return service.planStability(owner,input,{...opts,catalog:c.catalog,projectKey:c.project?.key})
          if(engineFor(input)==='evalscope') return service.planPrompt(owner,input,{...opts,catalog:c.catalog,projectKey:c.project?.key})
          if((input.location || input.modelConfig!==undefined) && !opts.modelConfigs.includes(input.modelConfig))throw Error('模型配置未授权。')
          if(input.location==='ssh'&&!opts.allowedTargets.includes(input.target))throw Error('当前会话未绑定该评测机。')
          if(input.performanceMode==='fixed_prefix') return service.planFixed(owner,input,{...opts,catalog:c.catalog,projectKey:c.project?.key})
          const load=evaluationLoad(input)
          // TextVQA is image+text and performance-only; accuracy keeps its own map.
          if(!Object.hasOwn(load?performanceDatasetConfigs:datasetConfigs,input.dataset))throw new Error('请选择已接入的数据集。')
          const performancePlan=load && planPerformanceCases(c.catalog,input)
          return {catalogVersion:c.catalog.version,name:c.catalog.name,source:c.catalog.source,executes:false,
            ...(load?{testType:'performance',modelConfig:input.modelConfig,dataset:input.dataset,performance:load,performancePlan,cases:performancePlan.matched,note:(input.dataset==='textvqa'?'每个请求将向所选模型服务发送题面和一张 JPEG 图片。':'')+(performancePlan.matched.length?'拟验证 '+performancePlan.matched.length+' 条性能用例；仅完整实测证据计覆盖。':'独立性能测量，预计新增覆盖 0 条。')}:{cases:planCases(c.catalog,input.dataset,input.modelConfig,input)})}
        }
        if(action==='coverage') return management(owner,c,input.modelConfig || projectScope)
        if(action!=='start')throw new Error('未知评测操作。')
        if(!opts.modelConfigs.includes(input.modelConfig))throw new Error('没有可用的受信模型配置。')
        if(input.confirmed!==true)throw new Error('用户明确要求运行后才可启动评测。')
        return brief(await start(owner,input,c,agent))
      }})},
    async resource(request){const json=(v,status=200)=>Response.json(v,{status,headers:{'cache-control':'no-store'}})
      try {const url=new URL(request.url),q=url.searchParams
        if(request.method==='GET'){
          const owner=ownerId(q.get('sessionId')), c=await context(owner)
          if(q.get('view')==='template' && templatePath)return new Response(await readFile(templatePath),{headers:{'content-type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','content-disposition':'attachment; filename="poc-offline-v2.xlsx"','cache-control':'no-store'}})
          const opts=options(owner,{session:c.project?.session}),cfg=q.get('modelConfig')||opts.modelConfigs[0]||projectScope, dataset=q.get('dataset')||'gsm8k',runs=await service.list(owner)
          let performancePlan
          if(c.catalog && q.get('testType')==='performance' && q.has('concurrency') && q.has('numPrompts')){
            const input={testType:'performance',dataset,modelConfig:cfg,concurrency:Number(q.get('concurrency')),numPrompts:Number(q.get('numPrompts'))}
            // Invalid/incomplete edits must not prevent loading the catalog or run history.
            try {evaluationLoad(input);performancePlan=planPerformanceCases(c.catalog,input)}catch{performancePlan=null}
          }
          const queue=service.batch&&c.catalog?await workbenchAction(owner,c,{session:c.project.session},{action:'batch_list'}):{batches:[]}
          return json({...opts,batches:queue.batches,...(performancePlan!==undefined && {performancePlan}),modelServices:service.configDetails?.()??[],runs:runs.slice(0,30).map(workbenchRun),...(c.catalog && {catalog:describe(owner,c.catalog),pendingCatalog:describe(owner,await catalogs.pending?.(c.project.key)),plan:q.get('testType')==='performance'?[]:planCases(c.catalog,dataset,cfg,{...(q.has('caseId')&&{caseId:q.get('caseId')}),...(q.has('caseThreshold')&&{caseThreshold:q.get('caseThreshold')?.trim()?Number(q.get('caseThreshold')):NaN})}),coverage:await management(owner,c,cfg,runs)})})
        }
        if(request.method!=='POST')return json({error:'不支持的方法'},405)
        if(!sameOriginWrite(request,url))return json({error:`需要同源导入（请求 Origin: ${request.headers.get('origin')||'missing'}，目标 Host: ${url.host}）。请从已登录的 POC 工作台原页面重试；若使用反向代理，确认 Origin 与外部工作台地址一致，并正确转发 Host/Forwarded 头。`},403)
        if(q.get('action')==='preview'){
          if(request.headers.get('content-type')!=='application/octet-stream')return json({error:'需要 XLSX 二进制文件。'},415)
          const {project}=await context(ownerId(q.get('sessionId')));return json(describe(q.get('sessionId'),await catalogs.preview(project.key,await readBounded(request,Math.min(workbookLimit,maxImportBodyBytes)),q.get('filename')||'项目清单.xlsx')))
        }
        if(!/^application\/json(?:;|$)/i.test(request.headers.get('content-type')??''))return json({error:'需要同源 JSON 请求。'},403)
        const {sessionId,...input}=JSON.parse((await readBounded(request,32768)).toString()),owner=ownerId(sessionId),c=await context(owner),agent={session:c.project?.session}
        if(input.action==='stop'){
          if(Object.keys(input).some(key=>!['action','runId','confirmed'].includes(key))||input.confirmed!==true||typeof input.runId!=='string')throw Error('停止长稳测试仅接受 runId 和 confirmed:true。')
          const result=await service.stop(owner,input.runId,{confirmed:true,sshTargets:options(owner,agent).sshTargets})
          return json({accepted:true,run:workbenchRun(result.run),note:result.note})
        }
        if(extraActions.includes(input.action))return json(await workbenchAction(owner,c,agent,input,request.signal))
        if(['record_case','case_history','rule_preview','accuracy_rules_preview'].includes(input.action))return json(await caseAction(owner,c,input))
        if(input.action==='activate'){if(input.confirmed!==true)throw new Error('请确认启用版本。');return json(await catalogs.activate(c.project.key,input.catalogVersion))}
        if(input.action==='verify_existing')return json({run:workbenchRun(await verifyExisting(owner,input.runId,input,c,agent))})
        if(input.action==='status') {
          const run=input.runId?await service.get(owner,input.runId):(await service.list(owner))[0]
          return json({run:run?workbenchRun(run):null},run?200:404)
        }
        if(input.action==='plan'&&input.testType==='stability'){
          const {action,...load}=input
          return json(service.planStability(owner,load,{...options(owner),catalog:c.catalog,projectKey:c.project?.key}))
        }
        if(input.action==='plan' && engineFor(input)==='evalscope') {
          const {action,...load}=input
          return json(service.planPrompt(owner,load,{...options(owner),catalog:c.catalog,projectKey:c.project?.key}))
        }
        if(input.action==='plan' && input.performanceMode==='fixed_prefix') {
          const {action,...load}=input
          return json(service.planFixed(owner,load,{...options(owner),catalog:c.catalog,projectKey:c.project?.key}))
        }
        if(input.action!==undefined&&input.action!=='start')throw Error('未知评测操作。')
        if(input.action==='start') delete input.action
        return json({run:await start(owner,input,c,agent)},202)
      } catch(e){return json({error:String(e.message).slice(0,240)},400)}
    },
  }
}
