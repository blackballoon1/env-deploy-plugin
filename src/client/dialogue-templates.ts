export interface DraftContext {
  model?:string; machine?:string; accuracyDataset?:string; performanceDataset?:string; concurrency?:number; numPrompts?:number
}
export type DraftKind = 'deploy'|'accuracy'|'performance'|'image'
export const draftTitles:Record<DraftKind,string>={deploy:'部署模型',accuracy:'测精度',performance:'测性能',image:'测图文性能'}
const safeId=(v?:string)=>v && /^[\w./+-]{1,128}$/.test(v) ? v : undefined
const machine=(v?:string)=>v==='DSH Host 本地'||v && /^(?:\d{1,3}(?:\.\d{1,3}){3}|\[[\da-f:]+\]):\d{1,5}$/i.test(v) ? v : '〔IP:端口〕'
const model=(v?:string)=>safeId(v) || '〔模型 ID〕'
const limits:Record<string,number>={gsm8k:1319,aime2024:30,textvqa:32}
const dataLabel=(v:string)=>({gsm8k:'GSM8K',textvqa:'TextVQA',aime2024:'AIME 2024'}[v]??v)
const load=(c:DraftContext,dataset:string)=>{
  const cap=limits[dataset]??1319, n=c.numPrompts, p=c.concurrency
  return `并发上限 ${Number.isInteger(p)&&p!>=1&&p!<=Math.min(64,cap)?p:'〔并发〕'}，正式请求数 ${Number.isInteger(n)&&n!>=1&&n!<=cap&&n!>=(p??1)?n:'〔请求数〕'}`
}
export function contextDraft(kind:DraftKind,c:DraftContext) {
  const m=model(c.model), h=machine(c.machine)
  if(kind==='deploy')return `请为 ${h} 上部署 ${m} 拟定方案。先列出所需信息和检查项，只预览，不下载、不部署、不启动服务。`
  if(kind==='accuracy')return `请预览在 ${h} 用 ${dataLabel(safeId(c.accuracyDataset)??'gsm8k')} 评测 ${m} 精度的计划，列出样本范围、关联用例和已确认的阈值；未设阈值只记录成绩。不要启动评测。`
  const ds=kind==='image'?'textvqa':c.performanceDataset==='aime2024'?'aime2024':'gsm8k'
  return `请预览在 ${h} 对 ${m} 做 ${dataLabel(ds)} ${ds==='textvqa'?'图文性能测试（每题一张图片）':'纯文本性能测试'}的计划，${load(c,ds)}。列出拟验证的用例和不匹配原因，不启动评测。`
}
interface AcceptanceRow {id:string;performanceRule?:{dataset:string;inputLength:string;metrics:string[];concurrency:number;numPrompts:number;thresholds?:{metric:string;op:string;value:number}[];modelConfig?:string}}
const units:Record<string,string>={ttft_p50:'ms',ttft_p95:'ms',e2e_p50:'ms',e2e_p95:'ms',output_throughput:'token/s',request_throughput:'req/s'}
export function acceptanceDraft(row:AcceptanceRow,c:DraftContext,ruleModel?:string) {
  const r=row.performanceRule,ds=safeId(r?.dataset??c.performanceDataset)??'〔数据集〕',fields=r?.metrics.filter(m=>Object.hasOwn(units,m))??[]
  const thresholds=r?.thresholds?.map(t=>Object.hasOwn(units,t.metric)&&['<=','>='].includes(t.op)&&Number.isFinite(t.value)?`${t.metric} ${t.op} ${t.value} ${units[t.metric]}`:'〔待核对〕').join('；') || '〔指标、比较符、数值和单位；或仅测量〕'
  const id=row.id.replace(/[\r\n\x00-\x1f]/g,' ').slice(0,96)
  return `请只预览当前项目性能用例「${id}」的验收规则。当前选择：模型 ${model(c.model)}，评测机 ${machine(c.machine)}。${r?.modelConfig?`原规则限定模型 ${model(ruleModel)}。`:''}负载：${dataLabel(ds)}，${load(r??c,ds)}，${r?.inputLength==='natural'?'自然输入长度':'输入长度策略〔待核对〕'}。指标：${fields.join('、')||'〔待填写〕'}；阈值：${thresholds}。请对照用例原文列出可验证条件和缺项；不要猜阈值、启用规则或启动评测。`
}
