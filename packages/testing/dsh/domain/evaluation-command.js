import {serviceEndpoint,validServiceModel} from './evalscope-suite.js'

export const datasetConfigs = Object.freeze({
  gsm8k: 'gsm8k_gen_0_shot_cot_chat_prompt', aime2024: 'aime2024_gen_0_shot_chat_prompt',
  aime2026: 'aime2026_gen_0_shot_chat_prompt', livecodebench: 'livecodebench_0_shot_chat_v4_v5_v6',
  ceval: 'ceval_gen_0_shot_cot_chat_prompt', mmlu: 'mmlu_gen_0_shot_cot_chat_prompt',
  gpqa: 'gpqa_gen_0_shot_str', math500: 'math500_gen_0_shot_cot_chat_prompt',
})

// The evaluator is a separate trust boundary. Never render an arbitrary
// command line from its protocol or pass arbitrary extra_args to the UI.
export function commandInputs(value,direct=false){
  const clean={}
  if(!direct&&typeof value?.model==='string'&&/^\/?[A-Za-z0-9][A-Za-z0-9_./:+-]{0,199}$/.test(value.model))clean.model=value.model
  if(!direct&&typeof value?.url==='string'&&value.url.length<=512&&
    /^https?:\/\/(?:[a-zA-Z0-9.-]+|\[[a-fA-F0-9:]+\])(?::[0-9]{1,5})?\/v1\/chat\/completions$/.test(value.url))clean.url=value.url
  if(Number.isSafeInteger(value?.warmupNum)&&value.warmupNum>=0)clean.warmupNum=value.warmupNum
  if(Number.isSafeInteger(value?.maxPromptLength)&&value.maxPromptLength>0)clean.maxPromptLength=value.maxPromptLength
  if(['thinking','enable_thinking'].includes(value?.thinkingKey))clean.thinkingKey=value.thinkingKey
  return clean
}

function number(value){
  if(!Number.isSafeInteger(value)||value<0)throw Error('无效参数')
  return String(value)
}

export function evaluationCommand(run,point,report=false){
  const p=run.performance,s=p?.suite
  const id=run.runId
  if(!report&&!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id))return null
  const lines=[],missing=[]
  function placeholder(name){
    missing.push(name)
    return '"${'+name+':?}"'
  }
  try{
    if(run.engine==='aisbench'){
      const root=report?placeholder('WORK_DIR'):'/tmp/dsh-aisbench-'+id
      lines.push('ais_bench')
      if(p){
        const prefix=report?placeholder('CONFIG_PREFIX'):'dsh_perf_'+id.replaceAll('-','')
        lines.push('--config-dir '+root+'/configs','--models '+prefix+'_models','--datasets '+prefix+'_datasets',
          '--summarizer '+prefix+'_summarizers','--mode perf','--num-prompts '+number(p.numPrompts),'--num-warmups 0')
      }else{
        if((!report&&!/^[A-Za-z][A-Za-z0-9_-]*$/.test(run.modelConfig))||!Object.hasOwn(datasetConfigs,run.dataset))return null
        lines.push('--models '+(report?placeholder('MODEL_CONFIG'):run.modelConfig),'--datasets '+datasetConfigs[run.dataset],
          '--mode '+(run.dataset==='livecodebench'?'infer':'all'),'--dump-eval-details','--merge-ds')
      }
      lines.push('--work-dir '+root+'/outputs')
    }else if(run.engine==='evalscope'||run.dataset==='evalscope_suite'){
      if(!p||s&&!point)return null
      const index=point?number(point.index):'0'
      const args=commandInputs(run.commandInputs?.[index],!!s?.serviceUrl)
      const root=report?placeholder('WORK_DIR'):'/tmp/dsh-evalscope-'+id+(s?'/stage-'+index.padStart(3,'0'):'')
      const model=report?null:s?.serviceUrl&&validServiceModel(run.modelConfig)?run.modelConfig:args.model
      const url=report?null:s?.serviceUrl?serviceEndpoint(s.serviceUrl):args.url
      lines.push('evalscope perf','--model '+(model??placeholder('MODEL_ID')),'--url '+(url?.includes('[')?"'"+url+"'":url??placeholder('SERVICE_URL')),'--api openai')
      if(run.dataset==='evalscope_prompt')lines.push(report?'--prompt '+placeholder('PROMPT'):"--prompt 'Explain how a rainbow forms in three short sentences.'")
      else lines.push('--dataset custom','--dataset-path '+root+'/' +(s?'input.txt':'questions.txt'))
      lines.push('--apply-chat-template','--parallel '+number(point?.c??p.concurrency),
        '--number '+number(point?.count??p.numPrompts),'--warmup-num '+number(s?point.warmupNum??(p.nativeWarmup?s.warmup??point.c:0):args.warmupNum??(run.finishedAt?0:p.concurrency)),'--stream','--max-tokens '+number(s?s.output:128))
      if(s){
        lines.push('--max-prompt-length '+(args.maxPromptLength??placeholder('MAX_PROMPT_LENGTH')),'--min-prompt-length 1')
        const thinkingKey=args.thinkingKey??(!s.lengths?.length?'thinking':undefined)
        const extra=thinkingKey?JSON.stringify({ignore_eos:s.exact===true,chat_template_kwargs:{[thinkingKey]:s.thinking===true}}):null
        lines.push('--extra-args '+(extra?"'"+extra+"'":placeholder('EXTRA_ARGS')),'--seed '+number(s.seed),'--read-timeout '+number(s.timeout))
      }
      lines.push('--temperature 0','--connect-timeout 15','--total-timeout '+number(s?s.timeout:300),'--no-test-connection',
        '--data-source local','--name raw','--no-timestamp','--outputs-dir '+root)
    }else return null
  }catch{return null}
  return {text:lines.join(report?' ':' \\\n  '),missing}
}
