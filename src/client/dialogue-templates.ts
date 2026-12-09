export interface DraftContext {
  model?:string; machine?:string; accuracyDataset?:string; performanceDataset?:string; concurrency?:number; numPrompts?:number
}
export type DraftKind = 'deploy'|'accuracy'|'performance'|'image'
export const draftTitles:Record<DraftKind,string>={deploy:'部署模型',accuracy:'测精度',performance:'测性能',image:'测图文性能'}
const safeId=(v?:string)=>v && /^[\w./+-]{1,128}$/.test(v) ? v : undefined
const machine=(v?:string)=>v==='DSH Host 本地'||v && /^(?:\d{1,3}(?:\.\d{1,3}){3}|\[[\da-f:]+\]):\d{1,5}$/i.test(v) ? v : '〔IP:端口〕'
const model=(v?:string)=>safeId(v) || '〔模型 ID〕'
const limits:Record<string,number>={gsm8k:1319,aime2024:30,textvqa:32}
const dataLabel=(v:string)=>({gsm8k:'GSM8K',textvqa:'TextVQA',aime2024:'AIME 2024',aime2026:'AIME 2026',ceval:'C-Eval',mmlu:'MMLU',gpqa:'GPQA',math500:'MATH-500',livecodebench:'LiveCodeBench'}[v]??v)
const load=(c:DraftContext,dataset:string)=>{
  const cap=limits[dataset]??1319, pv=c.concurrency??NaN, nv=c.numPrompts??NaN
  const floor=Number.isInteger(pv)&&pv>=1?pv:1
  const p=Number.isInteger(pv)&&pv>=1&&pv<=Math.min(64,cap)?pv:'〔并发〕'
  const n=Number.isInteger(nv)&&nv>=1&&nv<=cap&&nv>=floor?nv:'〔请求数〕'
  return `并发上限 ${p}，正式请求数 ${n}`
}
// 对话模板用用户自己的说法“我要在…机器下，在…数据集上做…”，账密只留占位符，
// 不把会话里拿到过的任何凭据写进草稿。
const credentials='机器信息账密如下：〔主机、账号、密码〕'
const loadPair=(c:DraftContext,dataset:string)=>{
  const cap=limits[dataset]??1319, pv=c.concurrency??NaN, nv=c.numPrompts??NaN
  const floor=Number.isInteger(pv)&&pv>=1?pv:1
  const p=Number.isInteger(pv)&&pv>=1&&pv<=Math.min(64,cap)?pv:'〔并发〕'
  const n=Number.isInteger(nv)&&nv>=1&&nv<=cap&&nv>=floor?nv:'〔请求数〕'
  return `并发数：${p}，请求数：${n}`
}
export function contextDraft(kind:DraftKind,c:DraftContext) {
  const m=model(c.model), h=machine(c.machine)
  // 部署模板写死本项目的路径与版本约定；模型和机器仍取当前选择，账密由用户补。
  if(kind==='deploy')return `我现在需要部署 ${m} 1P1D 分离，版本采用 v0.30.0，模型权重下载在 /tmp/poc/model 下（如已下载请提供路径），脚本在 /tmp/poc/script（如已下载请提供路径），docker 容器挂载在 /tmp/poc 下。机器信息如下：${h}（先只预览方案，不要下载、部署或启动服务）`
  if(kind==='accuracy')return `我要在 ${h} 机器下，在 ${dataLabel(safeId(c.accuracyDataset)??'gsm8k')} 数据集上对 ${m} 做精度测试，${credentials}`
  // 图文只有 TextVQA 一个图文数据集；文本性能沿用表单里选的 GSM8K / AIME 2024。
  const ds=kind==='image'?'textvqa':c.performanceDataset==='aime2024'?'aime2024':'gsm8k'
  return `我要在 ${h} 机器下，在 ${dataLabel(ds)} 数据集上对 ${m} 做${ds==='textvqa'?'性能图文测试':'性能文本测试'}，${loadPair(c,ds)}，${credentials}`
}
interface AcceptanceRow {id:string;performanceRule?:{dataset:string;inputLength:string;metrics:string[];concurrency:number;numPrompts:number;thresholds?:{metric:string;op:string;value:number}[];modelConfig?:string}}
const units:Record<string,string>={ttft_p50:'ms',ttft_p95:'ms',e2e_p50:'ms',e2e_p95:'ms',output_throughput:'token/s',request_throughput:'req/s'}
export function acceptanceDraft(row:AcceptanceRow,c:DraftContext,ruleModel?:string) {
  const r=row.performanceRule,ds=safeId(r?.dataset??c.performanceDataset)??'〔数据集〕',fields=r?.metrics.filter(m=>Object.hasOwn(units,m))??[]
  const thresholds=r?.thresholds?.map(t=>Object.hasOwn(units,t.metric)&&['<=','>='].includes(t.op)&&Number.isFinite(t.value)?`${t.metric} ${t.op} ${t.value} ${units[t.metric]}`:'〔待核对〕').join('；') || '〔指标、比较符、数值和单位；或仅测量〕'
  const id=row.id.replace(/[\r\n\x00-\x1f]/g,' ').slice(0,96)
  return `请只预览当前项目性能用例「${id}」的验收规则。当前选择：模型 ${model(c.model)}，评测机 ${machine(c.machine)}。${r?.modelConfig?`原规则限定模型 ${model(ruleModel)}。`:''}负载：${dataLabel(ds)}，${load(r??c,ds)}，${r?.inputLength==='natural'?'自然输入长度':'输入长度策略〔待核对〕'}。指标：${fields.join('、')||'〔待填写〕'}；阈值：${thresholds}。请对照用例原文列出可验证条件和缺项；不要猜阈值、启用规则或启动评测。`
}
