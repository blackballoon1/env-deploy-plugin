import {fixedBudget} from './fixed-prefix.js'
import {verifiedSplitCount} from './verified-score.js'
import {planCandidate} from './catalog-plan-candidate.js'

function budgetFor(load){
  if(load.engine==='fixed')return fixedBudget(load)
  if(load.testType==='accuracy')return {accuracySamples:verifiedSplitCount(load.dataset)}
  return {formalRequests:load.numPrompts}
}
function stage(load){
  return load.testType==='accuracy'?1:load.engine==='aisbench'?2:load.ramp?4:3
}

// Only active, verified mappings qualify. Suggestions and workbook text never
// become executable parameters. Group fixed scenarios by the actual workload.
export function catalogPlan(catalog,coverage,datasets) {
  if(coverage.catalogVersion&&coverage.catalogVersion!==catalog.version)throw Error('覆盖状态与清单版本不一致，请刷新。')
  const states=new Map(coverage.rows.map(row=>[row.id,row]))
  const groups=new Map(),review=[],omitted=[],retest=[]
  for(const row of catalog.cases){
    const status=states.get(row.id),rule=row.performanceRule
    if(!status){review.push({id:row.id,reason:'未取得当前范围状态',missing:['刷新覆盖状态']});continue}
    const {id,state,verdict}=status
    if(['excluded','running','blocked'].includes(state)){
      omitted.push({id,state,verdict});continue
    }
    // A later failed attempt does not invalidate an earlier accepted verdict.
    if(verdict==='failed'||['error','unverified'].includes(state)){
      const reason=verdict==='failed'?'未达标，核对验收门槛和历史证据':state==='error'?'执行异常，先排查失败原因':'待核验，先补齐证据'
      retest.push({id,state,verdict,reason});continue
    }
    if(state!=='pending'||verdict){
      omitted.push({id,state,verdict});continue
    }
    if(!rule&&!(row.kind==='accuracy'&&row.dataset&&row.scope==='full')){
      review.push({id,...planCandidate(row,datasets,catalog.source)});continue
    }
    const issue=rule?.modelConfig&&rule.modelConfig!==coverage.modelConfig?'不符合限定模型配置':
      status.capability!=='supported'?(status.capability==='partial'?'自动核验证据不足':'需先确认规则或提供人工证据'):
      row.kind==='accuracy'&&(!datasets.includes(row.dataset)||!verifiedSplitCount(row.dataset))?'未启用或无法核验该数据集':null
    if(issue){review.push({id,reason:issue,missing:[rule?'核对已配置的模型与规则':'人工核验或外部证据']});continue}
    const load=rule?.performanceMode==='fixed_prefix'?
      {engine:'fixed',testType:'performance',performanceMode:'fixed_prefix',inputTokens:rule.inputTokens,outputTokens:rule.outputTokens,multiPrefixes:rule.multiPrefixes,concurrency:rule.concurrency,numPrompts:rule.numPrompts,cardCount:rule.cardCount,ramp:rule.ramp,slaTtftMs:rule.slaTtftMs,slaTpotMs:rule.slaTpotMs}:
      rule?{engine:'aisbench',testType:'performance',dataset:rule.dataset,concurrency:rule.concurrency,numPrompts:rule.numPrompts}:
      {engine:'aisbench',testType:'accuracy',dataset:row.dataset}
    const key=JSON.stringify(load)
    if(!groups.has(key))groups.set(key,{load,ids:[],budget:budgetFor(load)})
    groups.get(key).ids.push(row.id)
  }
  const ordered=[...groups.values()].sort((a,b)=>stage(a.load)-stage(b.load)||(a.load.concurrency??0)-(b.load.concurrency??0))
  const budget={accuracySamples:0,formalRequests:0,warmupRequests:0,formalTargetTokens:0,warmupTargetTokens:0}
  for(const [index,group] of ordered.entries()){
    group.order=index+1
    for(const key of Object.keys(budget))budget[key]+=group.budget[key]??0
  }
  return {executes:false,catalogVersion:catalog.version,modelConfig:coverage.modelConfig,groups:ordered,budget,review,retest,omitted}
}
