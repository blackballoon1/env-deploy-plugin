import { createRoot } from 'react-dom/client'
import { DraftLaunch } from '../../src/client/DraftLaunch'
import { TestingPanel } from '../../src/client/TestingPanel'

// This fixture never reaches a backend: all fetches must match the mock route.
const runs:any[] = [], posts:any[] = [], gets:URLSearchParams[] = []
let version = 'catalog-a', mode:'current'|'legacy'|'broken'='current'
let release:(()=>void)|undefined, holdNext=false
const match={id:'PERF-MATCH',title:'自然长度吞吐',reason:'数据集、并发及请求数符合已确认规则'}
const rule={dataset:'aime2024',inputLength:'natural',concurrency:2,numPrompts:30,modelConfig:'winch_glm53_chat',metrics:['ttft_p95','request_throughput'],thresholds:[{metric:'ttft_p95',op:'<=',value:80}]}
const mismatch={id:'PERF-FIXED',title:'固定长度',reason:'不支持固定输入长度'}
window.fetch = async (url, init) => {
  const route = new URL(String(url), 'https://invalid.local/')
  if (route.pathname !== '/evaluations') throw Error(`Unexpected fetch: ${url}`)
  if (init?.method === 'POST') {
    const body = JSON.parse(String(init.body)); posts.push(body)
    const run = { ...body, runId:'perf-1', status:'completed', performance:{concurrency:body.concurrency,numPrompts:body.numPrompts},performanceEvidence:{successful:28,failed:2},caseCoverage:{name:'mock',catalogVersion:body.catalogVersion,planned:1,covered:1,cases:[{...match,status:'measured',reason:'指标证据已核验',metrics:[{metric:'ttft_p95',value:75,unit:'ms'}]}]},metrics:[{metric:'e2e_p95',value:9776.6,unit:'ms',source:'mock',dataset:'aime2024'},{metric:'request_throughput',value:1.32,unit:'req/s',source:'mock',dataset:'aime2024'},{metric:'ttft_p95',value:8475,unit:'ms',source:'mock',dataset:'aime2024'},{metric:'output_throughput',value:120.15,unit:'token/s',source:'mock',dataset:'aime2024'},{metric:'ttft_p50',value:797.2,unit:'ms',source:'mock',dataset:'aime2024'},{metric:'e2e_p50',value:1750.8,unit:'ms',source:'mock',dataset:'aime2024'}] }
    runs.push(run); return Response.json({run})
  }
  const q=route.searchParams;gets.push(q)
  const perfPlan = mode==='legacy' || !q.has('concurrency') ? {} : {performancePlan:mode==='broken' ? {unmatched:[]} : {matched:q.get('dataset')==='aime2024'&&q.get('numPrompts')==='30'?[match]:[],unmatched:[mismatch]}}
  if(holdNext && q.has('concurrency')) {holdNext=false;await new Promise<void>(r=>{release=r})}
  return Response.json({...perfPlan,runs,modelConfigs:['m1','winch_glm53_chat'],datasets:['gsm8k','mmlu'],performance:{datasets:['gsm8k','aime2024','textvqa'],maxConcurrency:64,maxSamples:{gsm8k:1319,aime2024:30,textvqa:32}},localAvailable:true,allowedTargets:['test@ssh'],catalog:{name:'mock',source:'builtin',version,cases:[{...match,kind:'performance',performanceRule:rule},{...mismatch,kind:'performance'},{id:'PERF-001',kind:'performance',title:'示例'}]},pendingCatalog:{name:'candidate',version:'new-rule',source:'uploaded',cases:[{...match,kind:'performance',performanceRule:rule}]},plan:route.searchParams.has('testType') ? [] : [{id:'ACC-TEST'}]})
}
const wait = (ms=50)=>new Promise(resolve=>setTimeout(resolve,ms))
function assert(condition:unknown,msg:string){if(!condition)throw Error(msg)}
async function until(check:()=>unknown,msg:string){for(let i=0;i<80;i++){if(check())return;await wait()}throw Error(msg)}
const button=(text:string)=>Array.from(document.querySelectorAll('button')).find(b=>b.textContent===text)!
const field=(label:string)=>Array.from(document.querySelectorAll('label')).find(l=>l.textContent?.startsWith(label))!.querySelector<HTMLInputElement|HTMLSelectElement>('input,select')!
async function change(label:string,value:string){const el=field(label);Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value')!.set!.call(el,value);el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));await wait()}
const ready=async()=>{await wait();return until(()=>button('核对评测任务') && !button('核对评测任务').disabled,'form did not become ready')}
async function scenario(){
  createRoot(document.querySelector('#root')!).render(<><DraftLaunch choices={[{title:'测性能',text:'草稿 A'},{title:'测精度',text:'草稿 B'}]} sessionId="mock-session" hint="已带入 glm5.3 · 192.0.2.9:22"/><DraftLaunch choices={[{title:'测试不可用宿主',text:'独立浏览草稿'}]} sessionId="mock-session"/><TestingPanel sessionId="mock-session" machines={[{target:"test@ssh",address:"192.0.2.5",port:2222}]}/></>)
  await until(()=>button('测性能'),'template chips missing');assert(document.body.textContent?.includes('已带入 glm5.3 · 192.0.2.9:22')===false,'hint shown before preview');button('测性能').click();await wait();const preview=document.querySelector<HTMLTextAreaElement>('textarea[aria-label],.draft-preview textarea')!;assert(preview?.value==='草稿 A','template preview missing');(document.querySelector('.draft-preview textarea') as HTMLTextAreaElement).value='修改后的草稿';document.querySelector('.draft-preview textarea')!.dispatchEvent(new Event('input',{bubbles:true}));await wait();assert(document.body.textContent?.includes('只填入草稿'),'preview actions missing')
  await until(()=>button('测试不可用宿主'),'draft action missing');button('测试不可用宿主').click();await until(()=>document.querySelector<HTMLTextAreaElement>('textarea[aria-label="可复制的对话草稿"]')?.value==='独立浏览草稿','draft not available for copy');assert(!posts.length,'draft launched a run')
  await until(()=>document.querySelector('.poc-row summary'),'missing case summary')
  assert(!document.querySelector('.poc-row[open]'),'case details must start collapsed')
  document.querySelector<HTMLElement>('.poc-row summary')!.click();await wait()
  assert(document.querySelector<HTMLElement>('.poc-row[open]')?.innerText?.includes('已有匹配规则'),'expanded rule missing')
  await until(()=>document.querySelector('.poc-rows')?.textContent?.includes('已有匹配规则'),'catalog capability missing');assert(document.querySelector('.poc-rows')!.textContent!.includes('不自动关联'),'missing unmapped capability');const pending=document.querySelectorAll('.poc-rows')[1]?.textContent;assert(['待确认规则','自然输入长度','并发 2','30 个请求','模型配置：winch_glm53_chat','ttft_p95 (ms)','request_throughput (req/s)','ttft_p95 <= 80 ms'].every(v=>pending?.includes(v)),'pending rule incomplete');assert(document.querySelector('.poc-rows')!.textContent!.includes('要求固定输入长度'),'fixed-length limitation missing');button('精度测试').click();await ready();await change('数据集','mmlu');await ready()
  button('性能测试').click();await ready()
  assert(gets.at(-1)?.get('testType')==='performance','performance GET missing testType')
  assert(Array.from((field('数据集') as HTMLSelectElement).options).map(o=>o.value).join()==='gsm8k,aime2024,textvqa','performance dataset selection')
  assert(!document.querySelector('form')!.textContent!.includes('ACC-TEST'),'accuracy plan leaked into performance')
  await change('评测端','ssh');await change('待测模型服务','winch_glm53_chat');await change('并发数','64');await change('请求样本数','1319');await ready()
  for (const [label,value] of [['请求样本数','1320'],['请求样本数','63'],['并发数','65'],['并发数','1.5'],['并发数','0']]){await change(label,value);assert(button('核对评测任务').disabled,`unexpectedly accepted ${label}=${value}`)}
  await change('并发数','2');await change('数据集','textvqa');await change('请求样本数','33');assert(button('核对评测任务').disabled,'TextVQA sample cap ignored');await change('请求样本数','32');await ready()
  const params=gets.at(-1)!;assert(['textvqa','winch_glm53_chat','2','32'].every((v,i)=>v===params.get(['dataset','modelConfig','concurrency','numPrompts'][i])),'load params missing')
  assert(document.querySelector('form')!.textContent!.includes('预计新增覆盖 0 条'),'zero coverage not explicit')
  holdNext=true;await change('请求样本数','31');assert(release && button('核对评测任务').disabled,'started with stale load');await change('请求样本数','32');await ready();release!();await wait()
  mode='legacy';button('刷新').click();await until(()=>document.querySelector('form')?.textContent?.includes('后端未提供性能用例映射'),'legacy fallback missing');assert(!document.querySelector('form')!.textContent!.includes('PERF-FIXED'),'old preview retained')
  mode='broken';button('刷新').click();await until(()=>button('核对评测任务').disabled && document.body.textContent?.includes('预览格式无效'),'invalid mapping accepted')
  mode='current';button('刷新').click();await ready()
  button('核对评测任务').click();await wait();const textvqaModal=document.querySelector('dialog')!;assert(textvqaModal.open && ['TextVQA','每次请求携带 1 张图片','样本上限 32','并发 2','样本 32','预计新增覆盖 0 条','PERF-FIXED','不支持固定输入长度'].every(s=>textvqaModal.textContent?.includes(s)),'TextVQA preview omitted image input or sample cap');button('取消').click();await wait()
  await change('数据集','aime2024');await change('请求样本数','31');assert(button('核对评测任务').disabled,'AIME sample limit ignored');await change('请求样本数','30');await ready()
  button('核对评测任务').click();await wait();const modal=document.querySelector('dialog')!;assert(modal.open && !modal.textContent?.includes('test@ssh') && ['192.0.2.5:2222','glm5.3','性能评测','并发 2','样本 30','PERF-MATCH','数据集、并发及请求数符合已确认规则','PERF-FIXED'].every(s=>modal.textContent?.includes(s)),'confirmation omitted settings')
  version='catalog-b';button('刷新').click();await until(()=>button('确认并运行').disabled,'stale review not invalidated');button('取消').click();await wait();assert(!modal.open && !posts.length,'cancel submitted a run')
  button('精度测试').click();await ready();assert(field('数据集').value==='mmlu' && !document.querySelector('input[type=number]'),'accuracy state lost');assert(!Array.from((field('数据集') as HTMLSelectElement).options).some(o=>o.value==='textvqa'),'TextVQA leaked into accuracy');button('核对评测任务').click();await wait();assert(modal.textContent?.includes('精度评测') && !modal.textContent?.includes('独立性能计划'),'accuracy confirmation polluted');button('取消').click();await wait()
  button('性能测试').click();await ready();assert(field('数据集').value==='aime2024' && field('请求样本数').value==='30','performance selections lost');button('核对评测任务').click();await until(()=>document.querySelector('dialog')?.open && !button('确认并运行').disabled, 'review unavailable after switching back to performance');button('确认并运行').click();await until(()=>document.querySelector('article'),'missing report')
  assert(posts.length===1 && Object.entries({sessionId:'mock-session',confirmed:true,catalogVersion:'catalog-b',testType:'performance',concurrency:2,numPrompts:30,dataset:'aime2024',location:'ssh',target:'test@ssh',modelConfig:'winch_glm53_chat'}).every(([k,v])=>posts[0][k]===v),'incorrect POST payload')
  const report=document.querySelector('article')!.textContent!;assert(['成功请求数28','失败请求数2','并发数2','计划样本数30','请求吞吐','1.32 req/s','输出吞吐','120.15 token/s','首 token 延迟 P50','797.2 ms','首 token 延迟 P95','8475 ms','端到端延迟 P50','1750.8 ms','端到端延迟 P95','9776.6 ms','已覆盖 1 条','PERF-MATCH','指标证据已核验'].every(s=>report.includes(s)) && !report.includes('准确率'),'incorrect performance evidence')
  const perfRows=Array.from(document.querySelectorAll('[aria-label="性能实测指标"] dt')).map(el=>el.textContent??'');assert(perfRows.slice(0,6).every((text,i)=>text.startsWith(['请求吞吐','输出吞吐','首 token 延迟 P50','首 token 延迟 P95','端到端延迟 P50','端到端延迟 P95'][i])),'performance metrics not ordered by throughput then latency')
  button('长稳测试').click();await wait();assert(!document.querySelector('form') && !document.querySelector('article'),'performance leaked into stability')
}
scenario().then(()=>document.title='UI PASS',e=>{document.title=`UI FAIL: ${e.message}`})
