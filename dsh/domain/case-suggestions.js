// Match the definition, never the Excel result, execution date or uploaded instructions.
// Recommendations are hints. Only explicitly activated mappings become executable bindings.
const definitions = [
  ['gsm8k','GSM8K',/\bgsm[\s_-]*8k\b/],
  ['aime2024','AIME 2024',/(?:\b(?:aime|aimi)[\s_-]*2024\b|\b2024[年\s_-]*(?:aime|aimi)\b|2024年?美国数学邀请赛|美国数学邀请赛[\s_-]*2024)/],
  ['aime2026','AIME 2026',/(?:\b(?:aime|aimi)[\s_-]*2026\b|\b2026[年\s_-]*(?:aime|aimi)\b|2026年?美国数学邀请赛|美国数学邀请赛[\s_-]*2026)/],
  ['ceval','C-Eval',/\bc[\s_-]*eval\b/], ['mmlu','MMLU',/\bmmlu\b/],
  ['gpqa','GPQA',/\bgpqa\b/], ['math500','MATH-500',/\bmath[\s_-]*500\b/],
  ['livecodebench','LiveCodeBench',/\blive[\s_-]*code[\s_-]*bench\b/],
]
export const accuracyIds=definitions.map(([id])=>id)
export const accuracyRulesSchema={type:'array',minItems:1,maxItems:50,items:{type:'object',additionalProperties:false,required:['caseId','dataset','scope','threshold'],properties:{caseId:{type:'string',minLength:1,maxLength:96},dataset:{type:'string',enum:accuracyIds},scope:{type:'string',enum:['full']},threshold:{oneOf:[{type:'number',minimum:0,maximum:100},{type:'null'}]}}}}
const performanceNames={gsm8k:'GSM8K',aime2024:'AIME 2024',textvqa:'TextVQA 图文'}
const compound=/重启|恢复|故障|断网|长稳|可靠性|容灾|注入|切换节点|连续运行|压力下|部署耗时|宕机|回退|前后对比|restart|failover|recovery|stability|reliability|\d+\s*(小时|分钟|hours?\b)|pass\s*@|抽样|子集|随机抽|部分题目|多轮|多次采样|重复运行|取平均|并发下/
const perf=/性能|吞吐|并发|延迟|时延|首字|压测|摸高|前缀|缓存|ttft|tpot|qps|throughput|latency|benchmark perf|performance/
const fixed=/前缀|缓存|定长|固定输入|固定长度|长上下文|\d+\s*k\s*(输入|[-–/]|上下文)|random|prefix|cache/
const ramp=/摸高|升压|爬升|最大达标并发|ramp|sla[-_ ]?auto/
export function analyzeDefinition(c) {
  const text=[c.module,c.title,c.preconditions,c.steps,c.expectedResult].filter(Boolean).join(' ').normalize('NFKC').toLowerCase()
  const ids=definitions.filter(([, ,pattern])=>pattern.test(text)).map(([id])=>id)
  const isAime=/\baim[ei](?:\b|\d)|美国数学邀请赛/.test(text)
  const unsupportedYear=isAime && [...text.matchAll(/(?:aim[ei]|美国数学邀请赛)[\s_-]*(20\d\d)|(20\d\d)[年\s_-]*(?:aim[ei]|美国数学邀请赛)/g)].some(m=>!['2024','2026'].includes(m[1]||m[2]))
  const ambiguous=ids.length>1 || unsupportedYear || (isAime && !ids.some(id=>id.startsWith('aime'))) || /mmlu[-_ ]?pro|gpqa[-_ ]?diamond/.test(text)
  const complex=['stability','reliability'].includes(c.kind)||compound.test(text)
  const performance=c.kind==='performance'||perf.test(text)||fixed.test(text)||ramp.test(text)||/text[\s_-]*vqa/.test(text)
  return {ids,ambiguous,complex,performance,text,typo:/\baimi(?:\b|\d)/.test(text)}
}
export function accuracyEligibility(c,source) {
  const info=analyzeDefinition(c)
  const canBindAccuracy=source==='uploaded'&&['poc-v1','poc-v2'].includes(c.schema)&&['accuracy','other'].includes(c.kind)&&!c.performanceRule&&!info.ambiguous&&!info.complex&&!info.performance
  return {...info,canBindAccuracy}
}
export function deriveAccuracyCases(base,rules) {
  if(!Array.isArray(rules)||rules.length<1||rules.length>50)throw Error('一次请预览 1–50 条精度关联。')
  const edits=new Map(),rows=new Map(base.cases.map(c=>[c.id,c]))
  for(const rule of rules) {
    if(!rule||typeof rule!=='object'||Object.keys(rule).some(k=>!Object.hasOwn(accuracyRulesSchema.items.properties,k))||!accuracyIds.includes(rule.dataset)||rule.scope!=='full'||!(rule.threshold===null||Number.isFinite(rule.threshold)&&rule.threshold>=0&&rule.threshold<=100))throw Error('精度关联需指定数据集、全量范围和 0–100 的准确率阈值（仅测量用 null）。')
    const row=rows.get(rule.caseId)
    if(!row||edits.has(row.id))throw Error('精度关联的编号不存在或重复。')
    const {canBindAccuracy,ids}=accuracyEligibility(row,base.source)
    if(!canBindAccuracy)throw Error(`${row.id} 不可仅凭全量精度验收，请检查模块、年份、范围及附加要求。`)
    if(ids.length && ids[0]!==rule.dataset)throw Error(`${row.id} 与原文数据集或年份不符，请核对。`)
    edits.set(row.id,{...row,kind:'accuracy',dataset:rule.dataset,scope:'full',threshold:rule.threshold})
  }
  return base.cases.map(row=>edits.get(row.id)??row)
}

function suggest(c,source,verifiable) {
  const {ids,ambiguous,complex,performance,text,typo,canBindAccuracy}=accuracyEligibility(c,source)
  const make=(status,reason,capabilityId)=>({caseId:c.id,status,reason,canBindAccuracy,...(canBindAccuracy&&ids.length===1&&{lockedDataset:ids[0]}),...(capabilityId&&{capabilityId})})
  const r=c.performanceRule
  if(r)return make('linked','已配置性能规则，运行前仍需核对负载。','performance.'+(r.ramp?'sla_ramp':r.performanceMode==='fixed_prefix'?'fixed_prefix':r.dataset))
  if(c.kind==='accuracy'&&c.dataset&&c.scope==='full'&&accuracyIds.includes(c.dataset))return make('linked','已关联全量精度，按实际核验能力计入覆盖。','accuracy.'+c.dataset)
  const candidate=ids.length===1?'accuracy.'+ids[0]:undefined
  if(complex)return make(['reliability','stability'].includes(c.kind)?'manual':candidate?'partial':'manual','含可靠性、长稳或其他附加步骤，不能只测数据集就认定整条完成。',['reliability','stability'].includes(c.kind)?undefined:candidate)
  if(ambiguous)return make('review','包含多个数据集、未支持的变体或年份不明确，请先澄清或拆分用例。')
  if(performance) {
    const dataset=/text[\s_-]*vqa/.test(text)?'textvqa':ids[0]
    const id=ramp.test(text)?'sla_ramp':fixed.test(text)||source==='builtin'&&c.id==='PERF-001'?'fixed_prefix':Object.hasOwn(performanceNames,dataset)?dataset:null
    return make(id?'review':'manual',id?'按性能需求推荐，请核对并发、长度、请求数及验收门槛。':'没有足够信息确定性能负载，请补充参数或人工验收。',id?'performance.'+id:undefined)
  }
  if(candidate&&canBindAccuracy)return make(typo||c.kind==='other'||!verifiable(candidate.slice('accuracy.'.length))?'review':'suggested',typo?'aimi 疑似 AIME 拼写错误，请确认年份及全量范围。':c.kind==='other'?'自定义模块出现数据集名，请确认只需测全量精度。':'识别到数据集名称，请确认全量范围与验收要求。',candidate)
  if(canBindAccuracy&&c.kind==='accuracy')return make('review','未识别到唯一数据集，请手动选择并核对全量范围。')
  return make('manual','未找到完整的自动验收能力，可记录人工结果或关联证据。')
}
export function describeCatalog(catalog,datasets,verified) {
  if(!catalog)return catalog
  const recommendations=catalog.cases.map(c=>suggest(c,catalog.source,verified))
  const capabilities=[]
  const add=(kind,key,name,executable,verifiable,dataset)=>{
    const id=kind+'.'+key
    capabilities.push({id,kind,name,executable,verifiable,...(dataset&&{dataset}),linkedIds:recommendations.filter(x=>x.status==='linked'&&x.capabilityId===id).map(x=>x.caseId)})
  }
  for(const [id,name] of definitions){const executable=datasets.includes(id),verifiable=!!verified(id);add('accuracy',id,name+' 全量精度',executable,verifiable,id);if(!executable)recommendations.filter(r=>r.capabilityId==='accuracy.'+id).forEach(r=>{r.status='manual';r.reason='当前评测端没有该数据集配置，仅可人工或外部证据登记。'});else if(!verifiable)recommendations.filter(r=>r.capabilityId==='accuracy.'+id&&r.status==='suggested').forEach(r=>{r.status='review';r.reason='评测执行能力已接入，但自动核验证据尚未完整关联；确认后可执行，结果待核验。'})}
  for(const [id,name] of Object.entries(performanceNames))add('performance',id,name+' 自然长度性能',true,true,id)
  add('performance','fixed_prefix','定长与前缀缓存对照',true,true)
  add('performance','sla_ramp','SLA 并发摸高',true,true)
  return {...catalog,capabilities,recommendations}
}
