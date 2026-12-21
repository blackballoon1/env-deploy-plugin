import type {PerformanceRule} from './case-types'
export interface PrefixLoad { inputTokens:number; outputTokens:number; multiPrefixes:number; concurrency:number; numPrompts:number; ramp?:true; slaTtftMs?:number; slaTpotMs?:number }
export const defaultPrefixLoad:PrefixLoad={inputTokens:131072,outputTokens:1024,multiPrefixes:8,concurrency:8,numPrompts:16}
export interface PrefixDraft extends PrefixLoad { confirmedCards?:number }
export interface DraftContext {
  fixedPrefix?:PrefixDraft
  model?:string; machine?:string; accuracyDataset?:string; performanceDataset?:string; concurrency?:number; numPrompts?:number
}
export type DraftKind = 'deploy'|'accuracy'|'performance'|'fixedPrefix'|'image'|'cases'|'association'
export const draftTitles:Record<DraftKind,string>={deploy:'部署模型',accuracy:'测精度',performance:'真实数据集性能',fixedPrefix:'定长上下文与前缀缓存',image:'测图文性能',cases:'POC 用例进度',association:'用例能力关联'}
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
  if(kind==='association')return `请分析当前已启用 POC 基线中的所有用例，先核对原文并查询可用测试能力。按用例逐条给出已匹配、需确认、需补充参数、部分匹配或暂无能力的原因。AIME 2024/2026 必须按年份区分，疑似拼写错误要标为待确认；复合可靠性/长稳要求不可仅以精度测试代替。若需持久关联精度，请先提交 accuracy_rules_preview 待确认版本，展示完整差异，明确确认后再启用。只预览、不修改、不运行推理。`
  if(kind==='cases')return `请查询当前项目已启用的 POC 基线与 ${m} 的用例进度。按模块列出项目覆盖、自动化能力、自动化执行覆盖和通过率，区分人工与自动证据、阻塞和不适用。列出可执行、待关联与尚需人工验证的用例编号。只查询，不修改记录、不发起测试。`
  if(kind==='deploy')return `我现在需要部署 ${m} 1P1D 分离，版本采用 v0.30.0，模型权重下载在 /tmp/poc/model 下（如已下载请提供路径），脚本在 /tmp/poc/script（如已下载请提供路径），docker 容器挂载在 /tmp/poc 下。机器信息如下：${h}（先只预览方案，不要下载、部署或启动服务）`
  if(kind==='accuracy')return `我要在 ${h} 机器下，在 ${dataLabel(safeId(c.accuracyDataset)??'gsm8k')} 数据集上对 ${m} 做精度测试。先预览，等我确认再执行。提交后只回复一次任务编号和查看入口，不展开分析、不轮询、不重复提交。${credentials}`
  if(kind==='fixedPrefix') {
    const p=c.fixedPrefix??defaultPrefixLoad
    const integer=(n:number,min:number,max:number,label:string)=>Number.isSafeInteger(n) && n>=min && n<=max ? n : `〔${label}〕`
    const cards=c.fixedPrefix?.confirmedCards
    const cardNote=typeof cards==='number' && Number.isSafeInteger(cards) && cards>=1 && cards<=512 ? `已核实物理卡数 ${cards}，可折算单卡吞吐。` : '未核实物理卡数，不折算单卡吞吐。'
    const cap=integer(p.concurrency,1,32,'并发'), count=integer(p.numPrompts,Math.max(p.concurrency,2*p.multiPrefixes),256,'每组请求数')
    const threshold=(v:number|undefined)=>typeof v==='number' && Number.isFinite(v) && v>0?v:'〔阈值〕'
    const schedule=p.ramp ? `启用 SLA 并发爬升（ramp:true），并发上限 ${cap}，每档每组正式请求数 ${count}。每档同测三组，每组均须平均 TTFT ≤ ${threshold(p.slaTtftMs)} ms、平均 TPOT ≤ ${threshold(p.slaTpotMs)} ms/token 且零失败；首个违约档测完即停止。请求失败或证据不足时停止，不据此判定 SLA 边界。请列出计划档位及全程正式和预热请求数上限，报告最高已测档位和其中满足 SLA 的最高档位。` : `每组并发上限 ${cap}，每组正式请求数 ${count}。`
    return `请为 ${h} 上的 ${m} 预览定长上下文与前缀缓存对照（fixed_prefix），不使用真实数据集。每条输入 ${integer(p.inputTokens,16,262144,'输入长度')} token，目标输出 ${integer(p.outputTokens,p.ramp?2:1,4096,'输出长度')} token；无共享、单前缀、多前缀（${integer(p.multiPrefixes,2,32,'前缀数')} 个）三组，${schedule}单/多前缀组的配置共享比例均为 90%，请另报实测缓存命中率、TTFT、TPOT、输出吞吐、逻辑总吞吐和 QPS。${cardNote}先生成零流量计划，说明匹配的用例和未匹配原因，预览不计入用例覆盖，待我确认后再运行。`
  }
  const ds=kind==='image'?'textvqa':Object.hasOwn(limits,c.performanceDataset??'')?c.performanceDataset!:'gsm8k'
  return `我要在 ${h} 机器下，在 ${dataLabel(ds)} 真实数据集上对 ${m} 做${ds==='textvqa'?'性能图文测试':'性能文本测试'}，${loadPair(c,ds)}。请保留样本自然输入长度，先预览计划，说明拟验证的用例编号和未匹配原因，待我确认后再运行。`
}
interface AcceptanceRow {id:string;performanceRule?:PerformanceRule}
const units:Record<string,string>={ttft_p50:'ms',ttft_p95:'ms',e2e_p50:'ms',e2e_p95:'ms',output_throughput:'token/s',request_throughput:'req/s'}
export function acceptanceDraft(row:AcceptanceRow,c:DraftContext,ruleModel?:string) {
  const id=row.id.replace(/[\r\n\x00-\x1f]/g,' ').slice(0,96)
  const r=row.performanceRule
  if(r?.performanceMode==='fixed_prefix') {
    const {inputTokens,outputTokens,multiPrefixes,concurrency,numPrompts,ramp,slaTtftMs,slaTpotMs}=r
    const request=contextDraft('fixedPrefix',{...c,fixedPrefix:{inputTokens,outputTokens,multiPrefixes,concurrency,numPrompts,ramp,slaTtftMs,slaTpotMs}})
    const threshold=r.thresholds?.map(t=>`${t.metric} ${t.op} ${t.value}`).join('；')||'仅测量'
    return `核对用例「${id}」：验收场景为${({none:'无共享',single:'单前缀',multi:'多前缀'})[r.scenario]}，指标 ${r.metrics.join('、')}；门槛：${threshold}。${r.modelConfig?`原规则限定模型 ${model(ruleModel)}。`:''}${r.cardCount?`规则要求 ${r.cardCount} 张卡，先核实实际用卡。`:''}${request}`
  }
  const ds=safeId(r?.dataset??c.performanceDataset)??'〔数据集〕',fields=r?.metrics.filter(m=>Object.hasOwn(units,m))??[]
  const thresholds=r?.thresholds?.map(t=>Object.hasOwn(units,t.metric)&&['<=','>='].includes(t.op)&&Number.isFinite(t.value)?`${t.metric} ${t.op} ${t.value} ${units[t.metric]}`:'〔待核对〕').join('；') || '〔指标、比较符、数值和单位；或仅测量〕'
  return `请只预览当前项目性能用例「${id}」的验收规则。当前选择：模型 ${model(c.model)}，评测机 ${machine(c.machine)}。${r?.modelConfig?`原规则限定模型 ${model(ruleModel)}。`:''}负载：${dataLabel(ds)}，${load(r??c,ds)}，${r?.inputLength==='natural'?'自然输入长度':'输入长度策略〔待核对〕'}。指标：${fields.join('、')||'〔待填写〕'}；阈值：${thresholds}。请对照用例原文列出可验证条件和缺项；不要猜阈值、启用规则或启动评测。`
}
