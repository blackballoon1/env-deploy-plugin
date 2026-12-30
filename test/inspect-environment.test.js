import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'
import {spawn} from 'node:child_process'
import {mkdtemp,mkdir,writeFile,rm,access,readFile,symlink} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {inspectEnvironment} from '../packages/testing/dsh/inspect-environment.js'
import {evaluationBindings} from '../packages/testing/dsh/evaluation-api.js'
import {workerFiles} from '../packages/testing/dsh/domain/evaluation-engines.js'
import {evalscopeLauncher} from '../packages/testing/dsh/evalscope-launcher.js'
import {execFileSync} from 'node:child_process'

test('EvalScope probes and launch share the login venv even on a Python 3.9 bootstrap',{skip:!process.env.DSH_TEST_PYTHON},async t=>{
  const home=await mkdtemp(join(tmpdir(),'evalscope home-'))
  t.after(()=>rm(home,{recursive:true,force:true}))
  const root=join(home,'.dsh','evalscope','venv')
  const run=(code,arg)=>execFileSync(process.env.DSH_TEST_PYTHON,['-I','-B','-S','-c',code,arg],{
    env:{...process.env,HOME:home,USERPROFILE:home},encoding:'utf8'}).trim()
  const launcher=evalscopeLauncher('print("fallback")')
  assert.equal(run(launcher,'data'),'fallback')
  await mkdir(join(root,'bin'),{recursive:true})
  await writeFile(join(root,'bin','python'),'never run during inspection')
  await writeFile(join(root,'pyvenv.cfg'),'version = 3.11.18\n')
  const dist=join(root,'lib','python3.11','site-packages','evalscope-1.16.0.dist-info')
  await mkdir(dist,{recursive:true})
  await writeFile(join(dist,'METADATA'),'Name: evalscope\nVersion: 1.16.0\n')
  const probe='import sys\nsys.version_info=(3,9,9)\n'+await readFile(workerFiles.inspect_evalscope,'utf8')
  const inspect=extra=>JSON.parse(run(probe,Buffer.from(JSON.stringify({engine:'evalscope',...extra})).toString('base64'))).result
  for(const extra of [{},{directModel:'demo'},{cwd:home,modelConfig:'demo'}]){
    const result=inspect(extra)
    assert.equal(result.python,'3.11.18')
    assert.equal(result.version,'1.16.0')
    assert.equal(result.homeVenv,true)
  }
  assert.equal(inspect({explicitPython:true}).python,'3.9.9')
  const capture="import os,sys,json\nif hasattr(sys,'orig_argv'): del sys.orig_argv\ndef capture(path,args):\n print(json.dumps(args))\n sys.exit()\nos.execv=capture\n"
  assert.deepEqual(JSON.parse(run(capture+launcher,'data')),[join(root,'bin','python'),'-I','-c','print("fallback")','data'])
})

const target='probe', sessionId='s', modelConfig='demo',location='ssh'
const input={location,target,modelConfig}
const machines=[{target,port:2244}]
const opts={sshTargets:machines,allowedTargets:[target],modelConfigs:[modelConfig],datasets:['gsm8k']}
const script=await readFile(workerFiles.inspect_fixed,'utf8')
const reply=result=>{
  const child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),kill(){}})
  setImmediate(()=>{child.stdout.end(JSON.stringify({result}));child.emit('close',0)})
  return child
}

test('standalone environment, fixed and AISBench workers share model resolution rules',async()=>{
  const resolver=source=>source.match(/class ModelConfigError[\s\S]*?\n    return data\n/)[0]
  for(const file of [workerFiles.fixed,workerFiles.aisbench]){
    assert.equal(resolver(await readFile(file,'utf8')),resolver(script))
  }
})

test('environment check rejects foreign targets, models, commands and local bypass before dispatch',async()=>{
  let calls=0
  for(const patch of [{target:'other'},{modelConfig:'other'},{command:'anything'},{location:'local'},{target:undefined},{cwd:'/tmp'},{engine:'aisbench'}]){
    await assert.rejects(inspectEnvironment({...input,...patch},opts,{sessionId,sshStream(){calls++}}))
  }
  assert.equal(calls,0)
})

test('environment check shares the registered workbench and chat endpoint, redacts untrusted output',async()=>{
  const calls=[]
  const api=evaluationBindings({configs:()=>[modelConfig]},new Map([[sessionId,machines]]),{evaluator:{run(t,s,p,options){
    calls.push({t,s,p,options})
    if(p.engine==='evalscope')throw Error('sensitive output')
    return reply({engine:p.engine,python:'3.11.2',version:'sensitive output',cwd:true,model:true,leaked:'sensitive output',datasets:{gsm8k:{template:true,data:'sensitive output'}}})
  }}})
  const tool=api.tool({tools:{register:t=>t}}), action='inspect_environment'
  const chat=await tool.execute({action,...input},{agent:{session:{id:sessionId}}})
  const res=await api.resource(new Request('http://localhost/evaluations',{method:'POST',headers:{origin:'http://localhost','content-type':'application/json'},body:JSON.stringify({sessionId,action,...input})}))
  assert.equal(res.status,200);assert.deepEqual((await res.json()).engines,chat.engines)
  assert.equal(calls.length,6)
  for (const {t,s,p,options} of calls) {
    assert.equal(t,target);assert.equal(s,script);assert.equal(options.port,2244);assert.equal(options.sessionId,sessionId)
    assert.equal(options.kind,'inspect_'+p.engine)
  }
  assert.equal(chat.executes,false);assert.equal(chat.engines[1].unverified,true)
  assert.deepEqual(chat.engines[1].modes,['prompt','dataset','suite'])
  assert.match(chat.engines[1].recommendation,/不计用例覆盖/)
  assert.equal(chat.engines[0].datasets.find(row=>row.id==='gsm8k').data,'unknown')
  assert.doesNotMatch(JSON.stringify(chat),/sensitive output/)
})

test('recommendations use registered modes and dependency names, never evaluator text', async()=>{
  const {engines}=await inspectEnvironment(input,opts,{sessionId,sshStream(_t,_s,p){
    return reply({engine:p.engine,python:'3.10.0',version:'1.16.0',cli:true,model:true,cwd:true,
      recommendation:'SECRET',modes:['SECRET'],dependencies:{SECRET:'1.2.3',torch:'SECRET',mmengine:'0.10.2'}})
  }})
  assert.doesNotMatch(JSON.stringify(engines),/SECRET/)
  assert.deepEqual(engines.map(row=>row.modes),[['accuracy','dataset'],['prompt','dataset','suite'],['fixed_prefix','ramp']])
  assert.equal(engines[0].dependencies.find(item=>item.name==='mmengine').version,'0.10.2')
  assert.match(engines[0].next.join(' '),/CPU 版 PyTorch/)
  assert.match(engines[1].next.join(' '),/Python ≥3.11.*aiohttp/)
  assert.match(engines[2].next.join(' '),/tokenizer.json/)
})

test('cancellation releases the session guard and concurrent duplicate is rejected',async()=>{
  const controller=new AbortController()
  const stream=(_t,_s,p)=>reply({engine:p.engine,python:'3.11.2'})
  const first=inspectEnvironment(input,opts,{sessionId,sshStream:stream,signal:controller.signal})
  await assert.rejects(inspectEnvironment(input,opts,{sessionId,sshStream:stream}),/正在检查/)
  controller.abort()
  await assert.rejects(first,{name:'AbortError'})
  assert.equal((await inspectEnvironment(input,opts,{sessionId,sshStream:stream})).executes,false)
})

test('environment worker observes only file metadata, validated mappings and pinned data, never runs configs',{skip:!process.env.DSH_TEST_PYTHON&&'Set DSH_TEST_PYTHON'},async t=>{
  const cwd=await mkdtemp(join(tmpdir(),'probe-'))
  t.after(()=>rm(cwd,{recursive:true,force:true}))
  const cfg=join(cwd,'ais_bench/benchmark/configs'),data=join(cwd,'ais_bench/datasets/gsm8k'),marker=join(cwd,'executed')
  for(const dir of [join(cfg,'datasets'),join(cfg,'models'),data])await mkdir(dir,{recursive:true})
  await writeFile(join(cwd,'tokenizer.json'),'{}')
  await writeFile(join(cwd,'evalscope-models.json'),JSON.stringify({demo:{model:'demo',url:'http://localhost/v1/chat/completions'}}))
  await writeFile(join(data,'test.jsonl'),'wrong split')
  await writeFile(join(cfg,'datasets/gsm8k_gen_0_shot_cot_chat_prompt.py'),'# template')
  await writeFile(join(cfg,'models/demo.py'),`open(${JSON.stringify(marker)}, 'w').close()\nmodels = [dict(path=${JSON.stringify(cwd)})]`)
  const result=await inspectEnvironment(input,opts,{sessionId,sshStream(_t,s,p){
    const args=Buffer.from(JSON.stringify({...p,cwd,gsm:''})).toString('base64')
    return spawn(process.env.DSH_TEST_PYTHON,['-I','-B','-S','-c',s,args],{cwd,env:{...process.env,AIS_BENCH_DATASETS_CACHE:cwd}})
  }})
  assert.ok(result.engines.every(row=>row.cwd&&row.model))
  assert.equal(result.engines[2].tokenizer,true)
  assert.equal(result.engines[1].datasets[0].data,'missing')
  assert.equal(result.engines[1].suiteFiles.gsm8k,false)
  assert.equal(result.engines[1].suiteFiles.custom,false)
  const gsm=result.engines[0].datasets.find(row=>row.id==='gsm8k')
  assert.equal(gsm.data,'mismatch');assert.equal(gsm.template,true);assert.equal(gsm.perfTemplate,false)
  assert.equal(gsm.train,'missing');assert.equal(gsm.revision,'missing')
  assert.equal(result.engines[0].datasets.find(row=>row.id==='ceval').data,'unknown')
  await assert.rejects(access(marker),{code:'ENOENT'})
})

test('probe checks only pinned inputs and static package headers without running CLI or following data links',{skip:!process.env.DSH_TEST_PYTHON&&'Set DSH_TEST_PYTHON'},async t=>{
  const cwd=await mkdtemp(join(tmpdir(),'probe-data-'))
  t.after(()=>rm(cwd,{recursive:true,force:true}))
  const data=join(cwd,'ais_bench/datasets'),site=join(cwd,'lib/python3.11/site-packages')
  const templates=join(cwd,'ais_bench/benchmark/configs/datasets'),cache=join(cwd,'cache/ais_bench/datasets')
  for(const dir of [join(site,'ais_bench-1.0.dist-info'),join(site,'torch-2.7.1+cpu.dist-info'),join(site,'mmengine-1.0.dist-info'),join(templates,'gsm8k'),join(data,'gsm8k'),join(cache,'gsm8k'),join(cache,'textvqa/textvqa_json'),join(cache,'textvqa/train_images')])await mkdir(dir,{recursive:true})
  await writeFile(join(site,'ais_bench-1.0.dist-info/METADATA'),'Name: ais-bench\nVersion: 1.0\n\nVersion: SECRET')
  await writeFile(join(site,'torch-2.7.1+cpu.dist-info/METADATA'),'Name: torch\nVersion: 2.7.1+cpu\n')
  await writeFile(join(site,'mmengine-1.0.dist-info/METADATA'),'Name: unknown\nVersion: 1.0\n')
  await writeFile(join(cache,'gsm8k/test.jsonl'),'other split')
  await writeFile(join(cache,'gsm8k/train.jsonl'),'other train')
  await writeFile(join(templates,'gsm8k/gsm8k_gen_0_shot_cot_str_perf.py'),'raise RuntimeError()')
  await writeFile(join(cache,'textvqa/textvqa_json/textvqa_val.jsonl'),'{}')
  await writeFile(join(cache,'textvqa/textvqa_json/textvqa_val_annotations.json'),'{}')
  await writeFile(join(data,'gsm8k/aime.jsonl'),'other year')
  await symlink(join(data,'gsm8k'),join(cache,'aime'),process.platform==='win32'?'junction':'dir')
  const result=await inspectEnvironment(input,opts,{sessionId,sshStream(_t,s,p){
    if(p.engine!=='aisbench')return reply({engine:p.engine,python:'3.11.2'})
    const args=Buffer.from(JSON.stringify({...p,cwd,gsm:''})).toString('base64')
    const probe=s.replace("cli = shutil.which('ais_bench')", "cli = str(Path(configured) / 'bin/ais_bench')")
    return spawn(process.env.DSH_TEST_PYTHON,['-I','-B','-S','-c',probe,args],{cwd,env:{...process.env,AIS_BENCH_DATASETS_CACHE:join(cwd,'cache')}})
  }})
  const row=result.engines[0], byId=id=>row.datasets.find(item=>item.id===id)
  assert.equal(row.version,'1.0');assert.doesNotMatch(JSON.stringify(result),/SECRET/)
  assert.equal(row.dependencies.find(item=>item.name==='torch').version,'2.7.1+cpu')
  assert.equal(row.dependencies.find(item=>item.name==='mmengine').version,null)
  assert.equal(byId('aime2024').data,'missing');assert.equal(byId('textvqa').data,'missing')
  assert.equal(byId('gsm8k').data,'mismatch');assert.equal(byId('gsm8k').accuracyData,'missing')
  assert.equal(byId('gsm8k').revision,'mismatch');assert.equal(byId('gsm8k').train,'mismatch')
  assert.equal(byId('gsm8k').expectedSamples,1319)
  assert.equal(byId('aime2024').expectedSamples,30)
  assert.equal(byId('textvqa').expectedSamples,undefined)
  assert.deepEqual(byId('textvqa').parts.map(p=>p.state),['present','present','missing'])
  assert.equal(byId('livecodebench').parts.length,7)
  assert.ok(byId('livecodebench').parts.every(p=>p.state==='missing'))
})

test('only known components and host counts survive probe output',async()=>{
  const result=await inspectEnvironment(input,opts,{sessionId,sshStream(_t,_s,p){
    return reply({engine:p.engine,python:'3.11.2',datasets:{
      textvqa:{data:'verified',expectedSamples:99,parts:{SECRET:'present',train_images:'verified','textvqa_val.jsonl':'SECRET'}},
      livecodebench:{parts:{'test2.jsonl':'mismatch','test3.jsonl':'present'}}
    }})
  }})
  assert.doesNotMatch(JSON.stringify(result),/SECRET/)
  const byId=id=>result.engines[0].datasets.find(item=>item.id===id)
  assert.equal(byId('textvqa').data,'unknown')
  assert.equal(byId('textvqa').expectedSamples,undefined)
  assert.equal(byId('livecodebench').data,'mismatch')
  assert.equal(byId('livecodebench').parts.find(p=>p.name==='test3.jsonl').state,'present')
})

test('direct service inspection checks EvalScope without mapping or inference',async()=>{
  const directModel='DeepSeek-V4.1-Flash'
  const inspected=await inspectEnvironment({location,target,directModel},opts,{sessionId,sshStream(t,s,p){
    assert.equal(p.engine,'evalscope')
    assert.equal(p.directModel,directModel)
    assert.equal(p.modelConfig,null)
    return reply({engine:p.engine,python:'3.11.2',version:'1.16.0',cwd:true,suiteFiles:{tokenizer:true},
      dependencies:{transformers:'4.57.0',aiohttp:'3.10.0',openai:'2.0.0'}})
  }})
  assert.equal(inspected.executes,false)
  assert.equal(inspected.engines.length,1)
  assert.equal(inspected.engines[0].bundledFixedGsm8k,true)
  assert.deepEqual(inspected.engines[0].next,[])
  await assert.rejects(inspectEnvironment({location,target,directModel:'../escape'},opts,{sessionId}))
})

test('service discovery only requests the supplied chat service model list and filters the response',async()=>{
  let calls=0
  const io={sessionId,sshStream(t,s,p,o){
    calls++
    assert.equal(t,target)
    assert.equal(o.kind,'evalscope')
    assert.deepEqual(p,{discoverModels:'http://192.168.10.10:8000/v1/chat/completions'})
    return reply({models:['/models','org/demo','/models','../escape','bad message',null],secret:'ignored'})
  }}
  const args={location,target,serviceUrl:'http://192.168.10.10:8000'}
  const result=await inspectEnvironment(args,opts,io)
  assert.deepEqual(result.models,['/models','org/demo'])
  assert.equal(result.executes,false)
  await assert.rejects(inspectEnvironment({...args,target:'other'},opts,io))
  await assert.rejects(inspectEnvironment({...args,serviceUrl:'http://127.0.0.1'},opts,io))
  assert.equal(calls,1)
})

test('only fixed inputs prompt for a tokenizer',async()=>{
  for(const fixedInput of [false,true]){
    const result=await inspectEnvironment({location,target,directModel:'/models',fixedInput},opts,{sessionId,sshStream(){
      return reply({engine:'evalscope',python:'3.11.2',version:'1.16.0',cwd:true,dependencies:{aiohttp:'3.9.0',openai:'2.0.0'}})
    }})
    assert.equal(result.engines[0].next.length,Number(fixedInput))
  }
})
