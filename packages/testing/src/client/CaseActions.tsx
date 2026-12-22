import {useState, type FormEvent} from 'react'
import {workbenchFetch} from './workbench-fetch'
import {methods, states, verdicts, fixedUnits, naturalUnits, rampUnits, scenarios, type HistoryItem, type PerformanceRule, type Threshold} from './case-types'
import type {CaseRow,Catalog} from './CaseCatalogPanel'

type Identity={sessionId:string;catalogVersion:string;modelConfig:string;caseId:string}
async function post(payload:unknown) {
  const response=await workbenchFetch('./evaluations',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)})
  const data=await response.json()
  if(!response.ok)throw Error(data?.error||'请求失败，请刷新查看记录。')
  return data
}
const describe=(error:unknown)=>error instanceof Error?error.message:'请求结果未知，请刷新后核对。'
export function ManualRecord({identity,onSaved}:{identity:Identity;onSaved:()=>void}) {
  const [method,setMethod]=useState('manual'),[state,setState]=useState('completed'),[busy,setBusy]=useState(false),[error,setError]=useState('')
  const complete=state==='completed'
  async function save(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(busy)return
    const fields=new FormData(e.currentTarget), value=(k:string)=>String(fields.get(k)??'').trim()
    setBusy(true);setError('')
    try {
      const record={method,state,note:value('note'),operator:value('operator'),...(complete?{verdict:value('verdict'),executedAt:new Date(value('executedAt')).toISOString()}:{}),...(value('evidence')?{evidence:value('evidence')}:{})}
      if(!record.note||!record.operator||complete&&method!=='manual'&&!record.evidence)throw Error('请填写经办人、结果或原因，以及所需证据。')
      await post({...identity,action:'record_case',record,confirmed:true});onSaved()
    }catch(e){setError(describe(e))}finally{setBusy(false)}
  }
  return <form className="case-editor" onSubmit={save}><fieldset disabled={busy}><legend>记录测试结果 · {identity.caseId}</legend>
    <p>{identity.modelConfig==='__project__'?'项目级 · 未指定模型':`模型配置：${identity.modelConfig}`}。记录保留历史，不冒充自动化证据。</p>
    <div className="case-fields"><label>记录来源<select value={method} onChange={e=>setMethod(e.target.value)}>{['manual','assisted','external'].map(k=><option value={k} key={k}>{methods[k as keyof typeof methods]}</option>)}</select></label>
    <label>本次状态<select value={state} onChange={e=>setState(e.target.value)}>{['completed','unverified','blocked','excluded','pending'].map(k=><option value={k} key={k}>{k==='pending'?'恢复为待执行':states[k as keyof typeof states]}</option>)}</select></label>
    {complete&&<><label>验收结论<select name="verdict" required defaultValue=""><option value="">请选择</option>{Object.entries(verdicts).map(([k,v])=><option value={k} key={k}>{v}</option>)}</select></label><label>执行时间（本地）<input name="executedAt" type="datetime-local" required/></label></>}
    <label>经办人<input name="operator" maxLength={100} required/></label></div>
    <label>{state==='excluded'?'不适用原因（将排除出分母）':complete?'实际测试结果':'说明 / 原因'}<textarea name="note" required rows={3} maxLength={2000}/></label>
    <label>证据引用{complete&&method!=='manual'?'（必填）':'（选填）'}<input name="evidence" maxLength={1024} required={complete&&method!=='manual'} placeholder="报告编号、证据路径或日志定位；勿填凭据"/></label>
    <button className="primary-button" type="submit">{busy?'保存中…':'确认保存记录'}</button>{error&&<p role="alert" className="eval-error">{error}</p>}
  </fieldset></form>
}
export function CaseHistory({identity,onOpenRun}:{identity:Identity;onOpenRun?:(id:string)=>boolean}){
  const [history,setHistory]=useState<HistoryItem[]>(),[busy,setBusy]=useState(false),[message,setMessage]=useState('')
  async function load(){setBusy(true);setMessage('');try{const d=await post({...identity,action:'case_history'});if(!Array.isArray(d.history))throw Error('未能读取历史记录。');setHistory(d.history)}catch(e){setMessage(describe(e))}finally{setBusy(false)}}
  return <div><button className="secondary-button" type="button" onClick={load} disabled={busy}>{busy?'查询中…':history?'刷新历史':'历史与证据'}</button>{history&&<button className="text-button" onClick={()=>setHistory(undefined)}>收起历史</button>}
    {history?.length===0&&<p>当前基线、模型下暂无记录。</p>}{history?.map((r,i)=><div key={i} className="case-entry"><strong>{r.method?methods[r.method]:'—'} · {states[r.state]??r.state} · {r.verdict?verdicts[r.verdict]:'待判定'}</strong><p>{r.at&&new Date(r.at).toLocaleString()} {r.operator&&`· ${r.operator}`}</p>
      {r.executedAt&&<p>执行：{new Date(r.executedAt).toLocaleString()}</p>}{r.reason&&<p>{r.reason}</p>}{r.note&&<p>{r.note}</p>}{r.evidence&&<p>证据：{r.evidence}</p>}{typeof r.score==='number'&&<p>准确率：{r.score}%</p>}{r.metrics?.map(m=><p key={m.metric}>{m.metric}：{m.value} {m.unit}</p>)}{r.runId&&<button className="text-button" onClick={()=>{if(!onOpenRun?.(r.runId!))setMessage('该运行不在当前会话列表，请按运行 ID 查询。')}}>查看运行 · {r.runId}</button>}</div>)}{message&&<p role="status">{message}</p>}
  </div>
}
const names:Record<string,string>={ttftMeanMs:'首 token 均值',ttftP95Ms:'首 token P95',tpotMeanMs:'TPOT 均值',tpotP95Ms:'TPOT P95',outputTokensPerSecond:'输出吞吐',logicalTokensPerSecond:'逻辑总吞吐',requestsPerSecond:'QPS',outputTokensPerSecondPerCard:'单卡输出吞吐',cacheHitRate:'实测缓存命中率',highestPassingConcurrency:'最高已测达标档',request_throughput:'请求吞吐',output_throughput:'输出吞吐',ttft_p50:'首 token P50',ttft_p95:'首 token P95',e2e_p50:'端到端 P50',e2e_p95:'端到端 P95'}
export function RuleEditor({row,sessionId,catalog,configs,onDraft}:{row:CaseRow;sessionId:string;catalog:Catalog;configs:string[];onDraft:(catalog:Catalog)=>void}){
  const fixedOnly=catalog.source==='builtin'&&row.id==='PERF-001', initial=row.performanceRule, p=initial?.performanceMode==='fixed_prefix'?initial:undefined
  const [mode,setMode]=useState(p?.ramp?'ramp':p||fixedOnly?'fixed':'natural'),[busy,setBusy]=useState(false),[error,setError]=useState('')
  const fixed=mode!=='natural',ramp=mode==='ramp',units:Record<string,string>=ramp?rampUnits:fixed?fixedUnits:naturalUnits
  const [metrics,setMetrics]=useState<string[]>(initial?.metrics??[])
  const [limits,setLimits]=useState<Threshold[]>(initial?.thresholds??[])
  function changeMode(next:string){setMode(next);setMetrics(next==='ramp'?['highestPassingConcurrency']:[]);setLimits([]);setError('')}
  async function preview(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(busy)return
    const fields=new FormData(e.currentTarget), value=(k:string)=>String(fields.get(k)??'').trim(), number=(k:string)=>Number(value(k))
    setBusy(true);setError('')
    try{
      if(!metrics.length)throw Error('至少选择一项需要核验的指标。')
      const thresholds=limits.map((_,i)=>({metric:value(`metric${i}`),op:value(`op${i}`),value:number(`threshold${i}`)}))
      const base={concurrency:number('concurrency'),numPrompts:number('numPrompts'),metrics,...(value('modelConfig')?{modelConfig:value('modelConfig')}:{}),...(thresholds.length?{thresholds}:{})}
      const performanceRule:PerformanceRule=fixed?{...base,performanceMode:'fixed_prefix',scenario:value('scenario') as keyof typeof scenarios,inputTokens:number('inputTokens'),outputTokens:number('outputTokens'),multiPrefixes:number('multiPrefixes'),...(ramp?{ramp:true as const,slaTtftMs:number('slaTtftMs'),slaTpotMs:number('slaTpotMs')}:{}),...(value('cardCount')?{cardCount:number('cardCount')}:{})}:{...base,dataset:value('dataset'),inputLength:'natural'}
      const draft=await post({sessionId,action:'rule_preview',catalogVersion:catalog.version,caseId:row.id,performanceRule})
      if(!draft.version||!Array.isArray(draft.cases))throw Error('未收到可确认的清单预览。');onDraft(draft)
    }catch(e){setError(describe(e))}finally{setBusy(false)}
  }
  return <form className="case-editor" onSubmit={preview}><fieldset disabled={busy}><legend>配置性能规则 · {row.id}</legend>
    <p>按原用例逐项核对。预览只生成待确认版本，不启用、不发送推理请求。</p>
    <label>负载策略<select value={mode} onChange={e=>changeMode(e.target.value)}>{!fixedOnly&&<option value="natural">真实数据集 · 自然长度</option>}<option value="fixed">定长上下文 · 单档</option>{!fixedOnly&&<option value="ramp">定长上下文 · SLA 爬升</option>}</select></label>
    {fixed&&<p>每档实际运行三组，仅关联下方指定场景。共享比例 90% 不代表实测命中率。{fixedOnly?'该基线要求同时核验吞吐和延迟。':''}</p>}
    <div className="case-fields" key={mode}>
      {fixed?<><label>验收场景<select name="scenario" defaultValue={p?.scenario??''} required><option value="">请选择</option>{Object.entries(scenarios).map(([k,v])=><option value={k} key={k}>{v}</option>)}</select></label>
      <label>输入 token<input name="inputTokens" defaultValue={p?.inputTokens} type="number" required min={16} max={262144}/></label><label>目标输出 token<input name="outputTokens" defaultValue={p?.outputTokens} type="number" required min={ramp?2:1} max={4096}/></label>
      <label>多前缀组前缀数<input name="multiPrefixes" defaultValue={p?.multiPrefixes} type="number" required min={2} max={32}/></label><label>物理卡数（选填）<input name="cardCount" defaultValue={p?.cardCount} type="number" min={1} max={512}/></label>
      {ramp&&<><label>平均 TTFT 上限（ms）<input name="slaTtftMs" defaultValue={p?.slaTtftMs} type="number" required min={0} step="any"/></label><label>平均 TPOT 上限（ms/token）<input name="slaTpotMs" defaultValue={p?.slaTpotMs} type="number" required min={0} step="any"/></label></>}</>:<label>自然长度数据集<select name="dataset" defaultValue={initial&&!initial.performanceMode?initial.dataset:''} required><option value="">请选择</option>{['gsm8k','aime2024','textvqa'].map(d=><option key={d}>{d}</option>)}</select></label>}
      <label>并发上限<input name="concurrency" type="number" min={1} max={fixed?32:64} required defaultValue={initial?.concurrency}/></label>
      <label>{ramp?'每档每组请求数':fixed?'每组请求数':'请求数'}<input name="numPrompts" type="number" min={1} max={fixed?256:1319} required defaultValue={initial?.numPrompts}/></label>
      <label>限定模型配置<select name="modelConfig" defaultValue={initial?.modelConfig??''}><option value="">不限</option>{[...new Set([...configs,...(initial?.modelConfig?[initial.modelConfig]:[])])].map(c=><option key={c}>{c}</option>)}</select></label>
    </div><strong>核验指标</strong><div className="case-checks">{Object.keys(units).map(k=><label key={k}><input type="checkbox" disabled={ramp} checked={metrics.includes(k)} onChange={e=>{setMetrics(e.target.checked?[...metrics,k]:metrics.filter(m=>m!==k));setLimits([])}}/>{names[k]}（{units[k]}）</label>)}</div>
    <strong>验收门槛 · 留空仅测量</strong><p>修改指标后请重新填写门槛。{ramp?'验收档位与升压使用的 TTFT / TPOT 门槛不同。':''}</p>
    {limits.map((t,i)=><div key={i} className="case-threshold"><select aria-label="阈值指标" name={`metric${i}`} value={t.metric} onChange={e=>setLimits(limits.map((item,j)=>i===j?{...item,metric:e.target.value}:item))}>{metrics.map(k=><option key={k} value={k}>{names[k]} · {units[k]}</option>)}</select><select aria-label="比较方式" name={`op${i}`} value={t.op} onChange={e=>setLimits(limits.map((item,j)=>i===j?{...item,op:e.target.value}:item))}><option value=">=">≥</option>{!ramp&&<option value="<=">≤</option>}</select><input aria-label="阈值数值" required type="number" name={`threshold${i}`} step={ramp?1:'any'} min={ramp?1:0} max={t.metric==='cacheHitRate'?1:undefined} value={Number.isFinite(t.value)?t.value:''} onChange={e=>setLimits(limits.map((item,j)=>i===j?{...item,value:e.target.valueAsNumber}:item))}/><button type="button" className="text-button" onClick={()=>setLimits(limits.filter((_,j)=>i!==j))}>移除</button></div>)}
    <div className="case-actions"><button type="button" className="secondary-button" disabled={!metrics.length||limits.length>=(ramp?1:12)} onClick={()=>setLimits([...limits,{metric:metrics[0],op:'>=',value:NaN}])}>添加门槛</button><button className="primary-button" type="submit">预览新规则</button></div>
    {error&&<p role="alert" className="eval-error">{error}</p>}
  </fieldset></form>
}
