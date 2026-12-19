import {verifiedScore,verifiedSplitCount} from '../../dsh/domain/verified-score.js'
import type {Catalog,Coverage} from './CaseCatalogPanel'
import type {QueueScope} from './accuracy-queue'

export const categories:Record<string,string>={gsm8k:'数学推理',aime2024:'数学推理',aime2026:'数学推理',math500:'数学推理',ceval:'综合知识',mmlu:'综合知识',gpqa:'科学推理',livecodebench:'代码生成'}
type Attempt={id:string;at:number;score:number|null;status:string}
function attempts(runs:readonly unknown[],scope:QueueScope,dataset:string,port?:number){
  const matches:Attempt[]=[]
  const seen=new Set<string>()
  for(const entry of runs){
    const r=entry as Record<string,any>
    if(!r||r.sessionId!==scope.sessionId||r.modelConfig!==scope.modelConfig||r.location!==scope.location||r.dataset!==dataset||r.testType!=='accuracy'||(r.engine??'aisbench')!=='aisbench')continue
    if(scope.location==='ssh'&&(r.target!==scope.target||r.port!==port))continue
    if(r.caseCoverage?.catalogVersion!==scope.catalogVersion||r.caseCoverage?.modelConfig!==scope.modelConfig||(r.catalogVersion!=null&&r.catalogVersion!==scope.catalogVersion))continue
    const at=Date.parse(r.createdAt)
    if(!Number.isFinite(at)||typeof r.runId!=='string'||!r.runId||seen.has(r.runId))continue
    seen.add(r.runId)
    let score=null
    if(r.status==='completed'&&Array.isArray(r.metrics)){
      try{score=verifiedScore(dataset,r.metrics,r.evidence)}catch{/* Malformed records are never scores. */}
    }
    matches.push({id:r.runId,at,score,status:r.status})
  }
  return matches.sort((a,b)=>b.at-a.at)
}

// Selection uses project-level adjudication. Scores use only same-session, same-worker evidence.
export function accuracyBoard(ids:string[],scope:QueueScope,catalog:Catalog,coverage:Coverage|undefined,runs:readonly unknown[],port?:number){
  const rows=coverage?.catalogVersion===scope.catalogVersion&&coverage.modelConfig===scope.modelConfig?coverage.rows:undefined
  const states=new Map(rows?.map(row=>[row.id,row]))
  return ids.map(dataset=>{
    const count=verifiedSplitCount(dataset)
    const rules=catalog.version===scope.catalogVersion?catalog.cases.filter(c=>c.kind==='accuracy'&&c.scope==='full'&&c.dataset===dataset):[]
    const evidence=attempts(runs,scope,dataset,port)
    const [latest,previous]=evidence
    const thresholds=[...new Set(rules.flatMap(c=>typeof c.threshold==='number'&&Number.isFinite(c.threshold)&&c.threshold>=0&&c.threshold<=100?[c.threshold]:[]))].sort((a,b)=>a-b)
    const linked=rules.map(c=>states.get(c.id))
    const eligible=!!count&&linked.length>0&&linked.every(row=>row?.capability==='supported'&&['pending','completed'].includes(row.state))
    const pending=eligible&&!evidence.length&&linked.every(row=>row?.state==='pending'&&row.verdict===null)
    const failed=eligible&&linked.some(row=>row?.state==='completed'&&row.verdict==='failed')
    return {dataset,category:categories[dataset]??'其他',count,latest,previous,pending,failed,thresholds:thresholds.map(value=>({value,gap:latest?.score==null?null:latest.score-value}))}
  })
}
