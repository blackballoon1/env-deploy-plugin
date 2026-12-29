import {SuiteReport} from '../../packages/testing/src/client/SuiteReport'
import {suiteLoad,schedule} from '../../packages/testing/dsh/domain/evalscope-suite.js'
let suiteAvailable=true
import { createRoot } from 'react-dom/client'
import {contextDraft,type DraftContext} from '../../packages/testing/src/client/dialogue-templates'
import { DraftLaunch } from '../../packages/testing/src/client/DraftLaunch'
import { TestingPanel } from '../../packages/testing/src/client/TestingPanel'
import {TestMachines} from '../../packages/testing/src/client/TestMachines'

// This fixture never reaches a backend: all fetches must match the mock route.
let missingTraining=true,removedModel=false
const batches:any[]=[],batchRuns:any[]=[]
const runs:any[] = [], posts:any[] = [], gets:URLSearchParams[] = []
let version = 'catalog-a', mode:'current'|'legacy'|'broken'='current'
let release:(()=>void)|undefined, holdNext=false, badRampBudget=false, allowRamp=false
let management=false,record:any,staged:any
let mockSoak=false
let stoppedSoak=''
const fixedRule={performanceMode:'fixed_prefix',scenario:'multi',concurrency:4,inputTokens:4096,outputTokens:128,numPrompts:12,multiPrefixes:3,metrics:['ttftMeanMs','outputTokensPerSecond']}
const managedCases=[{id:'REL-1',title:'服务恢复时间',module:'客户可靠性',schema:'poc-v2',kind:'reliability',steps:'检查服务是否恢复'},{id:'PERF-2',title:'长文本缓存',module:'缓存测试',schema:'poc-v2',kind:'performance',performanceRule:fixedRule},{id:'ACC-8',title:'精度验收',module:'精度',kind:'accuracy',dataset:'gsm8k',scope:'full',threshold:95}]
const match={id:'PERF-MATCH',title:'自然长度吞吐',reason:'数据集、并发及请求数符合已确认规则'}
const rule={dataset:'aime2024',inputLength:'natural',concurrency:2,numPrompts:30,modelConfig:'winch_glm53_chat',metrics:['ttft_p95','request_throughput'],thresholds:[{metric:'ttft_p95',op:'<=',value:80}]}
const mismatch={id:'PERF-FIXED',title:'固定长度',reason:'不支持固定输入长度'}
window.fetch = async (url, init) => {
  const route = new URL(String(url), 'https://invalid.local/')
  if(route.pathname==='/write-token')return Response.json({writeToken:'mock'})
  if(route.pathname==='/test-machines'){
    const {operation}=JSON.parse(String(init?.body))
    if(mockSoak&&operation.action==='stop'&&operation.confirmed){
      stoppedSoak=operation.id
      return Response.json({id:operation.id,status:'stopping'})
    }
    assert(operation.action==='status','unexpected real load')
    if(!mockSoak)return Response.json({jobs:[],history:{}})
    const job={id:'soak-1',created:1000,ended:31000,completed:512,failed:0,alerts:[],alertCount:0,status:'completed',
      config:{model:'demo-soak',load:{target:'test@ssh'},parallel:512,number:1000000,nodes:[{role:'P',target:'test@ssh'},{role:'D',target:'ssh-opaque',hostname:'10.0.0.9'}]}}
    const points=[1000,31000].map(at=>({at,alerts:[],cpu:40,ram:55,health:100,ttft:5,tpot:1,qps:3,devices:[{id:0,hbm:65,utilization:80}]}))
    const jobs=[512,256].map((parallel,i)=>({...job,id:'soak-'+(i+1),parallel,model:'demo-soak',seconds:3600,output:1024,file:'sample.jsonl',
      ...(i?{created:Date.parse('2099-01-01'),status:stoppedSoak?'stopping':'running',alertCount:1}:{})}))
    if(operation.listOnly)return Response.json({jobs})
    const selected=jobs.find(j=>j.id===operation.id)??jobs[0]
    return Response.json({job:{...selected,config:{...selected.config,parallel:selected.parallel}},jobs,history:{'服务':points,'P · test@ssh':points,'D · ssh-opaque':points}})
  }
  if (route.pathname !== '/evaluations') throw Error(`Unexpected fetch: ${url}`)
  if (init?.method === 'POST') {
    if(route.searchParams.get('action')==='preview'){
      const importInfo={row:2,labels:['子系统','验收说明','备注'],columns:[-1,-1,-1,-1,-1,-1,-1]}
      const mapping=route.searchParams.get('mapping')
      if(!mapping)return Response.json({importInfo,error:'请选择对应列'},{status:422})
      assert(mapping==='2,0,1,-1,-1,-1,-1,-1','mapping positions lost')
      return Response.json({name:'客户表.xlsx',version:'xlsx-mapped',source:'uploaded',cases:managedCases,importInfo:{...importInfo,columns:[0,1,-1,-1,-1,-1,-1]}})
    }
    const body = JSON.parse(String(init.body))
    if(body.action==='inspect_environment'&&body.serviceUrl)return Response.json({executes:false,models:['/models']})
    if(body.action==='inspect_environment'&&body.directModel)return Response.json({executes:false,engines:[{engine:'evalscope',next:[]}]})
    if(body.action==='inspect_environment')return Response.json({...body,executes:false,checkedAt:new Date().toISOString(),engines:[{engine:'aisbench',label:'AISBench',modes:['accuracy'],next:[],datasets:[
      {id:'gsm8k',expectedSamples:1319,accuracyData:'verified',train:missingTraining?'missing':'verified',template:true},
      {id:'textvqa',data:missingTraining?'missing':'present',template:true,parts:[{name:'train_images',state:missingTraining?'missing':'present'}]}
    ]}]})
    if(body.engine==='evalscope'&&body.action==='plan'){
      if(body.dataset==='evalscope_suite')return Response.json({...body,executes:false,planId:'suite',performance:suiteLoad(body.suite),note:'测试套件预览'})
      assert(body.dataset==='evalscope_aime2024','wrong EvalScope dataset')
      return Response.json({...body,executes:false,planId:'evalscope-preview',performance:body,note:'AIME 2024 题面预览'})
    }
    posts.push(body)
    if(body.action==='record_case'){record=body.record;return Response.json({ok:true})}
    if(body.action==='case_history')return Response.json({history:record?[{...record,at:'2026-01-01T00:00:00Z'}]:[]})
    if(body.action==='rule_preview'){staged={name:'规则草稿',version:'rules-b',source:'uploaded',cases:managedCases.map(c=>c.id===body.caseId?{...c,performanceRule:body.performanceRule}:c)};return Response.json(staged)}
    if(body.performanceMode==='fixed_prefix') {
      const levels=body.ramp?[1,2,4,body.concurrency]:[body.concurrency]
      if(body.action==='plan') return Response.json({executes:false,planId:'mock-plan',catalogVersion:version,levels,performancePlan:{matched:[{id:'PERF-2',title:'长文本缓存',reason:'指定负载匹配'}],unmatched:[mismatch]},formalRequests:(badRampBudget?1:levels.length)*3*body.numPrompts,warmupRequests:levels.length*(1+body.multiPrefixes)})
      if(body.action!=='start'||body.confirmed!==true||body.planId!=='mock-plan'||body.dataset) throw Error('invalid fixed-prefix confirmation')
      const groups=['none','single','multi'].map((scenario,i)=>({scenario,prefixCount:[0,1,body.multiPrefixes][i],successful:body.numPrompts,failed:0,cacheHitRate:null,ttftMeanMs:10,tpotMeanMs:5}))
      const result=body.ramp?{rampResult:{levels:[{concurrency:1,passed:true,groups},{concurrency:2,passed:false,groups:groups.map(g=>({...g,ttftMeanMs:g.scenario==='multi'?1550:10}))}],highestPassingConcurrency:1,highestPassingByScenario:{none:2,single:2,multi:1},stopReason:'sla_exceeded'}}:{fixedPrefixResult:{groups}}
      const run={...body,runId:body.ramp?'ramp-1':'fixed-1',status:'completed',performance:{...body,mode:'fixed_prefix'},...result,metrics:[]};runs.unshift(run);return Response.json({run})
    }
    const run = { ...body, runId:'perf-1', status:'completed', performance:{concurrency:body.concurrency,numPrompts:body.numPrompts},performanceEvidence:{successful:28,failed:2},caseCoverage:{name:'mock',catalogVersion:body.catalogVersion,planned:1,covered:1,cases:[{...match,status:'measured',reason:'指标证据已核验',metrics:[{metric:'ttft_p95',value:75,unit:'ms'}]}]},metrics:[{metric:'e2e_p95',value:9776.6,unit:'ms',source:'mock',dataset:'aime2024'},{metric:'request_throughput',value:1.32,unit:'req/s',source:'mock',dataset:'aime2024'},{metric:'ttft_p95',value:8475,unit:'ms',source:'mock',dataset:'aime2024'},{metric:'output_throughput',value:120.15,unit:'token/s',source:'mock',dataset:'aime2024'},{metric:'ttft_p50',value:797.2,unit:'ms',source:'mock',dataset:'aime2024'},{metric:'e2e_p50',value:1750.8,unit:'ms',source:'mock',dataset:'aime2024'}] }
    runs.unshift(run); return Response.json({run})
  }
  const q=route.searchParams;gets.push(q)
  const perfPlan = mode==='legacy' || !q.has('concurrency') ? {} : {performancePlan:mode==='broken' ? {unmatched:[]} : {matched:q.get('dataset')==='aime2024'&&q.get('numPrompts')==='30'?[match]:[],unmatched:[mismatch]}}
  if(holdNext && q.has('concurrency')) {holdNext=false;await new Promise<void>(r=>{release=r})}
  if(management){
    const coverage={modelConfig:q.get('modelConfig'),catalogVersion:version,total:3,applicable:3,automaticSupported:2,automaticCovered:0,covered:record?1:0,passed:record?1:0,failed:0,measured:0,excluded:0,coveredIds:record?['REL-1']:[],rows:managedCases.map(c=>({id:c.id,state:record&&c.id==='REL-1'?'completed':'pending',capability:c.kind==='reliability'?'unsupported':'supported',method:record&&c.id==='REL-1'?'manual':null,verdict:record&&c.id==='REL-1'?'passed':null}))}
    return Response.json({batches,batchRuns,runs,coverage,modelConfigs:removedModel?['winch_glm53_chat']:['m1','winch_glm53_chat'],modelServices:[{name:'winch_glm53_chat',modelId:'glm5.3'}],datasets:['gsm8k','mmlu'],performance:{fixedPrefix:true,fixedPrefixRamp:true,datasets:['gsm8k'],maxConcurrency:64,maxSamples:{gsm8k:1319}},localAvailable:true,sshTargets:[{target:'test@ssh',hostname:'192.0.2.5',port:2222}],catalog:{name:'客户清单',source:'uploaded',version,cases:managedCases},pendingCatalog:staged,plan:[managedCases[2]]})
  }
  return Response.json({...perfPlan,batches,batchRuns,runs,engines:{evalscope:{configured:true,...(suiteAvailable&&{suiteDataset:'evalscope_suite'})}},modelConfigs:removedModel?['winch_glm53_chat']:['m1','winch_glm53_chat'],modelServices:[{name:'winch_glm53_chat',modelId:'glm5.3'}],datasets:['gsm8k','mmlu'],performance:{fixedPrefix:true,fixedPrefixRamp:allowRamp,datasets:['gsm8k','aime2024','textvqa'],maxConcurrency:64,maxSamples:{gsm8k:1319,aime2024:30,textvqa:32}},localAvailable:true,sshTargets:[{target:'test@ssh',hostname:'192.0.2.5',port:2222}],catalog:{name:'mock',source:'builtin',version,cases:[{...match,kind:'performance',performanceRule:rule},{...mismatch,kind:'performance'},{id:'PERF-001',kind:'performance',title:'示例'}]},pendingCatalog:{name:'candidate',version:'new-rule',source:'uploaded',cases:[{...match,kind:'performance',performanceRule:rule}]},plan:route.searchParams.has('testType') ? [] : [{id:'ACC-TEST'}]})
}
const wait = (ms=50)=>new Promise(resolve=>setTimeout(resolve,ms))
function assert(condition:unknown,msg:string){if(!condition)throw Error(msg)}
async function until(check:()=>unknown,msg:string){for(let i=0;i<80;i++){if(check())return;await wait()}throw Error(msg)}
const button=(text:string)=>Array.from(document.querySelectorAll<HTMLButtonElement>('button:not(dialog:not([open]) button)')).find(b=>b.getAttribute('aria-label')===text||b.textContent===text)!
const field=(label:string)=>Array.from(document.querySelectorAll('label')).find(l=>l.textContent?.startsWith(label))!.querySelector<HTMLInputElement|HTMLSelectElement>('input,select')!
async function change(label:string,value:string){const el=field(label);Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value')!.set!.call(el,value);el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));await wait()}
const ready=async()=>{await wait();return until(()=>button('预览测试计划') && !button('预览测试计划').disabled,'form did not become ready')}
let draftContext:DraftContext={}
async function submittedReport(id:string){
  await until(()=>document.querySelector('.tc')?.textContent?.includes(id)&&button('报告'),'submission did not reach task center '+id)
  button('报告').click()
  await until(()=>document.querySelector('#report-detail article'),'report did not open '+id)
  assert(button('测试报告').getAttribute('aria-pressed')==='true'&&!document.querySelector('.execution-target'),'report opened execution form')
}
function fold(title:string){
  const panel=Array.from(document.querySelectorAll<HTMLDetailsElement>('details.execution-details')).find(d=>d.querySelector('summary')?.textContent?.includes(title))
  if(!panel)throw Error('missing fold '+title)
  return panel
}
async function scenario(){
  createRoot(document.querySelector('#root')!).render(<><DraftLaunch choices={[{title:'测性能',text:'草稿 A'},{title:'测精度',text:'草稿 B'}]} sessionId="mock-session" hint="已带入 glm5.3 · 192.0.2.9:22"/><DraftLaunch choices={[{title:'测试不可用宿主',text:'独立浏览草稿'}]} sessionId="mock-session"/><TestingPanel onContext={(_,context)=>{draftContext=context}} sessionId="mock-session" machines={[{target:"test@ssh",address:"192.0.2.5",port:2222}]}/></>)
  await until(()=>button('测性能'),'template chips missing');assert(document.body.textContent?.includes('已带入 glm5.3 · 192.0.2.9:22')===false,'hint shown before preview');button('测性能').click();await wait();const preview=document.querySelector<HTMLTextAreaElement>('textarea[aria-label],.draft-preview textarea')!;assert(preview?.value==='草稿 A','template preview missing');(document.querySelector('.draft-preview textarea') as HTMLTextAreaElement).value='修改后的草稿';document.querySelector('.draft-preview textarea')!.dispatchEvent(new Event('input',{bubbles:true}));await wait();assert(document.body.textContent?.includes('只填入草稿'),'preview actions missing')
  await until(()=>button('测试不可用宿主'),'draft action missing');button('测试不可用宿主').click();await until(()=>document.querySelector<HTMLTextAreaElement>('textarea[aria-label="可复制的对话草稿"]')?.value==='独立浏览草稿','draft not available for copy');assert(!posts.length,'draft launched a run')
  assert(button('测试总览')?.getAttribute('aria-pressed')==='true','overview not selected')
  button('测试执行').click();await wait()
  assert(button('预览测试计划').disabled&&!field('待测模型服务').value,'implicitly selected first model')
  button('测试总览').click();await wait()
  const scope=document.querySelector<HTMLSelectElement>('[aria-label=统计范围]')!
  scope.value='m1';scope.dispatchEvent(new Event('change',{bubbles:true}));await wait()
  button('测试执行').click();await ready()
  assert(field('待测模型服务').value==='m1','overview selection lost')
  button('检查评测环境').click();await until(()=>button('重新检查评测环境'),'inspection unavailable');assert(!document.querySelector('#environment-fields')?.hasAttribute('hidden')&&document.querySelector('.environment-summary')?.textContent?.includes('待核对'),'environment warnings hidden')
  const inspection=document.querySelector('.environment-list')?.textContent
  assert(inspection?.includes('锁定测试集规模 1319 题')&&inspection.includes('缺失或不符 1 项')&&inspection.includes('train_images · 抽查 · 缺失'),'dataset details missing')
  button('批量测试 · 多选数据集').click();await wait()
  const rules=fold('成绩与快捷选择规则')
  assert(!rules.open&&!rules.querySelector('p')?.checkVisibility(),'accuracy rules not collapsed')
  rules.querySelector('summary')!.click()
  assert(rules.open&&rules.querySelector('p')?.checkVisibility(),'cannot open accuracy rules')
  assert(document.querySelector('.accuracy-batch')?.textContent?.includes('题集摘要匹配 · 训练集缺失'),'inspection not bound to dataset')
  await change('待测模型服务','winch_glm53_chat')
  assert(!document.querySelector('.accuracy-batch')?.textContent?.includes('题集摘要匹配'),'stale inspection after scope change')
  await change('待测模型服务','m1')
  missingTraining=false
  button('检查评测环境').click()
  await until(()=>document.querySelector('#environment-fields')?.hasAttribute('hidden'),'clean inspection did not collapse')
  button('切回单项测试').click();await ready()
  button('预览测试计划').click();await wait()
  removedModel=true;button('刷新').click()
  await until(()=>button('确认执行')?.disabled&&document.body.textContent?.includes('原模型配置已失效'),'removed model retained approval')
  button('取消').click();await wait()
  assert(!field('待测模型服务').value&&button('预览测试计划').disabled,'silently switched to sole remaining model')
  removedModel=false;button('刷新').click();await ready()
  button('任务中心').click();await until(()=>document.body.textContent?.includes('本会话运行记录'),'tasks not accessible')
  assert(!posts.length,'navigation must not start a check or run')
  button('用例管理').click()
  await until(()=>document.querySelector('.case-table tbody button'),'missing case summary')
  assert(!document.querySelector('.case-inspector'),'case details must start collapsed')
  document.querySelector<HTMLElement>('.case-table tbody button')!.click();await wait()
  assert(document.querySelector<HTMLElement>('.case-inspector')?.innerText?.includes('已有匹配规则'),'expanded rule missing')
  button('下一条').click();await wait();assert(document.querySelector('.case-inspector')!.textContent!.includes('不自动关联'),'missing unmapped capability')
  button('下一条').click();await wait();document.querySelector<HTMLButtonElement>('.poc-manager-body>button')!.click();await wait()
  document.querySelector<HTMLButtonElement>('.poc-draft-panel tbody button')!.click();await wait();const pending=document.querySelector('.poc-draft-panel .case-inspector')?.textContent;
  assert(['待确认规则','自然输入长度','并发 2','30 个请求','模型配置：winch_glm53_chat','ttft_p95 (ms)','request_throughput (req/s)','ttft_p95 <= 80 ms'].every(v=>pending?.includes(v)),'pending rule incomplete');button('收起预览').click();await wait();assert(document.querySelector('.case-active .case-inspector')!.textContent!.includes('要求固定输入长度'),'fixed-length limitation missing');button('测试执行').click();await ready();await change('数据集','mmlu');await ready()
  button('性能测试').click();await wait()
  assert(button('识别模型')&&!document.querySelector('#environment-fields'),'expected direct service form')
  await change('服务地址','http://10.1.2.3:8000')
  button('识别模型').click();await ready()
  assert(field('模型 ID').value==='/models','did not preserve served model ID')
  assert(gets.at(-1)?.get('testType')==='performance','performance GET missing testType')
  button('批量性能与混合队列').click();await wait()
  const matrix=document.querySelector<HTMLElement>('.load-matrix')!
  button('短长文对照').click();await wait();await change('前置精度','gsm8k')
  assert(matrix.querySelectorAll('ol li').length===5&&button('预览测试计划')&&!posts.length,'mixed template did not expand without traffic')
  button('返回单项性能测试').click();await wait()
  await change('服务地址','http://10.1.2.3:8000/v1')
  await change('模型 ID','/models');await ready()
  const modeButton=(label:string)=>Array.from(document.querySelectorAll<HTMLButtonElement>('.perf-mode-card')).find(b=>b.textContent?.includes(label))!
  assert(modeButton('固定并发')?.getAttribute('aria-pressed')==='true','EvalScope should be default')
  await change('并发数','768')
  assert(!fold('SLA 判据').open&&!fold('高级设置').open,'optional settings expanded')
  assert(!button('预览测试计划').disabled&&document.body.textContent?.includes('各档每组正式请求 3072 条。最多 3840 次请求'),'768 concurrency preview budget')
  await change('并发数','4097')
  assert(button('预览测试计划').disabled,'invalid suite concurrency')
  modeButton('SLA 自动摸高').click();await wait()
  assert(field('TTFT 上限 ms').checkVisibility(),'mandatory SLA inputs hidden')
  assert(button('预览测试计划').disabled,'missing SLA')
  await change('TTFT 上限 ms','2000')
  button('预览测试计划').click()
  await until(()=>button('确认执行')&&document.body.textContent?.includes('测试套件预览'),'suite preview')
  await change('TTFT 上限 ms','1800')
  assert(!button('确认执行')&&!posts.length,'suite grant survived edit')
  suiteAvailable=false
  modeButton('真实数据集').click();await wait()
  await change('请求样本数','2');await ready()
  modeButton('EvalScope').click();await ready()
  await change('EvalScope 输入','evalscope_aime2024')
  button('预览测试计划').click()
  await until(()=>button('确认执行')&&document.body.textContent?.includes('AIME 2024 题面预览'),'real dataset plan missing')
  assert(!posts.length,'EvalScope preview submitted a run')
  await change('EvalScope 输入','evalscope_prompt')
  assert(!button('确认执行'),'EvalScope approval survived input change')
  modeButton('真实数据集').click();await ready()
  assert(Array.from((field('数据集') as HTMLSelectElement).options).map(o=>o.value).join()==='gsm8k,aime2024,textvqa','performance dataset selection')
  assert(!document.querySelector('form')!.textContent!.includes('ACC-TEST'),'accuracy plan leaked into performance')
  await change('评测端','ssh');await change('待测模型服务','winch_glm53_chat');await change('并发数','64');await change('请求样本数','1319');await ready()
  for (const [label,value] of [['请求样本数','1320'],['请求样本数','63'],['并发数','65'],['并发数','1.5'],['并发数','0']]){await change(label,value);assert(button('预览测试计划').disabled,`unexpectedly accepted ${label}=${value}`)}
  await change('并发数','2');await change('数据集','textvqa');await change('请求样本数','33');assert(button('预览测试计划').disabled,'TextVQA sample cap ignored');await change('请求样本数','32');await ready()
  const params=gets.at(-1)!;assert(['textvqa','winch_glm53_chat','2','32'].every((v,i)=>v===params.get(['dataset','modelConfig','concurrency','numPrompts'][i])),'load params missing')
  assert(document.querySelector('form')!.textContent!.includes('预计新增覆盖 0 条'),'zero coverage not explicit')
  holdNext=true;await change('请求样本数','31');assert(release && button('预览测试计划').disabled,'started with stale load');await change('请求样本数','32');await ready();release!();await wait()
  mode='legacy';button('刷新').click();await until(()=>document.querySelector('form')?.textContent?.includes('后端未提供性能用例映射'),'legacy fallback missing');assert(!document.querySelector('form')!.textContent!.includes('PERF-FIXED'),'old preview retained')
  mode='broken';button('刷新').click();await until(()=>button('预览测试计划').disabled && document.body.textContent?.includes('预览格式无效'),'invalid mapping accepted')
  mode='current';button('刷新').click();await ready()
  button('预览测试计划').click();await wait();const textvqaModal=document.querySelector('dialog')!;assert(textvqaModal.open && ['TextVQA','每次请求携带 1 张图片','样本上限 32','并发 2','样本 32','预计新增覆盖 0 条','PERF-FIXED','不支持固定输入长度'].every(s=>textvqaModal.textContent?.includes(s)),'TextVQA preview omitted image input or sample cap');button('取消').click();await wait()
  await change('数据集','aime2024');await change('请求样本数','31');assert(button('预览测试计划').disabled,'AIME sample limit ignored');await change('请求样本数','30');await ready()
  button('预览测试计划').click();await wait();const modal=document.querySelector('dialog')!;assert(modal.open && !modal.textContent?.includes('test@ssh') && ['192.0.2.5:2222','glm5.3','性能评测','并发 2','样本 30','PERF-MATCH','数据集、并发及请求数符合已确认规则','PERF-FIXED'].every(s=>modal.textContent?.includes(s)),'confirmation omitted settings')
  version='catalog-b';button('刷新').click();await until(()=>button('确认执行').disabled,'stale review not invalidated');button('取消').click();await wait();assert(!modal.open && !posts.length,'cancel submitted a run')
  button('精度测试').click();await ready();assert(field('数据集').value==='mmlu' && !document.querySelector('input[type=number]'),'accuracy state lost');assert(!Array.from((field('数据集') as HTMLSelectElement).options).some(o=>o.value==='textvqa'),'TextVQA leaked into accuracy');button('预览测试计划').click();await wait();assert(modal.textContent?.includes('精度评测') && !modal.textContent?.includes('独立性能计划'),'accuracy confirmation polluted');button('取消').click();await wait()
  button('性能测试').click();await ready();assert(field('数据集').value==='aime2024' && field('请求样本数').value==='30','performance selections lost');button('预览测试计划').click();await until(()=>document.querySelector('dialog')?.open && !button('确认执行').disabled, 'review unavailable after switching back to performance');button('确认执行').click();await submittedReport('perf-1')
  assert(posts.length===1 && Object.entries({sessionId:'mock-session',confirmed:true,catalogVersion:'catalog-b',testType:'performance',concurrency:2,numPrompts:30,dataset:'aime2024',location:'ssh',target:'test@ssh',modelConfig:'winch_glm53_chat'}).every(([k,v])=>posts[0][k]===v),'incorrect POST payload')
  const report=document.querySelector('article')!.textContent!;assert(['成功请求数28','失败请求数2','并发数2','计划样本数30','请求吞吐','1.32 req/s','输出吞吐','120.15 token/s','首 token 延迟 P50','797.2 ms','首 token 延迟 P95','8475 ms','端到端延迟 P50','1750.8 ms','端到端延迟 P95','9776.6 ms','已覆盖 1 条','PERF-MATCH','指标证据已核验'].every(s=>report.includes(s)) && !report.includes('准确率'),'incorrect performance evidence')
  const perfRows=Array.from(document.querySelectorAll('[aria-label="性能实测指标"] dt')).map(el=>el.textContent??'');assert(perfRows.slice(0,6).every((text,i)=>text.startsWith(['请求吞吐','输出吞吐','首 token 延迟 P50','首 token 延迟 P95','端到端延迟 P50','端到端延迟 P95'][i])),'performance metrics not ordered by throughput then latency')
  button('返回任务中心').click();await wait();button('新建测试').click();await ready()
  assert(button('真实数据集').getAttribute('aria-pressed')==='true','natural mode selection missing');button('定长上下文与前缀缓存').click();await wait();assert(button('定长上下文与前缀缓存').getAttribute('aria-pressed')==='true'&&button('真实数据集').getAttribute('aria-pressed')==='false','mode switch not announced');assert(document.querySelectorAll('.eval-form button[type=submit]').length===1&&document.querySelector('.prefix-load-form button[type=submit]')&&!button('确认执行'),'unreviewed fixed load enabled');button('预览测试计划').click();await until(()=>button('确认执行'),'fixed preview missing');await change('目标输出','512');assert(contextDraft('fixedPrefix',draftContext).includes('目标输出 512 token') && contextDraft('performance',draftContext).includes('AIME 2024 真实数据集'),'form edits did not reach independent performance drafts');assert(!button('确认执行'),'stale fixed preview retained');button('预览测试计划').click();await until(()=>button('确认执行'),'revised preview missing');button('确认执行').click();await submittedReport('fixed-1');await until(()=>document.querySelector('article table'),'fixed result missing');assert(posts.at(-1).outputTokens===512&&!('dataset' in posts.at(-1))&&document.querySelectorAll('article .suite-table thead th').length===8&&document.querySelector('article details table')!.textContent!.includes('未采集'),'fixed result / payload incorrect');
  button('测试执行').click();await wait()
  assert(!document.querySelector('.prefix-load-form input[type=checkbox]') && !('ramp' in posts.at(-1)) && !('slaTtftMs' in posts.at(-1)),'legacy host exposed ramp')
  allowRamp=true;button('刷新').click();await until(()=>document.querySelector('.prefix-load-form input[type=checkbox]'),'ramp toggle missing');field('SLA 并发爬升').click();await wait()
  assert(button('预览测试计划').disabled,'thresholds were invented');await change('每条输入','1024');await change('平均 TTFT','1000');await change('平均 TPOT','12.5');await change('爬升并发上限','6');assert(contextDraft('fixedPrefix',draftContext).includes('平均 TPOT ≤ 12.5 ms/token'),'draft did not mirror SLA')
  badRampBudget=true;button('预览测试计划').click();await until(()=>document.querySelector('.prefix-load-form [role=alert]'),'single-level budget accepted for ramp');assert(!button('确认执行'),'bad budget still enabled start');badRampBudget=false
  button('预览测试计划').click();await until(()=>button('确认执行'),'ramp preview unavailable');await change('平均 TTFT','750');assert(!button('确认执行'),'stale SLA confirmation retained');button('预览测试计划').click();await until(()=>button('确认执行'),'new ramp preview unavailable')
  const rampPreview=document.querySelector('.prefix-load-form [role=status]')!.textContent!;assert(['1 → 2 → 4 → 6','全程预算上限','192 条正式请求','36 条前缀预热','平均 TTFT ≤ 750 ms','零失败'].every(s=>rampPreview.includes(s)),'ramp confirmation did not account for all levels')
  button('确认执行').click();await submittedReport('ramp-1');await until(()=>document.querySelector('article')?.parentElement?.textContent?.includes('三组均通过的最高已测档位：1'),'ramp result unavailable');const rampReport=Array.from(document.querySelectorAll('article')).find(a=>a.textContent?.includes('三组均通过的最高已测档位'))!
  assert(['最高已测档位：2','首个违约档已测完','并发 1 · 通过','并发 2 · 违约','单前缀 2','多前缀 1'].every(s=>rampReport.textContent?.includes(s)) && rampReport.querySelectorAll('.suite-table table').length===2,'incomplete ramp evidence display');assert(posts.at(-1).ramp===true && posts.at(-1).concurrency===6 && posts.at(-1).slaTpotMs===12.5 && posts.at(-1).slaTtftMs===750 && posts.at(-1).numPrompts===16 && !('dataset' in posts.at(-1)),'ramp start payload invalid')
  button('测试执行').click();await wait();field('SLA 并发爬升').click();await wait();assert(!contextDraft('fixedPrefix',draftContext).includes('SLA'),'stale SLA in single-level draft');button('预览测试计划').click();await until(()=>button('确认执行'),'single-level mode lost');assert(!('slaTpotMs' in posts.at(-1))&&!('ramp' in posts.at(-1)),'single-level plan leaked SLA fields')
  button('检查评测环境').click()
  await until(()=>button('重新检查评测环境'),'missing planning inspection')
  management=true;const before=posts.length;button('用例管理').click();await until(()=>document.querySelector('.case-rates'),'case counters missing')
  await until(()=>document.body.textContent?.includes('环境核对 · 工具环境未核验'),'fixed workload lost inspection')
  const picker=document.querySelector<HTMLInputElement>('input[aria-label="导入清单"]')!
  const transfer=new DataTransfer()
  transfer.items.add(new File(['mock'],'客户表.xlsx'))
  picker.files=transfer.files;picker.dispatchEvent(new Event('change',{bubbles:true}))
  await until(()=>button('按所选列预览'),'mapping controls missing')
  assert(button('按所选列预览').disabled,'missing title allowed')
  await change('测试验证项（必填）','1')
  const moduleSelect=document.querySelector<HTMLSelectElement>('.poc-mapping select')!
  moduleSelect.value='1';moduleSelect.dispatchEvent(new Event('change',{bubbles:true}));await wait()
  assert(button('按所选列预览').disabled,'duplicate mapping allowed')
  moduleSelect.value='0';moduleSelect.dispatchEvent(new Event('change',{bubbles:true}));await wait()
  button('按所选列预览').click()
  await until(()=>button('调整列对应关系'),'mapped preview missing')
  assert(document.querySelector('.poc-mapping')?.textContent?.includes('C · 备注'),'unused column missing')
  button('调整列对应关系').click();await wait()
  assert(!button('确认启用此清单'),'activation exposed while editing')
  button('取消调整').click();await wait();button('收起预览').click();await wait()
  assert(document.querySelectorAll('.case-rates strong').length===4,'not four counters')
  const filter=async(name:string,value:string)=>{const el=document.querySelector(`[aria-label="${name}"]`)!;Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value')!.set!.call(el,value);el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));await wait()}
  assert((document.querySelector('[aria-label=统计范围]') as HTMLSelectElement).value==='winch_glm53_chat'&&gets.at(-1)?.get('modelConfig')==='winch_glm53_chat','execution selection lost')
  await filter('统计范围','');await until(()=>gets.at(-1)?.get('modelConfig')==='__project__','project scope unavailable')
  await filter('统计范围','winch_glm53_chat');await until(()=>document.querySelector('.case-rates')&&gets.at(-1)?.get('modelConfig')==='winch_glm53_chat','explicit scope not applied')
  assert(!document.body.textContent?.includes('环境快照 ·'),'stale plan inspection')
  await filter('搜索用例','恢复');assert(document.querySelectorAll('.case-table tbody tr').length===1,'search missing');await filter('搜索用例','');await filter('能力筛选','unsupported');assert(document.querySelectorAll('.case-table tbody tr').length===1,'filter missing');document.querySelector<HTMLElement>('.case-table tbody button')!.click();await wait();button('录入结果 / 状态').click();await wait();await change('验收结论','passed');await change('执行时间','2026-01-01T10:00');await change('经办人','陈工');await change('证据引用','报告 021');const note=document.querySelector('textarea[name=note]') as HTMLTextAreaElement;note.value='恢复正常';button('确认保存记录').click();await until(()=>document.querySelector('.case-badges')?.textContent?.includes('已完成'),'manual status missing');assert(posts.at(-1).action==='record_case'&&posts.at(-1).confirmed&&posts.at(-1).modelConfig==='winch_glm53_chat'&&record.executedAt.endsWith('Z')&&record.note==='恢复正常','manual record scope incorrect')
  button('历史与证据').click();await until(()=>document.querySelector('.case-inspector')?.textContent?.includes('报告 021'),'history evidence missing');button('返回列表').click();await wait();await filter('能力筛选','');await filter('搜索用例','PERF-2');document.querySelector<HTMLElement>('.case-table tbody button')!.click();await wait();button('配置规则').click();await wait();button('预览新规则').click();await until(()=>document.body.textContent?.includes('待启用：规则草稿'),'rule preview missing');assert(posts.at(-1).performanceRule.multiPrefixes===3&&posts.at(-1).performanceRule.scenario==='multi','rule preview lost fixed scenario');button('收起预览').click();await wait();button('带入测试参数').click();await until(()=>button('预览测试计划'),'fixed prefill unavailable');assert(field('每条输入').value==='4096'&&field('目标输出').value==='128'&&field('多前缀组').value==='3','prefill load incorrect');button('预览测试计划').click();await until(()=>document.querySelector('.prefix-load-form')?.textContent?.includes('指定负载匹配'),'fixed matches missing');button('返回原用例').click();await until(()=>document.querySelector('.case-inspector[data-case="PERF-2"]'),'original case missing after return');assert((document.querySelector('[aria-label=搜索用例]') as HTMLInputElement).value==='PERF-2','lost search');button('返回列表').click();await wait();await filter('用例模块','');await filter('搜索用例','ACC-8');document.querySelector<HTMLElement>('.case-table tbody button')!.click();await wait();button('带入测试参数').click();await ready();assert(field('数据集').value==='gsm8k','accuracy prefill missing');assert(posts.slice(before).every(p=>['plan','case_history','record_case','rule_preview'].includes(p.action)),'case management started traffic or activated draft')
  mockSoak=true
  button('长稳测试').click();await wait();assert(!document.querySelector('form') && !document.querySelector('article'),'performance leaked into stability')
  await until(()=>document.querySelectorAll('.rt-grid svg').length===8,'missing high load trends')
  assert(!fold('资源与服务趋势').open&&!fold('告警与磁盘保护').open,'optional soak sections expanded')
  fold('资源与服务趋势').querySelector('summary')!.click()
  await wait()
  assert(document.querySelector('.rt-grid svg')?.checkVisibility(),'soak charts hidden')
  const plots=[...document.querySelectorAll<SVGSVGElement>('.rt-grid svg')]
  for(const [i,plot] of plots.entries()){
    const labels=[...plot.querySelectorAll('.rt-axes text')].map(el=>el.textContent)
    assert(labels[0]===(i===1?'req/s':i>=6?'ms':'%')&&labels[1]==='0','missing metric unit or baseline')
    assert(labels.slice(6).length===3&&labels.slice(6).every(t=>/^\d\d:\d\d:\d\d$/.test(t!)),'time ticks missing')
    if(labels[0]==='%')assert(labels.slice(1,6).join(',')==='0,25,50,75,100','percent scale incorrect')
    plot.style.width='260px'
    const boxes=[...plot.querySelectorAll('.rt-axes text')].map(el=>el.getBoundingClientRect())
    assert(boxes.every((a,j)=>boxes.slice(j+1).every(b=>a.right<=b.left||b.right<=a.left||a.bottom<=b.top||b.bottom<=a.top)),'axis labels overlap')
    plot.style.removeProperty('width')
  }
  const nodeSelect=document.querySelector<HTMLSelectElement>('.resource-trends select[aria-label="节点"]')!
  assert([...nodeSelect.options].map(o=>o.text).join(',')==='全部节点,P 节点,D 节点,192.0.2.5,10.0.0.9','expected registered and saved IP addresses')
  nodeSelect.value='D';nodeSelect.dispatchEvent(new Event('change',{bubbles:true}));await wait()
  const trendText=document.querySelector('.rt-grid')!.textContent!
  assert(trendText.includes('10.0.0.9 #0')&&!trendText.includes('192.0.2.5')&&!trendText.includes('ssh-opaque'),'D node legend or filtering incorrect')
  assert(button('预览长稳计划')&&document.body.textContent?.includes('HBM 显存使用率'),'missing load setup')
  {
    const original=HTMLAnchorElement.prototype.click
    let file='',content=''
    HTMLAnchorElement.prototype.click=function(){
      file=this.download
      void fetchBlob(this.href).then(text=>{content=text})
    }
    async function fetchBlob(url:string){
      const request=new XMLHttpRequest()
      return new Promise<string>(resolve=>{
        request.open('GET',url)
        request.responseType='arraybuffer'
        request.onload=()=>resolve(new TextDecoder().decode(request.response))
        request.send()
      })
    }
    try{
      button('导出长稳 Excel 报告').click()
      await until(()=>content.startsWith('PK'),'missing soak workbook')
      assert(file.endsWith('.xlsx')&&content.includes('xl/charts/chart3.xml')&&content.includes('100.00%'),'missing soak performance')
      assert(['demo-soak','P 节点 1','D 节点 2','HBM'].every(s=>content.includes(s)),'missing nodes after filtering')
      assert(!content.includes('10.0.0.9')&&!content.includes('ssh-opaque')&&!content.includes('test@ssh'),'leaked node identity')
    }finally{HTMLAnchorElement.prototype.click=original}
  }
  for(const page of ['任务中心','测试报告']){
    button(page).click()
    const tasks=page==='任务中心'
    const items=()=>Array.from(document.querySelectorAll(tasks?'.tc-row':'.rc-item'))
    await until(()=>items().length>2&&items()[0].textContent?.includes('#soak-2'),page+' soak not sorted with existing runs')
    assert(!document.querySelector('.rt-grid,.soak-list'),'unexpected separate soak panel')
    if(tasks){
      assert(Number(document.querySelector('.tc-counts strong')!.textContent)===items().length,'task total excludes soak')
      await filter('测试类型','soak')
      assert(items().length===2,'soak type filter')
      await filter('任务模型','demo-soak')
      await filter('任务状态','attention')
      assert(items().length===1&&items()[0].textContent?.includes('#soak-2'),'soak alert not counted')
      await filter('任务状态','running')
      await filter('搜索任务','256')
    }else{
      assert(Number(document.querySelector('.rc-stats b')!.textContent)===items().length,'report total excludes soak')
      await filter('测试场景','高并发打流')
      assert(items().length===2&&button('导出脱敏 JSON').disabled&&!button('Excel 报告'),'soak entered regular exports')
      await filter('执行状态','执行中')
      await filter('搜索运行记录','256')
    }
    assert(items().length===1&&items()[0].textContent?.includes('#soak-2'),'wrong soak task filter')
    items()[0].querySelector<HTMLButtonElement>(tasks?'.tc-actions button':'button')!.click()
    await until(()=>document.querySelector('dialog.soak-detail[open]')?.textContent?.includes('#soak-2')&&button('导出长稳 Excel 报告')&&button('停止打流'),'wrong soak detail')
    const original=HTMLAnchorElement.prototype.click
    let downloaded=false
    HTMLAnchorElement.prototype.click=function(){downloaded=this.download.endsWith('.xlsx')}
    try{
      button('导出长稳 Excel 报告').click()
      await until(()=>downloaded,'selected task export failed')
    }finally{HTMLAnchorElement.prototype.click=original}
    if(!tasks){
      const confirm=window.confirm
      try{
        window.confirm=()=>true
        button('停止打流').click()
        await until(()=>stoppedSoak==='soak-2'&&document.querySelector('.soak-detail')?.textContent?.includes('等待停流回执'),'stop targeted the wrong job')
      }finally{window.confirm=confirm}
    }
    document.querySelector<HTMLButtonElement>('.soak-detail header button')!.click()
    await until(()=>!document.querySelector('.soak-detail')&&items().length===(tasks?1:0),'soak filter lost or stopped job still running')
    if(!tasks){
      assert(document.querySelector<HTMLSelectElement>('[aria-label="执行状态"]')?.value==='执行中','empty filter incorrectly displays all')
      await filter('执行状态','停止中')
      assert(items().length===1&&items()[0].textContent?.includes('#soak-2'),'stopping report missing')
    }
  }
  mockSoak=false
  stoppedSoak=''
  button('测试执行').click();await wait()
  button('长稳测试').click();await wait()
  button('低频巡检').click();await wait()
  assert(button('预览测试计划')&&document.body.textContent?.includes('最多 60 次请求'),'stability estimate missing')
  const windowPanel=fold('统计窗口')
  assert(!windowPanel.open&&field('运行时长').checkVisibility(),'stability fields incorrectly folded')
  windowPanel.querySelector('summary')!.click()
  await change('统计窗口','120')
  windowPanel.querySelector('summary')!.click()
  assert(!windowPanel.open&&field('统计窗口').value==='120'&&windowPanel.querySelector('summary')?.textContent?.includes('120'),'lost stability window')
  await change('运行时长','60')
  await until(()=>windowPanel.open&&button('预览测试计划').disabled,'invalid window did not reopen')
  await change('运行时长','600')
  fold('本会话记录').querySelector('summary')!.click()
  const count=posts.length
  runs.unshift({runId:'stable',sessionId:'mock-session',modelConfig:'m1',testType:'stability',status:'completed',createdAt:'2026-02-01T00:00:00Z',stabilityResult:{durationSeconds:10,intervalSeconds:5,windowSeconds:10,maxConsecutiveErrors:2,completed:2,failed:1,elapsedMs:10000,trendPct:null,errorRate:50,stopReason:'duration',errors:{http:1},windows:[{index:0,completed:2,failed:1,meanMs:100,p95Ms:100}]}})
  button('刷新').click();await until(()=>document.querySelector('.poc-run-list button'),'recent stability task missing');document.querySelector<HTMLButtonElement>('.poc-run-list button')!.click();await until(()=>document.querySelector('article')?.textContent?.includes('HTTP 错误：1 次'),'missing stability details')
  button('测试报告').click();await until(()=>document.querySelector('[aria-label="长稳窗口报告"]')&&button('Word 报告')&&button('PDF 报告')&&button('脱敏证据包'),'delivery controls missing')
  assert(posts.length===count,'review or delivery issued a request')
  runs.unshift({runId:'live',modelConfig:'m1',testType:'stability',status:'running',phase:'evaluating',createdAt:new Date().toISOString(),stability:{durationSeconds:60},progress:{completed:3,failed:1,elapsedMs:12500},logs:['长稳预检完成']})
  button('任务中心').click();await wait();button('刷新').click()
  await until(()=>document.querySelector('.tc-row .tc-actions button')&&document.querySelector('.tc-row')?.textContent?.includes('执行中'),'running task unavailable')
  document.querySelector<HTMLButtonElement>('.tc-row .tc-actions button')!.click()
  const drawer=()=>document.querySelector('.tc-drawer')?.textContent??''
  await until(()=>drawer().includes('已尝试 3 次，失败 1 次')&&drawer().includes('约 48 秒')&&drawer().includes('长稳预检完成'),'progress or logs missing')
  runs[0].status='stopping'
  button('刷新').click()
  await until(()=>drawer().includes('等待当前在途请求')&&!drawer().includes('约 48 秒'),'stale ETA while stopping')
  button('关闭详情').click();await wait()
  for(const correct of [15,18]){
    const source='outputs/score.json'
    runs.unshift({runId:'score-'+correct,modelId:'demo',modelVersion:'v1',quantization:'W8A8',sessionId:'mock-session',modelConfig:'m1',testType:'accuracy',status:'completed',exitCode:0,location:'local',dataset:'aime2024',createdAt:`2026-04-${correct}T00:00:00Z`,
      evidence:{expected:30,valid:30,correct,incorrectIds:Array.from({length:30-correct},(_,i)=>i),source,splitSha256:'9caf1c9710b8f7c32fe4718c6d5759ad56fdc77c56ccb055ee4bffe87978f507'},
      metrics:[{metric:'accuracy',unit:'%',value:correct*100/30,dataset:'aime2024',source}]})
  }
  runs.push({...runs[1],runId:'reference',quantization:'BF16'})
  button('刷新').click();await until(()=>document.querySelector('.tc-list')?.textContent?.includes('AIME2024'),'missing comparison runs')
  button('测试报告').click()
  await until(()=>document.querySelector('.rc-comparison')?.textContent?.includes('+10 个百分点'),'initial baseline incorrect')
  assert(!document.querySelector('.rc-comparison')!.checkVisibility(),'comparison hides the list')
  button('查看对比').click();await wait()
  assert(document.querySelector('.rc-comparison')!.checkVisibility(),'selected comparison did not open')
  assert(document.querySelector('.rc-comparison')?.textContent?.includes('转为答对 3'),'missing question-level comparison')
  await change('基准轮','score-18')
  assert(document.querySelector('.rc-comparison')?.textContent?.includes('-10 个百分点'),'baseline change ignored')
  await change('多模型 / 配置横向对比','reference')
  const comparison=document.querySelector('.rc-comparison')!.textContent!
  assert(comparison.includes('BF16')&&comparison.includes('W8A8')&&comparison.includes('选中轮相对对照模型')&&comparison.includes('+10 个百分点'),'quantization comparison missing or reversed')
  const group={batchId:'group-one',location:'local',modelConfig:'m1',status:'completed',createdAt:runs[0].createdAt,catalogVersion:version,
    items:[{dataset:'aime2024',runId:'score-18',status:'completed'},{dataset:'aime2024',runId:'score-15',status:'completed'}]}
  batches.push(group)
  batchRuns.push(...runs.slice(0,2).map(r=>({...r,batchId:group.batchId})))
  button('任务中心').click();await wait();button('刷新').click()
  await until(()=>button('汇总报告'),'missing parent task')
  assert(document.querySelectorAll('.tc-row').length===runs.length-1,'children duplicated in session')
  assert(document.querySelector('.tc-list')?.textContent?.includes('#group-on'),'missing batch code')
  button('测试报告').click();await wait()
  await change('搜索运行记录','#group-on')
  assert(document.querySelectorAll('.rc-item').length===2,'batch search mixed unrelated runs')
  button('任务中心').click();await until(()=>button('汇总报告'),'missing batch after report search')
  button('汇总报告').click()
  await until(()=>document.body.textContent?.includes('已核验 2/2')&&button('Excel 报告'),'missing grouped results')
  const originalClick=HTMLAnchorElement.prototype.click
  let download=''
  HTMLAnchorElement.prototype.click=function(){download=this.download}
  try{
    button('模型上架验收报告（HTML）').click()
    await until(()=>download==='demo-模型上架验收测试报告v1.0.html','wrong exported model or missing acceptance report')
  }finally{HTMLAnchorElement.prototype.click=originalClick}
  assert(gets.some(q=>q.get('reportBatch')==='group-one'),'batch not requested')
  button('查看子任务').click();await until(()=>button('返回汇总报告'),'child unavailable')
  button('返回汇总报告').click();await until(()=>button('查看子任务'),'lost parent scope')
  const items=[64,128].map((c,i)=>({dataset:'evalscope_suite',status:i?'queued':'running',runId:i?undefined:'child-64',
    load:{engine:'evalscope',testType:'performance',dataset:'evalscope_suite',suite:{strategy:'fixed',source:'gsm8k',scenario:'none',levels:[c],lengths:[512],weights:[100],output:20,exact:true,thinking:false}}}))
  batches.push({...group,batchId:'scenario',mode:'evalscope',scenarioIndex:1,scenarioCount:2,status:'running',items},
    {...group,batchId:'perf-only',mode:'mixed',items:[{dataset:'gsm8k',status:'completed',load:{testType:'performance',dataset:'gsm8k',concurrency:2,numPrompts:32}}]})
  button('返回任务中心').click();await wait();button('刷新').click()
  await until(()=>document.body.textContent?.includes('当前并发 64'),'missing current level')
  await filter('测试类型','performance')
  const list=document.querySelector('.tc-list')!
  assert(list.textContent?.includes('性能批次')&&!list.textContent.includes('精度批次'),'incorrect performance filter')
  const scene=Array.from(list.querySelectorAll('.tc-row')).find(row=>row.textContent?.includes('性能场景 1/2'))!
  scene.querySelector<HTMLButtonElement>('.tc-name')!.click();await wait()
  assert(list.querySelectorAll('.batch-item').length===2&&list.textContent?.includes('并发 128')&&button('停止后续项目'),'missing child controls')
  items[0].status='completed'
  Object.assign(items[1],{status:'running',runId:'child-128'})
  await until(()=>list.textContent?.includes('当前并发 128'),'automatic child handoff missing')
  assert(!list.textContent?.includes('当前并发 64')&&scene.textContent?.includes('已完成 1/2')&&scene.textContent.includes('正在执行第 2/2 项'),'stale parent progress')
  const children=list.querySelectorAll('.batch-item')
  assert(children[0].textContent?.includes('已完成')&&!children[0].hasAttribute('aria-current')&&children[1].getAttribute('aria-current')==='step'&&children[1].textContent?.includes('执行中'),'wrong active child')
  button('停止后续项目').click();await wait()
  assert(document.querySelector('dialog[open]')?.textContent?.includes('之后的场景'),'missing stop scope')
  button('取消').click();await wait()
  await filter('测试类型','accuracy')
  assert(list.textContent?.includes('精度批次')&&!list.textContent.includes('性能场景')&&!list.textContent.includes('性能批次'),'incorrect accuracy filter')
  await filter('测试类型','performance')
  batchRuns.push(...items.map(item=>({...runs[0],batchId:'scenario',runId:item.runId,status:item.status})))
  button('查看运行').click()
  await until(()=>button('查看当前运行')&&document.querySelector('#report-detail')?.textContent?.includes('child-64'),'previous child lost')
  button('查看当前运行').click()
  await until(()=>!button('查看当前运行')&&document.querySelector('#report-detail')?.textContent?.includes('child-128'),'cannot open active child')
  items[1].status='completed'
  batches.find(b=>b.batchId==='scenario').status='completed'
  batchRuns.at(-1).status='completed'
  await until(()=>!document.querySelector('#report-detail')?.textContent?.includes('正在执行第'),'stale progress after completion')
}
async function checkCommand(){
  const host=document.createElement('div')
  document.body.appendChild(host)
  const performance=suiteLoad({strategy:'fixed',source:'gsm8k',levels:[64],serviceUrl:'http://10.1.2.3:8000'},false)
  const iter=schedule(performance),stats={avg:6,p50:5,p90:8,p95:10,p99:12}
  const rows=[iter.next().value,iter.next().value].map(p=>({...p,ttft:stats,tpot:stats,e2e:stats,identity:'a'.repeat(64),
    concurrency:p.c,success:p.count,input:256,output:100,rps:4,throughput:400,totalRate:1424,cache:null,buckets:[]}))
  const run:any={runId:'5d60ea1d-ba38-40ed-b052-57a22c748c2b',dataset:'evalscope_suite',modelConfig:'/models',engine:'evalscope',
    status:'completed',performance,suiteResult:{rows},commandInputs:{0:{maxPromptLength:800},1:{maxPromptLength:900}}}
  let copied=''
  Object.defineProperty(navigator,'clipboard',{value:{writeText:async(text:string)=>{copied=text}},configurable:true})
  createRoot(host).render(<SuiteReport run={run}/>)
  await until(()=>host.querySelector('pre')?.textContent?.includes('--number 256'),'formal command missing')
  assert(host.querySelectorAll('thead th').length===8&&host.textContent?.includes('Avg TPOT'),'default metrics missing')
  const toggle=Array.from(host.querySelectorAll('button')).find(b=>b.textContent==='显示详细指标')!
  toggle.click();await wait()
  assert(host.querySelectorAll('thead th').length>8&&host.textContent?.includes('TTFT ms p95'),'detailed metrics missing')
  toggle.click();await wait()
  const stage=host.querySelector('select')!
  stage.value='0';stage.dispatchEvent(new Event('change',{bubbles:true}));await wait()
  host.querySelector('button')!.click();await wait()
  assert(copied===host.querySelector('code')?.textContent&&copied.includes('stage-000/input.txt')&&copied.includes('--number 64'),'copied command is not the selected stage')
  assert(!host.querySelector('details')?.open&&host.querySelector('summary')?.textContent==='测试配置','configuration should be collapsed')
}
async function checkLogins(){
  const host=document.createElement('div')
  document.body.append(host)
  const root=createRoot(host),previous=window.fetch
  const endpoint={target:'sample',username:'tester',hostname:'example.invalid',port:22}
  let bound=true,remembered=false
  const actions:string[]=[]
  window.fetch=async(url,options)=>{
    if(!String(url).includes('test-machines'))return previous(url,options)
    const machine={...endpoint,bindingId:'current'}
    if(!options?.body)return Response.json({canRemember:true,machines:bound?[machine]:[],saved:remembered?[{...endpoint,revision:'r'}]:[]})
    const data=JSON.parse(String(options.body))
    assert(!('password' in data)&&!('privateKey' in data),'UI resent credentials')
    actions.push(data.action)
    if(data.action==='remember'){remembered=true;return Response.json({remembered:true})}
    if(data.action==='restore'){bound=true;return Response.json({machine})}
    if(data.action==='forget'){remembered=false;return Response.json({removed:true})}
    throw Error('unexpected login operation')
  }
  const find=(name:string)=>Array.from(host.querySelectorAll('button')).find(b=>b.textContent===name&&!b.disabled)
  const toggle=()=>host.querySelector<HTMLButtonElement>('.machine-toggle')!.click()
  try{
    root.render(<TestMachines sessionId="mock-session" onMachines={()=>{}}/>)
    await until(()=>host.textContent?.includes('已绑定 1 台'),'binding missing')
    toggle()
    await until(()=>find('记住登录'),'save action missing')
    find('记住登录')!.click()
    await until(()=>find('忘记登录'),'save failed')
    bound=false
    toggle();await wait();toggle()
    await until(()=>find('重新连接'),'saved login unavailable')
    find('重新连接')!.click()
    await until(()=>find('开启运维')&&find('忘记登录'),'restore did not return to evaluation only')
    find('忘记登录')!.click()
    await until(()=>find('记住登录'),'forget failed')
    assert(actions.join(',')==='remember,restore,forget','unexpected login actions')
  }finally{root.unmount();host.remove();window.fetch=previous}
}
scenario().then(checkCommand).then(checkLogins).then(()=>document.title='UI PASS',e=>{document.title=`UI FAIL: ${e.message}`})
