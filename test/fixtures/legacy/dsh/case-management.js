import {createHash, randomUUID} from 'node:crypto'
import {mkdir, readFile, readdir, rename, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {coverageSummary, verifiedSplitLabel} from './case-coverage.js'
import {validatePerformanceRule} from './domain/performance-cases.js'

export const projectScope='__project__'
const methods=['manual','assisted','external']
const states=['completed','blocked','excluded','unverified','pending']
const verdicts=['passed','failed','measured']
const text=maxLength=>({type:'string',minLength:1,maxLength})
export const recordSchema={type:'object',additionalProperties:false,required:['method','state','note','operator'],properties:{
  method:{type:'string',enum:methods},state:{type:'string',enum:states},verdict:{type:'string',enum:verdicts},
  note:text(2000),operator:text(100),executedAt:text(40),evidence:text(1024),
}}
// No attachment or user path is opened. Evidence is an opaque, human-reviewed reference.
export function normalizeRecord(input) {
  if(!input || typeof input!=='object' || Array.isArray(input) || !methods.includes(input.method) || !states.includes(input.state)) throw Error('请指定人工、辅助或外部报告来源以及合法的执行状态。')
  const record={}
  for(const [key,v] of Object.entries(input)) {
    const field=recordSchema.properties[key]
    if(!Object.hasOwn(recordSchema.properties,key) || typeof v!=='string' || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(v) || (field.maxLength && v.length>field.maxLength))throw Error('记录含不支持的字段、控制字符或字段过长。')
    if(v.trim())record[key]=v.trim()
  }
  if(!record.operator || !record.note)throw Error('记录必须填写经办人以及实际结果或状态原因。')
  if(record.executedAt) {
    const time=Date.parse(record.executedAt)
    if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(record.executedAt)|| !Number.isFinite(time) || time>Date.now()+60000)throw Error('执行时间须为带时区、非未来的实际时间。')
    const date=record.executedAt.slice(0,10)
    if(new Date(date+'T00:00:00Z').toISOString().slice(0,10)!==date)throw Error('执行日期无效。')
    record.executedAt=new Date(time).toISOString()
  }
  if(record.state==='completed') {
    if(!record.executedAt || !verdicts.includes(record.verdict))throw Error('已完成需要实际执行时间和验收结论。')
    if(record.method!=='manual'&&!record.evidence)throw Error('辅助执行和外部报告须提供可追溯的证据引用。')
  } else if(record.verdict) throw Error('未完成、阻塞和不适用记录不能包含验收结论。')
  return record
}

// One immutable file per decision. Atomic publication avoids torn reads across sessions.
export function createCaseRecords(root) {
  const directory=({projectKey,catalogVersion,modelConfig})=>join(root,createHash('sha256').update(JSON.stringify([projectKey,catalogVersion,modelConfig])).digest('hex'))
  let last=0
  return {
    async append(scope,caseId,input) {
      const record=normalizeRecord(input), dir=directory(scope)
      await mkdir(dir,{recursive:true,mode:0o700})
      last=Math.max(Date.now(),last+1)
      const id=randomUUID(), entry={...record,caseId,id,at:new Date(last).toISOString()}
      const tmp=join(dir,id+'.tmp')
      await writeFile(tmp,JSON.stringify(entry),{flag:'wx',mode:0o600});await rename(tmp,join(dir,id+'.json'))
      return entry
    },
    async list(scope) {
      const dir=directory(scope);let names
      try { names=await readdir(dir) }catch(e){if(e.code==='ENOENT')return [];throw e}
      const rows=[]
      for(const name of names)if(/^[0-9a-f-]{36}\.json$/.test(name)) {
        const {id,at,caseId,...record}=JSON.parse(await readFile(join(dir,name),'utf8'))
        if(name!==id+'.json'||!Number.isFinite(Date.parse(at))||typeof caseId!=='string')throw Error('人工记录损坏，请检查记录存储。')
        rows.push({id,at,caseId,...normalizeRecord(record)})
      }
      return rows.sort((a,b)=>a.at.localeCompare(b.at))
    },
  }
}

// A module label alone cannot attest to complete automation. Only confirmed rules qualify.
export const capabilityRegistry=[
  {id:'accuracy',matches:c=>c.kind==='accuracy'&&c.scope==='full'&&!!verifiedSplitLabel(c.dataset)},
  ...['natural','fixed_prefix','sla_ramp'].map(mode=>({id:'performance.'+mode,matches:(c,model)=>{
    const r=c.performanceRule
    if(c.kind!=='performance'||!r||(r.modelConfig&&r.modelConfig!==model))return false
    if(mode!==(r.ramp?'sla_ramp':r.performanceMode==='fixed_prefix'?'fixed_prefix':'natural'))return false
    try {validatePerformanceRule(r);return true}catch{return false}
  }})),
]
function capability(c,model) {
  const executor=capabilityRegistry.find(x=>x.matches(c,model))
  if(executor)return {capability:'supported',executor:executor.id}
  if(c.kind==='accuracy'&&c.dataset)return {capability:'partial'}
  return {capability:['performance','accuracy'].includes(c.kind)?'unlinked':'unsupported'}
}
const labels={accuracy:'精度',performance:'性能',stability:'长稳',reliability:'可靠性',other:'其他'}
const moduleName=c=>c.module||labels[c.kind]||'其他'
const byTime=(a,b)=>a.at.localeCompare(b.at)
function boundRuns(catalog,runs,model){
  return runs.filter(r=>r.modelConfig===model&&r.caseCoverage?.modelConfig===model&&r.caseCoverage.catalogVersion===catalog.version&&r.caseCoverage.source===catalog.source)
}
function autoEntry(run,verified) {
  const state=verified?'completed':run.status==='running'?'running':run.status==='failed'?'error':'unverified'
  return {method:'automatic',state,verdict:verified?.status??null,runId:run.runId,at:run.finishedAt??run.createdAt??'',...(verified??{}),reason:run.error??run.caseCoverage?.cases?.find(c=>c.id===verified?.id)?.reason}
}
export function caseHistory(catalog,runs,model,records,id) {
  const events=records.filter(r=>r.caseId===id)
  for(const r of boundRuns(catalog,runs,model)) {
    const binding=r.caseCoverage.cases.find(x=>x.id===id)
    if(!binding)continue
    const result=coverageSummary(catalog,[r],model).caseResults.find(x=>x.id===id)
    const entry=autoEntry(r,result)
    events.push({...entry,reason:entry.reason||binding.reason})
  }
  return events.sort(byTime).reverse()
}
function stats(rows) {
  const count=test=>rows.filter(test).length
  const total=rows.length, applicableRows=rows.filter(r=>r.state!=='excluded'), applicable=applicableRows.length
  const covered=applicableRows.filter(r=>r.verdict).length
  const passed=count(r=>r.verdict==='passed'),failed=count(r=>r.verdict==='failed')
  const automaticSupported=applicableRows.filter(r=>r.capability==='supported').length
  const automaticCovered=applicableRows.filter(r=>r.automaticVerified).length
  const pct=(n,d)=>d?100*n/d:null
  return {total,applicable,excluded:total-applicable,covered,passed,failed,measured:count(r=>r.verdict==='measured'),automaticCovered,automaticSupported,
    coverageRate:pct(covered,applicable),automationRate:pct(automaticSupported,applicable),automaticCoverageRate:pct(automaticCovered,applicable),passRate:pct(passed,passed+failed)}
}
export function managedCoverage(catalog,runs,model,records=[]) {
  const verified=coverageSummary(catalog,runs,model)
  const automatic=new Map(verified.caseResults.map(x=>[x.id,{...x,method:'automatic'}]))
  const latest=new Map(), decisions=new Map(), acceptedManual=new Map()
  for(const run of boundRuns(catalog,runs,model))for(const c of run.caseCoverage.cases){
    const v=automatic.get(c.id), item=autoEntry(run,v?.runId===run.runId?v:undefined)
    if(!latest.has(c.id)||byTime(latest.get(c.id),item)<0)latest.set(c.id,item)
  }
  for(const item of records){
    const id=item.caseId
    if(!decisions.has(id)||byTime(decisions.get(id),item)<0)decisions.set(id,item)
    if(item.state==='completed' && (!acceptedManual.has(id)||byTime(acceptedManual.get(id),item)<0)) acceptedManual.set(id,item)
  }
  const caseResults=[]
  const rows=catalog.cases.map(c=>{
    const manual=decisions.get(c.id), auto=automatic.get(c.id), last=latest.get(c.id)
    // Exclusion is an explicit project decision. It survives reruns until explicitly revised.
    const excluded=manual?.state==='excluded'
    const current=manual&&(excluded||!last||byTime(last,manual)<=0)?manual:last
    const accepted=acceptedManual.get(c.id)
    const selected=excluded?null:accepted&&(!auto||byTime(auto,accepted)<=0)?{id:c.id,at:accepted.at,method:accepted.method,status:accepted.verdict,recordId:accepted.id}:auto
    if(selected)caseResults.push(selected)
    return {id:c.id,module:moduleName(c),kind:c.kind,...capability(c,model),state:current?.state??'pending',method:selected?.method??current?.method??null,verdict:selected?.status??null,
      automaticVerified:!!auto,...(current && {latestMethod:current.method,at:current.at}),...(current?.runId && {runId:current.runId}),...((current?.note||current?.reason)&&{reason:current.note||current.reason})}
  })
  const byModule=[...new Set(rows.map(r=>r.module))].map(module=>({module,...stats(rows.filter(r=>r.module===module))}))
  const byKind=Object.fromEntries(Object.keys(labels).map(k=>[k,stats(rows.filter(r=>r.kind===k))]))
  return {...verified,...stats(rows),rows,byModule,byKind,caseResults,coveredIds:caseResults.map(e=>e.id)}
}
