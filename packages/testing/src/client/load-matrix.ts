import {evaluationLoad} from '../../dsh/domain/performance-evaluation.js'
import {fixedBudget} from '../../dsh/domain/fixed-prefix.js'
import {verifiedSplitCount} from '../../dsh/domain/verified-score.js'
import type {BatchRequest,QueueScope} from './accuracy-queue'

export type Load =
  | {testType:'accuracy';dataset:'gsm8k'|'aime2024'|'aime2026'}
  | {testType:'performance';dataset:string;concurrency:number;numPrompts:number}
  | {testType:'performance';performanceMode:'fixed_prefix';ramp?:true;slaTtftMs?:number;slaTpotMs?:number;inputTokens:number;outputTokens:number;multiPrefixes:number;concurrency:number;numPrompts:number}
export type MatrixFields={mode:string;levels:string;requests:string;lengths:string;output:string;prefixes:string;accuracy:string;ttft?:string;tpot?:string}
export const preset:MatrixFields={mode:'gsm8k',levels:'1, 4',requests:'8',lengths:'2048, 4096',output:'128',prefixes:'2',accuracy:''}
export const presets=[
  {label:'真实题集 · 轻量',fields:preset},
  {label:'短长文对照',fields:{...preset,mode:'fixed_prefix',lengths:'2K, 8K',levels:'1, 4'}},
  {label:'长文并发阶梯',fields:{...preset,mode:'fixed_prefix',lengths:'32K',levels:'1, 2, 4, 8',requests:'16'}},
]
export function describeLoad(load:Load){
  if(load.testType==='accuracy')return `精度 · ${load.dataset} 全量 ${verifiedSplitCount(load.dataset)} 题`
  if('performanceMode' in load)return `${load.ramp?'内置摸高 · 平均 TTFT ≤ '+load.slaTtftMs+' ms · 平均 TPOT ≤ '+load.slaTpotMs+' ms/token':'定长'} ${load.inputTokens} → ${load.outputTokens} token · ${load.ramp?'最高':''}并发 ${load.concurrency} · ${load.ramp?'每档':''}${load.numPrompts} 请求 × 3 组 · 多前缀 ${load.multiPrefixes}`
  return `真实性能 · ${load.dataset} · 并发 ${load.concurrency} · ${load.numPrompts} 请求`
}
function integer(value:string,tokens=false){
  const text=value.trim()
  if(!(tokens?/^[1-9]\d*[kK]?$/:/^[1-9]\d*$/).test(text))throw Error('请输入正整数；仅长度允许 K 后缀（1K = 1024）。')
  return /k$/i.test(text)?Number(text.slice(0,-1))*1024:Number(text)
}
function list(value:string,tokens=false){
  const items=value.split(/[,，]/)
  if(items.length>16)throw Error('单次最多 16 项负载。')
  return items.map(text=>integer(text,tokens))
}
function normalize(row:Load):Load{
  if(!row||typeof row!=='object')throw Error('负载格式不正确。')
  let clean:Load
  if(row.testType==='accuracy'&&typeof row.dataset==='string'&&verifiedSplitCount(row.dataset)){
    clean={testType:'accuracy',dataset:row.dataset}
  }else if(row.testType==='performance'){
    const {concurrency,numPrompts}=row
    if('performanceMode' in row&&row.performanceMode==='fixed_prefix'){
      clean={testType:'performance',performanceMode:'fixed_prefix',inputTokens:row.inputTokens,outputTokens:row.outputTokens,multiPrefixes:row.multiPrefixes,concurrency,numPrompts,...(row.ramp===true&&{ramp:true,slaTtftMs:row.slaTtftMs,slaTpotMs:row.slaTpotMs})}
    }else if('dataset' in row&&typeof row.dataset==='string')clean={testType:'performance',dataset:row.dataset,concurrency,numPrompts}
    else throw Error('不支持此性能模式。')
  }else throw Error('请选择可核验的精度数据集或受支持的性能模式。')
  if(Object.keys(row).some(key=>!Object.hasOwn(clean,key)))throw Error('负载含未知参数，不允许降级或沿用旧授权。')
  evaluationLoad(clean)
  return clean
}
export function validateLoads(rows:Load[]){
  if(!Array.isArray(rows)||rows.length<1||rows.length>16)throw Error('每批需包含 1–16 项负载。')
  const loads=Array.from(rows,normalize)
  if(new Set(loads.map(l=>JSON.stringify(l))).size!==loads.length)throw Error('有重复负载，请去除重复的长度、并发或数据集。')
  return loads
}
export function expandMatrix(fields:MatrixFields){
  const loads:Load[]=[]
  if(fields.accuracy)loads.push({testType:'accuracy',dataset:fields.accuracy as Extract<Load,{testType:'accuracy'}>['dataset']})
  const levels=list(fields.levels),numPrompts=integer(fields.requests)
  if(fields.mode==='fixed_prefix'||fields.mode==='ramp'){
    for(const inputTokens of list(fields.lengths,true))for(const concurrency of levels){
      loads.push({testType:'performance',performanceMode:'fixed_prefix',inputTokens,outputTokens:integer(fields.output,true),multiPrefixes:integer(fields.prefixes),concurrency,numPrompts,...(fields.mode==='ramp'&&{ramp:true,slaTtftMs:Number(fields.ttft),slaTpotMs:Number(fields.tpot)})})
    }
  }else for(const concurrency of levels)loads.push({testType:'performance',dataset:fields.mode,concurrency,numPrompts})
  return validateLoads(loads)
}
export function budgetFor(loads:Load[]){
  const budget={accuracySamples:0,formalRequests:0,warmupRequests:0,targetTokens:0}
  for(const load of validateLoads(loads)){
    if(load.testType==='accuracy')budget.accuracySamples+=verifiedSplitCount(load.dataset)!
    else if('performanceMode' in load){
      const p=fixedBudget(load)
      budget.formalRequests+=p.formalRequests;budget.warmupRequests+=p.warmupRequests
      budget.targetTokens+=p.formalTargetTokens+p.warmupTargetTokens
    }else budget.formalRequests+=load.numPrompts
  }
  if(budget.targetTokens>32_000_000||budget.formalRequests+budget.warmupRequests>4096)throw Error('批次含预热最多 4096 个性能请求、32,000,000 个定长目标 token，请拆批。')
  return budget
}
type Rule={id:string;threshold?:number|null}
export type Review={scope:QueueScope;loads:Load[];planId:string;port?:number;cases:Rule[][];budget:ReturnType<typeof budgetFor>}
function matches(row:any,scope:QueueScope){
  return (row?.sessionId===undefined||row.sessionId===scope.sessionId)&&row?.modelConfig===scope.modelConfig&&row?.catalogVersion===scope.catalogVersion&&row?.target===scope.target&&row?.location===scope.location
}
function sameItems(items:any,loads:Load[]){
  return Array.isArray(items)&&items.length===loads.length&&loads.every((load,i)=>{
    const row=items[i]
    return row?.dataset===('dataset' in load?load.dataset:'fixed_prefix')&&JSON.stringify(normalize(row.load))===JSON.stringify(load)
  })
}
async function post(request:BatchRequest,body:object,signal:AbortSignal){
  signal.throwIfAborted()
  const data=await request('./evaluations',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),signal})
  signal.throwIfAborted()
  return data
}
export async function previewMatrix(request:BatchRequest,source:QueueScope,rows:Load[],signal:AbortSignal):Promise<Review>{
  const {sessionId,modelConfig,location,target,catalogVersion}=source
  if(!sessionId||!modelConfig||!catalogVersion||!(location==='local'||(location==='ssh'&&target)))throw Error('请先选择评测机、受信模型和清单。')
  const scope={sessionId,modelConfig,location,...(location==='ssh'?{target}:{}),catalogVersion}
  const loads=validateLoads(rows),budget=budgetFor(loads)
  const data=await post(request,{...scope,action:'batch_plan',loads},signal)
  if(data?.executes!==false||typeof data.planId!=='string'||!data.planId.trim()||!matches(data,scope)||!sameItems(data.items,loads))throw Error('预览的目标、清单或执行顺序已变化，请重新核对。')
  if(data.port!==undefined&&(location!=='ssh'||!Number.isInteger(data.port)||data.port<1||data.port>65535))throw Error('评测机端口异常。')
  if(Object.entries(budget).some(([key,value])=>data.budget?.[key]!==value))throw Error('服务端预算与本地复算不一致，请勿运行。')
  const cases=data.items.map((item:{cases:Rule[]})=>{
    if(!Array.isArray(item.cases)||item.cases.some(c=>typeof c?.id!=='string'||!c.id.trim()||(c.threshold!=null&&(!Number.isFinite(c.threshold)||c.threshold<0||c.threshold>100))))throw Error('未收到可核对的用例编号或验收条件。')
    return item.cases.map(({id,threshold})=>({id,threshold}))
  })
  return {scope,loads,planId:data.planId,port:data.port,cases,budget}
}
// Consume the preview before dispatch: a disconnected POST cannot be replayed by a second click.
export function singleSubmission(plan:Review){
  const frozen=structuredClone(plan)
  let consumed=false
  return async(request:BatchRequest,signal:AbortSignal):Promise<string>=>{
    if(consumed)throw Error('请重新预览。')
    consumed=true
    const {scope,loads,planId,port}=frozen
    const result=await post(request,{...scope,action:'batch_start',loads,planId,confirmed:true},signal)
    const batch=result?.batch
    if(typeof batch?.batchId!=='string'||!batch.batchId.trim()||!matches(batch,scope)||batch.port!==port||!sameItems(batch.items,loads))throw Error('返回的批次与所确认的计划不符。')
    return batch.batchId
  }
}
