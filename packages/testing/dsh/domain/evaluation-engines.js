import {suiteLoad,suiteLimits} from './evalscope-suite.js'
// This registry contains capabilities, not environment readiness. Worker paths
// are always bundled; callers cannot supply a command or interpreter.
export const engines = Object.freeze({
  stability:{label:'内置长稳执行器',modes:['stability'],dependencies:[],recommendation:'单并发定频请求，按时间窗口检查异常与延迟变化。'},
  aisbench: {label:'AISBench', modes:['accuracy','dataset'], dependencies:['mmengine','torch','transformers'],
    recommendation:'测答题准确率或真实题目的吞吐和延迟。图文仅支持 TextVQA 性能，最多 32 次请求。'},
  fixed: {label:'内置定长执行器', modes:['fixed_prefix','ramp'], dependencies:[],
    recommendation:'比较无共享、单前缀与多前缀缓存，或按 TTFT / TPOT 门槛逐档摸高。需要本地分词器。'},
  evalscope: {label:'EvalScope', modes:['prompt','dataset','suite'],suiteDataset:'evalscope_suite',directModelArts:'suite.serviceUrl + modelConfig=服务模型ID，已登记 SSH 评测机，无需预登记模型或配置 CWD，默认 ~/.dsh/evalscope',directOpenAI:true,suiteLimits, dataset:'evalscope_prompt', realDataset:'evalscope_aime2024', maxSamples:256, maxConcurrency:64, maxTokens:128,
    batchSuites:true, dependencies:['aiohttp','openai'], requiredVersion:'1.16.0',
    recommendation:'新文本性能任务优先使用 suite，支持固定并发、曲线、SLA 摸高、混长和前缀对照。独立计量，不计用例覆盖。'},
})
export function modelConfigIssue(code,name) {
  const file = name + '.py'
  switch (code) {
    case 'fixed-tokenizer': return '定长预检无法读取足够的词表 ID。请检查本地 tokenizer.json 和词表大小。内置解析支持 BPE、WordPiece、WordLevel 和 Unigram，其他格式请通过 DSH_AISBENCH_FIXED_PYTHON 指定装有兼容 tokenizers 的解释器。'
    case 'model-root': return '未找到模型配置目录。请核对评测机的 DSH_AISBENCH_CWD 对应工作目录，其下应有 ais_bench/benchmark/configs/models。'
    case 'model-missing': return `在工作目录的 ais_bench/benchmark/configs/models 及其子目录未找到 ${file}。请核对文件名与授权配置短名（区分大小写、连字符和下划线）。`
    case 'model-conflict': return `找到多份内容不同的 ${file}。请将冲突文件移出模型目录，或为目标配置使用单独的授权短名。`
    case 'model-invalid': return `无法安全读取 ${file}。请核对目录权限、链接目标和文件大小。模型目录须为真实目录，配置须为目录内可读的非空普通文件，最大 64 KiB。`
  }
}

const probe = new URL('../environment-worker.py',import.meta.url)
export const workerFiles = Object.freeze({
  soak:new URL('../soak-worker.py',import.meta.url),
  inspect_aisbench:probe, inspect_evalscope:probe, inspect_fixed:probe,
  stability:new URL('../stability-worker.py',import.meta.url),
  aisbench:new URL('../evaluation-worker.py',import.meta.url),
  fixed:new URL('../fixed-prefix-worker.py',import.meta.url),
  evalscope:new URL('../evalscope-worker.py',import.meta.url),
})
export function interpreterFor(engine) {
  if(typeof engine==='string' && engine.startsWith('inspect_')) engine=engine.slice(8)
  return (engine==='fixed' ? process.env.DSH_AISBENCH_FIXED_PYTHON : engine==='evalscope' ? process.env.DSH_EVALSCOPE_PYTHON : '') || 'python3'
}
export function engineFor(input) {
  const expected = input.testType==='stability'?'stability':input.performanceMode==='fixed_prefix' ? 'fixed' : [engines.evalscope.dataset,engines.evalscope.realDataset,engines.evalscope.suiteDataset].includes(input.dataset) ? 'evalscope' : 'aisbench'
  if (input.engine===undefined && expected!=='evalscope') return expected
  if (input.engine!==expected) throw Error('评测工具与负载不匹配，不能替换工具执行。')
  return expected
}
export function promptLoad(input) {
  const {concurrency,numPrompts}=input
  const allowed=['engine','testType','dataset','concurrency','numPrompts','location','target','modelConfig','catalogVersion','planId','confirmed']
  if(input.dataset===engines.evalscope.suiteDataset){
    if(input.testType!=='performance'||Object.keys(input).some(k=>k!=='suite'&&(!allowed.includes(k)||['concurrency','numPrompts'].includes(k))))throw Error('请仅使用 suite 指定 EvalScope 负载。')
    return suiteLoad(input.suite)
  }
  if(input.testType!=='performance'||Object.keys(input).some(k=>!allowed.includes(k))) throw Error('EvalScope 仅支持独立性能测试。')
  if(input.dataset===engines.evalscope.realDataset&&numPrompts>30)throw Error('AIME 2024 最多 30 次请求。')
  if(!Number.isSafeInteger(concurrency)||concurrency<1||concurrency>engines.evalscope.maxConcurrency||!Number.isSafeInteger(numPrompts)||numPrompts<concurrency||numPrompts>engines.evalscope.maxSamples) throw Error('EvalScope 并发为 1–64，请求数不少于并发且不超过 256。')
  return {concurrency,numPrompts}
}
