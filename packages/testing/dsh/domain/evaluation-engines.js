// This registry contains capabilities, not environment readiness. Worker paths
// are always bundled; callers cannot supply a command, URL, or interpreter.
export const engines = Object.freeze({
  stability:{label:'内置长稳执行器',modes:['stability'],dependencies:[],recommendation:'单并发定频请求，按时间窗口检查异常与延迟变化。'},
  aisbench: {label:'AISBench', modes:['accuracy','dataset'], dependencies:['mmengine','torch','transformers'],
    recommendation:'测答题准确率或真实题目的吞吐和延迟。图文仅支持 TextVQA 性能，最多 32 次请求。'},
  fixed: {label:'内置定长执行器', modes:['fixed_prefix','ramp'], dependencies:[],
    recommendation:'比较无共享、单前缀与多前缀缓存，或按 TTFT / TPOT 门槛逐档摸高。需要本地分词器。'},
  evalscope: {label:'EvalScope', modes:['prompt','dataset'], dataset:'evalscope_prompt', realDataset:'evalscope_aime2024', maxSamples:256, maxConcurrency:64, maxTokens:128,
    dependencies:['aiohttp','openai'], requiredVersion:'1.16.0',
    recommendation:'测重复提示词或 AIME 2024 真实题面性能。独立计量，不计用例覆盖。'},
})
const probe = new URL('../environment-worker.py',import.meta.url)
export const workerFiles = Object.freeze({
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
  const expected = input.testType==='stability'?'stability':input.performanceMode==='fixed_prefix' ? 'fixed' : [engines.evalscope.dataset,engines.evalscope.realDataset].includes(input.dataset) ? 'evalscope' : 'aisbench'
  if (input.engine===undefined && expected!=='evalscope') return expected
  if (input.engine!==expected) throw Error('评测工具与负载不匹配，不能替换工具执行。')
  return expected
}
export function promptLoad(input) {
  const {concurrency,numPrompts}=input
  const allowed=['engine','testType','dataset','concurrency','numPrompts','location','target','modelConfig','catalogVersion','planId','confirmed']
  if(input.testType!=='performance'||Object.keys(input).some(k=>!allowed.includes(k))) throw Error('EvalScope 仅支持独立性能测试。')
  if(input.dataset===engines.evalscope.realDataset&&numPrompts>30)throw Error('AIME 2024 最多 30 次请求。')
  if(!Number.isSafeInteger(concurrency)||concurrency<1||concurrency>engines.evalscope.maxConcurrency||!Number.isSafeInteger(numPrompts)||numPrompts<concurrency||numPrompts>engines.evalscope.maxSamples) throw Error('EvalScope 并发为 1–64，请求数不少于并发且不超过 256。')
  return {concurrency,numPrompts}
}
