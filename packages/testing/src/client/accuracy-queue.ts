import {isSuiteBatch} from '../../dsh/domain/evalscope-suite.js'
import {evaluationLoad} from '../../dsh/domain/performance-evaluation.js'

export type ReuseMode='failed'|'unsubmitted'|'all'
export type MixedLoad=
  | {testType:'accuracy';dataset:'gsm8k'|'aime2024'|'aime2026'}
  | {testType:'performance';dataset:'gsm8k'|'aime2024'|'textvqa';concurrency:number;numPrompts:number}
  | {testType:'performance';performanceMode:'fixed_prefix';ramp?:true;slaTtftMs?:number;slaTpotMs?:number;inputTokens:number;outputTokens:number;multiPrefixes:number;concurrency:number;numPrompts:number}

export interface QueueScope {
  sessionId:string; modelConfig:string; location:'local'|'ssh'; target?:string; catalogVersion:string
}
export interface BatchRecord extends Omit<QueueScope,'sessionId'> {
  batchId:string; sessionId?:string; port?:number; status:'queued'|'running'|'stopping'|'completed'|'stopped'|'failed'|'interrupted'|'skipped'
  mode?:'mixed'|'evalscope';scenarioIndex?:number;scenarioCount?:number;createdAt:string;finishedAt?:string;error?:string
  budget?:{numPrompts:number;preheat:number;total:number;tokens:number}
  items:{dataset:string;caseIds?:string[];load?:MixedLoad|{engine:'evalscope';testType:'performance';dataset:'evalscope_suite';suite:Record<string,unknown>};reused?:boolean;status:'queued'|'running'|'completed'|'failed'|'incomplete'|'skipped'|'interrupted';runId?:string;error?:string}[]
}
export function batchProgress(batch:BatchRecord){
  const {items,status}=batch
  const index=status==='running'||status==='stopping'?items.findIndex(i=>i.status==='running'):-1
  const current=index<0?undefined:items[index]
  const done=items.filter(i=>i.status==='completed').length
  const waiting=items.filter(i=>i.status==='queued').length
  const position=current?`正在执行第 ${index+1}/${items.length} 项`:
    status==='running'?(waiting?'准备下一项':'正在汇总结果'):''
  return {current,done,waiting,position}
}
export function batchKind(batch:BatchRecord){
  const evalscope=isSuiteBatch(batch)
  const performance=evalscope||batch.items.some(i=>i.load?.testType==='performance'||i.dataset==='fixed_prefix')
  const accuracy=!evalscope&&batch.items.some(i=>i.load?.testType==='accuracy'||(!i.load&&i.dataset!=='fixed_prefix'))
  const position=batch.scenarioCount&&batch.scenarioIndex?` ${batch.scenarioIndex}/${batch.scenarioCount}`:''
  const label=evalscope?'EvalScope 性能场景'+position:performance&&accuracy?'精度与性能混合批次':performance?'性能批次':accuracy?'精度批次':'测试批次'
  return {evalscope,performance,accuracy,label}
}
export function batchBudget(batch:BatchRecord){
  const b=batch.budget
  return b?`新增预算（不含复用）· 正式 ${b.numPrompts} + 预热 ${b.preheat} = ${b.total} 次 · ${b.tokens.toLocaleString('zh-CN')} token`:''
}
export interface QueuePlan {
  planId:string; scope:QueueScope; port?:number
  items:{dataset:string;cases:{id:string;threshold?:number|null}[]}[]
}
export type BatchRequest=(url:string,init:RequestInit)=>Promise<any>
export const isBatchActive=(batch:BatchRecord)=>batch.status==='queued'||batch.status==='running'||batch.status==='stopping'

export function initialSelection(initial:string,initialDatasets?:string[]) {
  return [...new Set(initialDatasets??[initial])]
}

// An interrupted item may already be executing on the evaluator. Never include
// it among unsubmitted items, even if Host did not persist its run ID.
function reusableItems(batch:BatchRecord,mode:ReuseMode) {
  if(isBatchActive(batch)||batch.items.some(i=>i.status==='running'))return []
  if(mode==='all')return batch.items
  if(mode!=='failed'&&mode!=='unsubmitted')return []
  return batch.items.filter(i=>mode==='failed' ? i.status==='failed'||i.status==='incomplete'
    : !i.runId&&(i.status==='skipped'||i.status==='queued'))
}

export function reusableDatasets(batch:BatchRecord,mode:ReuseMode) {
  if(batch.mode!==undefined||batch.items.some(i=>'load' in i))return []
  return reusableItems(batch,mode).map(i=>i.dataset)
}

// Rebuild the load, not the run. Reject unknown load fields (e.g. a future SLA
// mode) rather than silently downgrading them to an ordinary performance test.
export function checkedBatchLoad(item:BatchRecord['items'][number]):MixedLoad|undefined {
  const load=item.load
  if(!load||typeof load!=='object'||Array.isArray(load)||'engine' in load)return
  let result:MixedLoad
  if(load.testType==='accuracy'){
    if(!['gsm8k','aime2024','aime2026'].includes(load.dataset)||item.dataset!==load.dataset)return
    result={testType:'accuracy',dataset:load.dataset}
  }else if(load.testType==='performance'){
    const {concurrency,numPrompts}=load
    if('performanceMode' in load){
      if(load.performanceMode!=='fixed_prefix'||item.dataset!=='fixed_prefix')return
      const {inputTokens,outputTokens,multiPrefixes}=load
      result={testType:'performance',performanceMode:'fixed_prefix',inputTokens,outputTokens,multiPrefixes,concurrency,numPrompts,...(load.ramp===true&&{ramp:true,slaTtftMs:load.slaTtftMs,slaTpotMs:load.slaTpotMs})}
    }else{
      if(typeof load.dataset!=='string'||item.dataset!==load.dataset)return
      result={testType:'performance',dataset:load.dataset,concurrency,numPrompts}
    }
    try{evaluationLoad(result)}catch{return}
  }else return
  if(Object.keys(load).some(k=>!Object.hasOwn(result,k)))return
  return result
}

export function reusableLoads(batch:BatchRecord,mode:ReuseMode):MixedLoad[]{
  if(batch.mode!=='mixed'||!['completed','failed','stopped','interrupted'].includes(batch.status))return []
  const result:MixedLoad[]=[]
  for(const item of reusableItems(batch,mode)){
    const load=checkedBatchLoad(item)
    if(!load)return [] // never silently omit an invalid step of a requested sequence
    result.push(load)
  }
  return result
}

export function batchDuration(batch:BatchRecord,now=Date.now()){
  if(batch.status==='interrupted')return '未知（跟踪中断）'
  const end=isBatchActive(batch)?now:Date.parse(batch.finishedAt??'')
  const seconds=Math.floor((end-Date.parse(batch.createdAt))/1000)
  if(!Number.isFinite(seconds)||seconds<0)return '—'
  return `${Math.floor(seconds/60)} 分 ${seconds%60} 秒`
}

async function post(request:BatchRequest,body:object,signal:AbortSignal) {
  signal.throwIfAborted()
  const result=await request('./evaluations',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),signal})
  signal.throwIfAborted()
  return result
}

export async function previewAccuracy(request:BatchRequest,scope:QueueScope,datasets:string[],signal:AbortSignal,previousPort?:number):Promise<QueuePlan> {
  if(!datasets.length||new Set(datasets).size!==datasets.length||datasets.some(d=>!d))throw Error('请选择不重复的数据集。')
  const {sessionId,modelConfig,location,target,catalogVersion}=scope
  if(!sessionId||!modelConfig||!catalogVersion||!(location==='local'||(location==='ssh'&&target)))throw Error('请先核对评测机、模型配置与用例清单。')
  // Do not forward IDs, grants, results, or unrelated properties from history.
  const snapshot:QueueScope={sessionId,modelConfig,location,...(location==='ssh'?{target}:{}),catalogVersion}
  const data=await post(request,{...snapshot,datasets,action:'batch_plan'},signal)
  if(data?.executes!==false||data.mode==='mixed'||typeof data.planId!=='string'||!data.planId.trim()||data.catalogVersion!==catalogVersion||!Array.isArray(data.items)||data.items.length!==datasets.length)
    throw Error('未收到完整的零流量计划，或清单版本已变更。')
  if(data.modelConfig!==modelConfig||data.location!==location||data.target!==snapshot.target)throw Error('预览中的评测机或模型配置与请求不符。')
  if(previousPort!=null&&previousPort!==data.port)throw Error('评测机端口已变更，请从精度测试重新选择评测机。')
  for(const [index,item] of data.items.entries()) {
    if(item?.dataset!==datasets[index]||!Array.isArray(item.cases)||item.cases.some((c:any)=>typeof c?.id!=='string'||!c.id.trim()||(c.threshold!=null&&(!Number.isFinite(c.threshold)||c.threshold<0||c.threshold>100))))
      throw Error('预览中的数据集、顺序或验收条件与请求不符。')
  }
  return {planId:data.planId,scope:snapshot,items:data.items,port:data.port}
}

// One confirmed POST for the whole batch. Lost responses never trigger retries.
export async function startAccuracy(request:BatchRequest,plan:QueuePlan,signal:AbortSignal):Promise<BatchRecord> {
  const {scope,planId,items}=plan,datasets=items.map(i=>i.dataset)
  const data=await post(request,{...scope,datasets,planId,action:'batch_start',confirmed:true},signal)
  const b:BatchRecord=data?.batch
  if(!b?.batchId||b.mode==='mixed'||(b.sessionId!=null&&b.sessionId!==scope.sessionId)||b.modelConfig!==scope.modelConfig||b.location!==scope.location||b.target!==scope.target||b.catalogVersion!==scope.catalogVersion||b.port!==plan.port||!Array.isArray(b.items)||b.items.length!==datasets.length||b.items.some((item,i)=>item?.dataset!==datasets[i]))
    throw Error('服务端批次与已核对的计划不一致。')
  return b
}

export async function stopAccuracy(request:BatchRequest,sessionId:string,batchId:string,signal:AbortSignal):Promise<BatchRecord> {
  const result=await post(request,{sessionId,batchId,action:'batch_stop',confirmed:true},signal)
  const b:BatchRecord=result?.batch
  if(!b||b.batchId!==batchId||(b.sessionId!=null&&b.sessionId!==sessionId)||!['stopping','stopped','completed','failed','interrupted'].includes(b.status))throw Error('未确认停止状态。')
  return b
}
