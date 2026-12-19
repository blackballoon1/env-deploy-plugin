// Never expose another session's identity, SSH target, raw logs, paths or evidence.
const states=['running','stopping','completed','incomplete','failed','cancelled']
const phases=['submitted','preflight','evaluating','collecting']
const validId=s=>typeof s==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(s)
const timestamp=s=>typeof s==='string'&&Number.isFinite(Date.parse(s))?new Date(s).toISOString():undefined
const short=s=>typeof s==='string'&&/^[\w.+-]{1,120}$/.test(s)?s:undefined
export function projectTasks(runs,projectKey,owner,version,input){
  if(!projectKey||!owner||!version)throw Error('当前会话未关联有效的测试项目。')
  if(Object.keys(input).some(k=>!['modelConfig','cursor'].includes(k))||('modelConfig' in input&&!short(input.modelConfig))||('cursor' in input&&!validId(input.cursor)))throw Error('请核对任务筛选条件。')
  const tasks=new Map()
  for(const run of runs){
    if(run?.projectKey!==projectKey||!validId(run.runId)||!states.includes(run.status)||!timestamp(run.createdAt)||!['accuracy','performance','stability'].includes(run.testType))continue
    if(input.modelConfig&&run.modelConfig!==input.modelConfig)continue
    const catalog=run.catalogVersion??run.caseCoverage?.catalogVersion
    const fixed=run.performance?.mode==='fixed_prefix'
    const engine=run.engine??(fixed?'fixed':'aisbench')
    tasks.set(run.runId,{runId:run.runId,currentSession:run.sessionId===owner,currentCatalog:catalog===version,
      modelConfig:short(run.modelConfig),testType:run.testType,dataset:fixed?(run.performance?.ramp?'ramp':'fixed_prefix'):short(run.dataset),
      engine:['aisbench','evalscope','fixed','stability'].includes(engine)?engine:undefined,
      status:run.status,phase:phases.includes(run.phase)?run.phase:undefined,createdAt:timestamp(run.createdAt),finishedAt:timestamp(run.finishedAt)})
  }
  const ordered=[...tasks.values()].sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||a.runId.localeCompare(b.runId))
  if(input.cursor&&!tasks.has(input.cursor))throw Error('任务分页已失效，请从首页刷新。')
  const start=input.cursor?ordered.findIndex(r=>r.runId===input.cursor)+1:0
  const items=ordered.slice(start,start+30)
  return {executes:false,total:ordered.length,running:ordered.filter(row=>row.status==='running'||row.status==='stopping').length,items,...(start+items.length<ordered.length&&{nextCursor:items.at(-1).runId})}
}
