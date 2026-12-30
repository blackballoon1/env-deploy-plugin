import {useEffect,useRef,useState} from 'react'
import {workbenchFetch} from './workbench-fetch'
import './environment-check.css'

type Props={sessionId:string;location:'local'|'ssh';target?:string;modelConfig?:string;disabled?:boolean;result?:EnvironmentSnapshot;onResult:(result?:EnvironmentSnapshot)=>void}
const dataLabels={verified:'摘要匹配',mismatch:'摘要或大小不符',present:'仅结构检查',missing:'缺失、链接或不可读',unknown:'未核验'}
const modeLabels={suite:'固定并发 / 摸高 / 曲线',accuracy:'精度',dataset:'自然长度性能',prompt:'提示词性能',fixed_prefix:'定长前缀',ramp:'SLA 摸高'}
type State=keyof typeof dataLabels
type Dataset={id:string;accuracy:boolean;performance:boolean;template:boolean|null;data:State;revision?:State;train?:State;accuracyData?:State;expectedSamples?:number;parts?:{name:string;state:State}[]}
type Row={homeVenv?:boolean;suiteFiles?:{gsm8k:boolean|null;custom:boolean|null;tokenizer:boolean|null;transformers:string|null;tokenizers:string|null};engine:string;label:string;modes:(keyof typeof modeLabels)[];recommendation:string;dependencies?:{name:string;version:string|null}[];unverified?:boolean;python:string;version:string|null;cwd:boolean|null;model:boolean|null;cli?:boolean|null;tokenizer?:boolean|null;datasets?:Dataset[];next:string[]}
export type EnvironmentSnapshot={checkedAt:string;engines:Row[];note:string}
export function inspectionWarnings(snapshot:EnvironmentSnapshot){
  return snapshot.engines.filter(row=>row.next.length||row.unverified||
    [row.cwd,row.model,row.cli,row.tokenizer].includes(false)||
    row.datasets?.some(item=>item.template===false||item.parts?.some(part=>part.state==='unknown')||
      [item.data,item.accuracyData,item.train,item.revision].some(state=>state==='missing'||state==='mismatch'))
  ).length
}
export function accuracyEnvironment(snapshot:EnvironmentSnapshot|undefined,id:string){
  const item=snapshot?.engines.find(row=>row.engine==='aisbench')?.datasets?.find(ds=>ds.id===id)
  if(!item)return '环境待核对'
  const data=item.id==='gsm8k'?item.accuracyData:item.data
  return `模板${flag(item.template)} · 题集${dataLabels[data??'unknown']}${item.id==='gsm8k'?` · 训练集${dataLabels[item.train??'unknown']}`:''}`
}
const flag=(value?:boolean|null)=>value==null?'未核验':value?'已发现':'未找到或不符'

function Report({row}:{row:Row}) {
  return <div className="environment-row">
    <strong>{row.label}</strong> · {row.unverified?'未核验':`${row.engine==='fixed'?(row.version?'tokenizers '+row.version:'支持内置词表解析'):(row.version??'版本未确认')} · Python ${row.python}`}{row.homeVenv&&" · ~/.dsh/evalscope/venv"}
    <div className="environment-modes">{row.modes.map(mode=><span key={mode}>{modeLabels[mode]}</span>)}</div>
    <p>{row.recommendation}</p>
    {!row.unverified&&<p>{row.engine==='aisbench'&&`CLI ${flag(row.cli)} · `}工作目录 {flag(row.cwd)} · {row.engine==='evalscope'?'模型映射':'模型文件'} {flag(row.model)}{row.engine==='fixed'&&` · tokenizer 文件 ${flag(row.tokenizer)}`}</p>}
    {row.suiteFiles&&<p>可选语料 · gsm8k.jsonl {flag(row.suiteFiles.gsm8k)} · prompts.jsonl {flag(row.suiteFiles.custom)}<br/>定长与混长 · tokenizer.json {flag(row.suiteFiles.tokenizer)} · transformers {row.suiteFiles.transformers??'未确认'} · tokenizers {row.suiteFiles.tokenizers??'未确认'}</p>}
    {!!row.dependencies?.length&&<p>依赖元数据：{row.dependencies.map(dep=>`${dep.name} ${dep.version??'未确认'}`).join(' · ')}</p>}
    {row.datasets&&<details><summary>查看 {row.datasets.length} 项数据集与模板</summary>
      <div className="environment-list">{row.datasets.map(item=><div key={item.id}>
        <strong>{item.id}</strong> · {[item.accuracy&&'精度',item.performance&&'性能'].filter(Boolean).join(' / ')||'未启用'}
        <div>{item.expectedSamples?`锁定测试集规模 ${item.expectedSamples} 题`:'题量未核验'}</div>
        {item.parts&&<details><summary>分项检查 · 缺失或不符 {item.parts.filter(p=>p.state==='missing'||p.state==='mismatch').length} 项 · 未核验 {item.parts.filter(p=>p.state==='unknown').length} 项</summary>
          <ul>{item.parts.map(({name,state})=><li key={name}><code>{name}</code> · {name==='train_images'?'抽查 · ':''}{dataLabels[state]}</li>)}</ul>
        </details>}
        <div>{row.engine==='evalscope'?`aime2024.jsonl · ${dataLabels[item.data]}`:item.id==='gsm8k'?<>精度模板 {flag(item.template)} · 测试集 {dataLabels[item.accuracyData??'unknown']}<br/>性能测试集 {dataLabels[item.data]} · 训练集 {dataLabels[item.train??'unknown']}</>:<>模板 {flag(item.template)} · 题集 {dataLabels[item.data]}</>}</div>
        {item.revision&&<div>{item.performance?'性能模板':'覆盖要求的模板'} {dataLabels[item.revision]}</div>}
      </div>)}</div>
      {row.engine==='aisbench'&&<p>只比对有锁定摘要的文件。TextVQA 抽查图片目录，LiveCodeBench 检查脚本摘要与分片大小，两者均未逐条核验。无固定路径的题集需按实际配置另查。</p>}
    </details>}
    {!!row.next.length&&<ul>{row.next.map(text=><li key={text}>{text}</li>)}</ul>}
  </div>
}

// Scope inspection results and outstanding requests to the user's actual selection.
export function EnvironmentCheck(props:Props) {
  const {sessionId,location,target,modelConfig}=props
  return <Probe key={JSON.stringify([sessionId,location,target,modelConfig])} {...props}/>
}
function Probe({sessionId,location,target,modelConfig,disabled,result,onResult}:Props) {
  const ref=useRef<AbortController|null>(null)
  const [busy,setBusy]=useState(false),[error,setError]=useState('')
  const blocked=disabled||!sessionId||(location==='ssh'&&!target)
  useEffect(()=>()=>ref.current?.abort(),[])
  async function inspect(){
    if(blocked||ref.current)return
    const controller=new AbortController();ref.current=controller
    setBusy(true);setError('');onResult(undefined)
    try{
      const response=await workbenchFetch('./evaluations',{method:'POST',signal:controller.signal,headers:{'content-type':'application/json'},body:JSON.stringify({action:'inspect_environment',sessionId,location,...(location==='ssh'&&{target}),...(modelConfig&&{modelConfig})})})
      const data=await response.json()
      if(!response.ok)throw Error(data.error||'检查未完成。')
      if(data.executes!==false||data.location!==location||data.target!==(location==='ssh'?target:undefined)||data.modelConfig!==(modelConfig||undefined)||!Array.isArray(data.engines)||!data.engines.every((row:Row)=>Array.isArray(row?.next)&&Array.isArray(row.modes)))throw Error('检查响应与所选评测环境不符。')
      if(!controller.signal.aborted)onResult(data)
    }catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:'检查未完成。')}
    finally{ref.current=null;if(!controller.signal.aborted)setBusy(false)}
  }
  return <div className="environment-check">
    <button type="button" disabled={blocked||busy} className="secondary-button" onClick={()=>void inspect()}>{busy?'正在检查…':result?'重新检查评测环境':'检查评测环境'}</button>
    <span role="status">{busy?'正在读取工具、配置与题集信息':result?`检查于 ${new Date(result.checkedAt).toLocaleTimeString()}`:'当前目标尚未检查 · 更换目标后需重新检查，不安装工具、不发推理请求'}</span>
    {error&&<p role="alert" className="eval-error">{error}</p>}
    {result&&<details open><summary>检查结果 · {modelConfig||'未选择模型'}</summary>
      <p>按目标选工具。能力标签不代表当前环境已就绪。</p>
      {result.engines.map(row=><Report key={row.engine} row={row}/>)}<p>{result.note}</p>
    </details>}
  </div>
}
