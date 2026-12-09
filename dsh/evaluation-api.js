import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { performanceOptions, evaluationLoad } from './domain/performance-evaluation.js'
import { planPerformanceCases, performanceCaseMetrics } from './domain/performance-cases.js'
import { datasetConfigs, evaluationDatasetIds, performanceDatasetConfigs } from './evaluation.js'
import { coverageSummary, planCases } from './case-coverage.js'
import { workbookLimit, chatWorkbook } from './evaluation-project.js'

const metricField={type:'string',enum:performanceCaseMetrics}
const performanceRuleSchema={type:'object',additionalProperties:false,required:['dataset','concurrency','numPrompts','inputLength','metrics'],properties:{dataset:{type:'string',enum:performanceOptions.datasets},concurrency:{type:'integer',minimum:1,maximum:64},numPrompts:{type:'integer',minimum:1,maximum:1319},inputLength:{type:'string',enum:['natural']},metrics:{type:'array',minItems:1,maxItems:6,uniqueItems:true,items:metricField},modelConfig:{type:'string',maxLength:120},thresholds:{type:'array',maxItems:12,items:{type:'object',required:['metric','op','value'],additionalProperties:false,properties:{metric:metricField,op:{type:'string',enum:['>=','<=']},value:{type:'number',minimum:0}}}}}}
const name = 'run_ascend_evaluation'
const brief = r => ({runId:r.runId, status:r.status, phase:r.phase, dataset:r.dataset, modelConfig:r.modelConfig,
  ...(r.performance && {testType:'performance',performance:r.performance,catalogVersion:r.catalogVersion,...(r.performanceEvidence && {performanceEvidence:r.performanceEvidence})}),
  ...(r.caseCoverage && {caseCoverage:r.caseCoverage}), metrics:(Array.isArray(r.metrics)?r.metrics:[]).slice(0,r.performance?32:3).map(({metric,value,unit})=>({metric,value,...(unit && {unit})})),
  ...(r.evidence && {samples: {expected:r.evidence.expected, valid:r.evidence.valid, correct:r.evidence.correct}}), ...(r.error && {note:r.error})})
// 旧记录可能没有 metrics 字段；这里兜底成空数组，避免整份运行列表因为一条旧记录读不出来。
const workbenchRun = r => ({...r, logs:(r.logs??[]).slice(-5).map(line => line.slice(0,300)), metrics:Array.isArray(r.metrics)?r.metrics.slice(0,40):[]})
const ownerId = id => {
  if(typeof id!=='string' || !/^[a-zA-Z0-9][\w.:-]{0,199}$/.test(id)) throw new Error('需要有效的当前 DSH 会话。')
  return id
}
async function readBounded(request,max) {
  if(Number(request.headers.get('content-length'))>max) throw new Error('请求过大。')
  const reader=request.body?.getReader(), chunks=[]; let size=0
  if(!reader) throw new Error('空请求。')
  try {while(true){const {done,value}=await reader.read(); if(done)break; size+=value.length; if(size>max){await reader.cancel();throw new Error('请求过大。')} chunks.push(value)}} finally {reader.releaseLock()}
  return Buffer.concat(chunks,size)
}
export function evaluationBindings(service,targets,{catalogs,projects,templatePath}={}) {
  const options = owner => {
    const sshTargets=targets.get(owner)??[]
    return {performance:performanceOptions,sshTargets, allowedTargets:sshTargets.map(m=>m.target),localAvailable:service.localAvailable,modelConfigs:service.configs?.()??[],datasets:service.datasets?.()??Object.keys(datasetConfigs).filter(id=>id!=='livecodebench')}
  }
  const context=async(owner,agent)=>{
    if(!catalogs)return {}
    const project=await projects.resolve(owner,agent)
    return {project,catalog:await catalogs.active(project.key)}
  }
  async function history(project,owner,local) {
    const rows=[...local]; for(const id of await projects.members(project.key)) if(id!==owner)rows.push(...await service.list(id))
    return rows.filter(r=>r.projectKey===project.key)
  }
  async function start(owner,input,c) {
    if(c.catalog && input.catalogVersion!==c.catalog.version) throw new Error('清单已变更或尚未核对。请重新预览计划。')
    if(c.project) await projects.remember(c.project.key,owner)
    return service.start(owner,input,{...options(owner),catalog:c.catalog,projectKey:c.project?.key})
  }
  async function verifyExisting(owner, runId, input, c) {
    if (input.confirmed !== true || !c.catalog || input.catalogVersion !== c.catalog.version) throw new Error('请核对当前清单并确认复核原产物。')
    return service.verifyExisting(owner,runId,{...options(owner),catalog:c.catalog,projectKey:c.project.key})
  }
  return {
    tool(ctx) {return ctx.tools.register({name,description:'POC 离线清单、覆盖与 AISBench 精度/性能评测。性能需明确 testType=performance、concurrency 和 numPrompts，先 plan 核对负载；与精度共用评测机和模型配置；TextVQA 为图文数据集，仅支持性能测试，首版样本上限 32。options 查环境和当前清单；plan 零推理预览用例；import_preview 预览项目内 Excel；rule_preview 仅为已启用自定义清单中的性能编号预览新版本规则，不启用，不按原文自动推断；activate 经确认切换项目清单；coverage 查累计；start 真实运行；status 查结果；verify_existing 只复核本会话已有的 AIME 2024 原产物。',
      parameters:{type:'object',required:['action'],additionalProperties:false,properties:{action:{type:'string',enum:['options','catalog','plan','import_preview','rule_preview','activate','coverage','start','status','verify_existing']},testType:{type:'string',enum:['accuracy','performance']},concurrency:{type:'integer',minimum:1,maximum:64},numPrompts:{type:'integer',minimum:1,maximum:1319},caseId:{type:'string',maxLength:96},caseThreshold:{type:'number',minimum:0,maximum:100},performanceRule:performanceRuleSchema,file:{type:'string'},catalogVersion:{type:'string'},confirmed:{type:'boolean'},location:{type:'string',enum:['local','ssh']},target:{type:'string'},modelConfig:{type:'string'},dataset:{type:'string',enum:evaluationDatasetIds},runId:{type:'string'}}},output:{schema:{type:'object',additionalProperties:true},render:(_args,result)=>[{type:'text',text:JSON.stringify(result)}]},
      async execute({action,runId,file,...input},{agent,signal}) {
        signal?.throwIfAborted(); const owner=ownerId(agent?.session?.id)
        if(action==='status'){const r=runId?await service.get(owner,runId):(await service.list(owner))[0];return r?brief(r):{status:'not-found'}}
        const c=await context(owner,agent), opts=options(owner)
        if(action==='catalog')return {active:c.catalog,pending:await catalogs.pending(c.project.key)}
        if(action==='options')return {...opts,...(c.catalog&&{catalog:{name:c.catalog.name,version:c.catalog.version,source:c.catalog.source,total:c.catalog.cases.length}})}
        if(action==='import_preview')return catalogs.preview(c.project.key,await chatWorkbook(c.project.directory,file,agent,ctx,signal),basename(file))
        if(action==='rule_preview')return catalogs.previewPerformanceRule(c.project.key,input.catalogVersion,input.caseId,input.performanceRule)
        if(input.performanceRule!==undefined)throw new Error('请先用 rule_preview 核对规则，再单独确认启用该版本。')
        if(action==='activate'){if(input.confirmed!==true)throw new Error('请先确认切换项目清单。');return catalogs.activate(c.project.key,input.catalogVersion)}
        if(action==='plan'){
          const load=evaluationLoad(input)
          // TextVQA is image+text and performance-only; accuracy keeps its own map.
          if(!Object.hasOwn(load?performanceDatasetConfigs:datasetConfigs,input.dataset))throw new Error('请选择已接入的数据集。')
          const performancePlan=load && planPerformanceCases(c.catalog,input)
          return {catalogVersion:c.catalog.version,name:c.catalog.name,source:c.catalog.source,executes:false,
            ...(load?{testType:'performance',modelConfig:input.modelConfig,dataset:input.dataset,performance:load,performancePlan,cases:performancePlan.matched,note:(input.dataset==='textvqa'?'每个请求将向所选模型服务发送题面和一张 JPEG 图片。':'')+(performancePlan.matched.length?'拟验证 '+performancePlan.matched.length+' 条性能用例；仅完整实测证据计覆盖。':'独立性能测量，预计新增覆盖 0 条。')}:{cases:planCases(c.catalog,input.dataset,input.modelConfig,input)})}
        }
        if(action==='coverage'){if(!input.modelConfig)throw new Error('请指定要统计的模型配置。');return coverageSummary(c.catalog,await history(c.project,owner,await service.list(owner)),input.modelConfig)}
        if(action!=='start')throw new Error('未知评测操作。')
        if(!opts.modelConfigs.includes(input.modelConfig))throw new Error('没有可用的受信模型配置。')
        if(input.confirmed!==true)throw new Error('用户明确要求运行后才可启动评测。')
        return brief(await start(owner,input,c))
      }})},
    async resource(request){const json=(v,status=200)=>Response.json(v,{status,headers:{'cache-control':'no-store'}})
      try {const url=new URL(request.url),q=url.searchParams
        if(request.method==='GET'){
          const owner=ownerId(q.get('sessionId')), c=await context(owner)
          if(q.get('view')==='template' && templatePath)return new Response(await readFile(templatePath),{headers:{'content-type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','content-disposition':'attachment; filename="poc-offline-v1.xlsx"','cache-control':'no-store'}})
          const opts=options(owner),cfg=q.get('modelConfig')||opts.modelConfigs[0]||'', dataset=q.get('dataset')||'gsm8k',runs=await service.list(owner)
          let performancePlan
          if(c.catalog && q.get('testType')==='performance' && q.has('concurrency') && q.has('numPrompts')){
            const input={testType:'performance',dataset,modelConfig:cfg,concurrency:Number(q.get('concurrency')),numPrompts:Number(q.get('numPrompts'))}
            // Invalid/incomplete edits must not prevent loading the catalog or run history.
            try {evaluationLoad(input);performancePlan=planPerformanceCases(c.catalog,input)}catch{performancePlan=null}
          }
          return json({...opts,...(performancePlan!==undefined && {performancePlan}),modelServices:service.configDetails?.()??[],runs:runs.slice(0,30).map(workbenchRun),...(c.catalog && {catalog:c.catalog,pendingCatalog:await catalogs.pending?.(c.project.key),plan:q.get('testType')==='performance'?[]:planCases(c.catalog,dataset,cfg),coverage:coverageSummary(c.catalog,await history(c.project,owner,runs),cfg)})})
        }
        if(request.method!=='POST')return json({error:'不支持的方法'},405)
        if(request.headers.get('origin')!==url.origin)return json({error:'需要同源请求。'},403)
        if(q.get('action')==='preview'){
          if(request.headers.get('content-type')!=='application/octet-stream')return json({error:'需要 XLSX 二进制文件。'},415)
          const {project}=await context(ownerId(q.get('sessionId')));return json(await catalogs.preview(project.key,await readBounded(request,workbookLimit),q.get('filename')||'项目清单.xlsx'))
        }
        if(!/^application\/json(?:;|$)/i.test(request.headers.get('content-type')??''))return json({error:'需要同源 JSON 请求。'},403)
        const {sessionId,...input}=JSON.parse((await readBounded(request,4096)).toString()),owner=ownerId(sessionId),c=await context(owner)
        if(input.action==='activate'){if(input.confirmed!==true)throw new Error('请确认启用版本。');return json(await catalogs.activate(c.project.key,input.catalogVersion))}
        if(input.action==='verify_existing')return json({run:workbenchRun(await verifyExisting(owner,input.runId,input,c))})
        return json({run:await start(owner,input,c)},202)
      } catch(e){return json({error:String(e.message).slice(0,240)},400)}
    },
  }
}
