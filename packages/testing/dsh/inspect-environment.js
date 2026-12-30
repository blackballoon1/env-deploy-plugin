import {serviceEndpoint,validServiceModel} from './domain/evalscope-suite.js'
import {spawn} from 'node:child_process'
import {readFile} from 'node:fs/promises'
import {datasetConfigs,performanceDatasetConfigs,readEvaluationWorker} from './evaluation.js'
import {engines,interpreterFor,modelConfigIssue,workerFiles} from './domain/evaluation-engines.js'
import {validateTarget,validateSshPort} from './domain/ssh-target.js'
import {verifiedSplitCount} from './domain/verified-score.js'

const checking = new Set()
const templates = {...datasetConfigs,...performanceDatasetConfigs}
const componentNames={
  textvqa:['textvqa_val.jsonl','textvqa_val_annotations.json','train_images'],
  livecodebench:['code_generation_lite.py','test.jsonl','test2.jsonl','test3.jsonl','test4.jsonl','test5.jsonl','test6.jsonl']
}
function components(id,item){
  const names=componentNames[id]
  if(!names)return {}
  const parts=names.map(name=>{
    const state=dataState(item?.parts?.[name])
    return {name,state:state==='verified'&&name!=='code_generation_lite.py'?'unknown':state}
  })
  const gap=['missing','mismatch','unknown'].find(state=>parts.some(part=>part.state===state))
  return {parts,data:gap??'present'}
}
const version = value=>typeof value==='string' && value.length<=40 && /^\d+(?:\.\d+){1,3}(?:(?:a|b|rc|\.post|\.dev)\d+)?(?:\+cpu)?$/u.test(value)?value:null
const flag = value=>typeof value==='boolean'?value:null
const dataState = value=>['verified','mismatch','present','missing'].includes(value)?value:'unknown'
const capabilities = engine=>{
  const {label,modes,recommendation}=engines[engine]
  return {engine,label,modes,recommendation}
}

// Only return a finite vocabulary, versions and host-defined dataset IDs. Even
// a compromised evaluator cannot inject arbitrary paths, logs or CLI output.
function summarize(engine,result,opts,modelConfig,direct=false,fixed=false) {
  if(result?.engine!==engine || !version(result.python)) throw Error('invalid worker')
  const row={...capabilities(engine),python:result.python,version:version(result.version),cwd:flag(result.cwd),model:modelConfig?flag(result.model):null}
  row.dependencies=engines[engine].dependencies.map(name=>({name,version:version(result.dependencies?.[name])}))
  const missing=row.dependencies.filter(dep=>!dep.version).map(dep=>dep.name)
  const next=[]
  if(direct){
    if(!row.cwd&&process.env.DSH_EVALSCOPE_CWD)next.push('请检查已指定的评测工作目录。')
    row.bundledFixedGsm8k=true
    if(fixed&&(!result.suiteFiles?.tokenizer||!result.dependencies?.transformers))next.push('定长测试需准备匹配的分词器和聊天模板。')
  }else{
    if(row.cwd!==true) next.push(engine==='evalscope'?'检查 DSH_EVALSCOPE_CWD 对应的评测机目录。':'检查 AISBench 工作目录。')
    if(!modelConfig) next.push('选择模型后重新检查映射。')
    else if(row.model!==true) next.push(engine==='evalscope'?'核对 evalscope-models.json 中的模型名及无鉴权 Chat 地址格式。':modelConfigIssue(result.modelIssue,modelConfig)??'检查工作目录中的同名模型配置和读取权限。')
  }
  if(engine==='aisbench') {
    row.cli=flag(result.cli)
    if(!row.cli) next.push('检查评测账号 PATH 或专用虚拟环境下的 ais_bench。')
    if(row.cli&&!row.version) next.push('找到了 CLI，未能从相邻环境元数据确认版本。')
    if(row.cli&&missing.length) next.push(`在 CLI 所属虚拟环境核对 ${missing.join('、')} 与锁定提交的依赖要求。${missing.includes('torch')?'纯 API 评测也可能需要兼容的 CPU 版 PyTorch。':''}`)
    row.datasets=Object.keys(templates).map(id=>{
      const item=result.datasets?.[id]
      return {id,accuracy:Object.hasOwn(datasetConfigs,id)&&opts.datasets?.includes(id)===true,performance:Object.hasOwn(performanceDatasetConfigs,id),template:flag(item?.template),data:dataState(item?.data),
        ...components(id,item),...(verifiedSplitCount(id)&&{expectedSamples:verifiedSplitCount(id)}),
        ...((Object.hasOwn(performanceDatasetConfigs,id)||id==='aime2026')&&{revision:dataState(item?.revision)}),
        ...(id==='gsm8k'&&{train:dataState(item?.train),perfTemplate:flag(item?.perfTemplate),accuracyData:dataState(item?.accuracyData??item?.data)})}
    })
    const gaps=row.datasets.filter(item=>(item.accuracy||item.performance)&&(item.template!==true||item.perfTemplate===false||[item.data,item.accuracyData,item.train,item.revision].some(state=>['missing','mismatch'].includes(state))))
    if(gaps.length) next.push(`核对 ${gaps.map(item=>item.id).join('、')} 的模板、数据根目录和锁定版本。GSM8K 性能另需训练集。`)
    if(row.datasets.some(item=>item.id==='livecodebench'&&!item.accuracy)) next.push('LiveCodeBench 未启用：需管理员锁定断网评分镜像，不能在宿主机执行生成代码。')
  } else if(engine==='evalscope') {
    if(result.homeVenv===true)row.homeVenv=true
    row.suiteFiles={gsm8k:flag(result.suiteFiles?.gsm8k),custom:flag(result.suiteFiles?.custom),
      tokenizer:modelConfig?flag(result.suiteFiles?.tokenizer):null,
      transformers:version(result.dependencies?.transformers),tokenizers:version(result.dependencies?.tokenizers)}
    row.datasets=[{id:'aime2024',accuracy:false,performance:true,template:null,
      data:dataState(result.aime2024),expectedSamples:verifiedSplitCount('aime2024')}]
    if(!direct&&result.aime2024!=='verified')next.push('仅 AIME 2024 模式需核对工作目录中的 aime2024.jsonl，重复提示词模式不依赖该文件。')
    const [major,minor]=row.python.split('.').map(Number)
    const outdated=major<3||major===3&&minor<11
    const needsSetup=outdated||row.version!==engines.evalscope.requiredVersion||missing.length>0
    if(direct)row.canPrepare=!!(needsSetup&&!outdated&&result.canCreateVenv===true&&!process.env.DSH_EVALSCOPE_CWD)
    if(needsSetup) next.push(direct?'请让助手准备评测环境。':`核对 DSH_EVALSCOPE_PYTHON：需要 Python ≥3.11 与 evalscope[perf] ${engines.evalscope.requiredVersion}。${missing.length?`未确认 ${missing.join('、')}，请按该版本的性能依赖清单复核。`:''}`)
  } else {
    row.tokenizer=modelConfig?flag(result.tokenizer):null
    if(modelConfig&&row.tokenizer!==true) next.push('核对模型配置的静态 path 和本地 tokenizer.json。')
  }
  return {...row,next}
}

async function checkEngine(engine,input,opts,sessionId,sshStream,port,signal) {
  const kind='inspect_'+engine, interpreter=interpreterFor(kind)
  if(interpreter!=='python3'&&(!interpreter.startsWith('/')||/[\x00-\x1f\x7f]/u.test(interpreter))) throw Error('invalid interpreter')
  const script=await readFile(workerFiles[kind],'utf8')
  const payload={engine,...(input.directModel&&{directModel:input.directModel}),modelConfig:input.modelConfig??null,cwd:(engine==='evalscope'?process.env.DSH_EVALSCOPE_CWD:process.env.DSH_AISBENCH_CWD)||'',
    ...(engine==='evalscope'&&{explicitPython:interpreter!=='python3'}),
    ...(engine==='aisbench'&&{templates,gsm:process.env.DSH_AISBENCH_GSM8K_TEST||''})}
  signal.throwIfAborted()
  const child=input.location==='ssh' ? await sshStream(input.target,script,payload,{sessionId,port,kind,interpreter,signal}) :
    spawn(interpreter,['-I','-B','-S','-c',script,Buffer.from(JSON.stringify(payload)).toString('base64')],{stdio:['ignore','pipe','ignore'],shell:false})
  const result=await readEvaluationWorker(child,()=>{},signal,15000)
  return summarize(engine,result,opts,input.directModel??input.modelConfig,!!input.directModel,input.fixedInput)
}

export async function inspectEnvironment(input,opts,{sessionId,sshStream,signal}={}) {
  if(typeof sessionId!=='string'||!sessionId.trim()||!input||Object.keys(input).some(k=>!['location','target','modelConfig','directModel','serviceUrl','fixedInput'].includes(k))) throw Error('仅允许检查当前会话的评测端和受信模型配置。')
  const {location,target,modelConfig,directModel,serviceUrl,fixedInput}=input
  if(fixedInput!==undefined&&(!directModel||typeof fixedInput!=='boolean'))throw Error('请选择需检查的服务模型。')
  if(serviceUrl!==undefined&&(location!=='ssh'||modelConfig!==undefined||directModel!==undefined))throw Error('识别模型只需评测机和服务地址。')
  if(directModel!==undefined&&(location!=='ssh'||modelConfig!==undefined||!validServiceModel(directModel)))throw Error('直连检查只接受 SSH 评测机与服务模型 ID。')
  if(modelConfig!==undefined && (typeof modelConfig!=='string'||!opts.modelConfigs?.includes(modelConfig)||!/^[A-Za-z][A-Za-z0-9_-]{0,119}$/u.test(modelConfig))) throw Error('模型配置未获授权。')
  let port
  if(location==='ssh') {
    validateTarget(target)
    const machine=opts.sshTargets?.find(m=>m.target===target)
    if(!machine||!opts.allowedTargets?.includes(target)||typeof sshStream!=='function') throw Error('请先在当前会话登记并选择评测机。')
    port=validateSshPort(machine.port)
  } else if(location!=='local'||opts.localAvailable!==true||process.platform!=='linux'||'target' in input) throw Error('本地检查仅支持 Linux Host，不能指定远程目标。')
  signal?.throwIfAborted()
  if(checking.has(sessionId)||checking.size>=8) throw Error('正在检查评测环境，请稍后再试。')
  checking.add(sessionId)
  try {
    const timeout=AbortSignal.timeout(20000), bounded=signal?AbortSignal.any([signal,timeout]):timeout
    if(serviceUrl!==undefined){
      const endpoint=serviceEndpoint(serviceUrl)
      const kind='evalscope',interpreter=interpreterFor(kind)
      const script=await readFile(workerFiles[kind],'utf8')
      const child=await sshStream(target,script,{discoverModels:endpoint},{sessionId,port,kind,interpreter,signal:bounded})
      const result=await readEvaluationWorker(child,()=>{},bounded,15000)
      const models=Array.isArray(result?.models)?[...new Set(result.models.filter(validServiceModel))].slice(0,100):[]
      return {executes:false,models,note:models.length?'已读取服务模型列表。':'未获取模型列表，请填写服务实际模型 ID。'}
    }
    const rows=await Promise.all((directModel?['evalscope']:['aisbench','evalscope','fixed']).map(async engine=>{
      try {return await checkEngine(engine,input,opts,sessionId,sshStream,port,bounded)}
      catch {return {...capabilities(engine),unverified:true,next:['检查未完成，请核对评测机连接、权限和对应 Python 解释器后重试。']}}
    }))
    signal?.throwIfAborted()
    return {executes:false,checkedAt:new Date().toISOString(),location,...(target&&{target,port}),...(modelConfig&&{modelConfig}),engines:rows,
      note:'只读快照。版本来自安装目录元数据，Python 为探测解释器或虚拟环境元数据版本。未加载工具、运行模型配置、检查全部依赖或连接推理服务；可运行性以正式预检为准。'}
  } finally {checking.delete(sessionId)}
}
