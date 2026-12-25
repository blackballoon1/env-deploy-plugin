import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'

const profile = await mkdtemp(join(tmpdir(), 'split-lifecycle-'))
Object.assign(process.env, {
  DSH_HOME:profile, DSH_PROFILE_DIR:profile, DSH_DEPLOY_SSH_CONFIG_DIR:profile,
  DSH_DEPLOY_SSH_TRUST:'{}', DSH_DEPLOY_SERVICE_URL:'http://127.0.0.1:1',
  DSH_ENABLED_PACKAGES:'dsh-plugin-ascend-deploy,dsh-plugin-ascend-test',
  DSH_AISBENCH_MODEL_CONFIGS:'verified_chat',
})
const session = {id:'lifecycle', header:{cwd:profile}}
const installedRoot = process.env.SPLIT_INSTALL?.split(';')
const entries = {
  deploy: ['deployment','/ascend-deploy','ssh_exec'],
  test: ['testing','/model-testing','run_ascend_evaluation'],
}
function registry() {
  const map = new Map()
  return {map, register(item) {
    const key = item.path ?? item.name
    assert.ok(key && !map.has(key), `duplicate registration: ${key}`)
    map.set(key,item)
    return () => { assert.equal(map.get(key),item); map.delete(key) }
  }}
}
for (const first of Object.keys(entries)) for (const remove of Object.keys(entries)) {
  const other = kind => kind==='deploy'?'test':'deploy'
  test(`load ${first} first, unload and reload ${remove}`, async t => {
    const tools=registry(), skills=registry(), webServer=registry(), loaded=new Map()
    const inventories=()=>[tools,skills,webServer].map(r=>[...r.map.keys()].sort())
    async function load(kind) {
      const path = installedRoot?.length>1
        ? pathToFileURL(join(installedRoot[kind==='test'?0:1],'dsh','host.js'))
        : process.env.SPLIT_INSTALL
        ? pathToFileURL(join(process.env.SPLIT_INSTALL,'node_modules',`dsh-plugin-ascend-${kind}`,'dsh','host.js'))
        : new URL(`../packages/${entries[kind][0]}/dsh/host.js`,import.meta.url)
      const host=await import(path), effects=[]
      loaded.set(kind,effects)
      await host.apply({tools,skills,webServer,sessions:new Map([[session.id,session]]),provide(){},effect(fn){effects.push(fn())}})
    }
    async function unload(kind) {
      const effects=loaded.get(kind)??[]
      loaded.delete(kind)
      for (const fn of effects.reverse()) if(typeof fn==='function') await fn()
    }
    t.after(async()=>{for(const k of loaded.keys())await unload(k)})
    await load(first); await load(other(first))
    const before=inventories()
    assert.equal(skills.map.size,6)
    const perf = [...skills.map.values()].find(skill=>skill.name==='llm-serving-perf').content
    assert.match(perf,/suite\.serviceUrl/)
    assert.match(perf,/ask_user_question/)
    assert.match(perf,/安装并校验（推荐）/)
    assert.match(perf,/稍后补充（推荐）/)
    assert.match(perf,/无需比对线上与本地文件版本/)
    assert.doesNotMatch(perf,/核实模型版本和分词器来源|线上模型的分词器和聊天模板从哪里获取/)
    assert.match(perf,/安装授权与推理授权分开/)
    await unload(remove)
    assert.equal([...skills.map.values()].some(skill=>skill.name==='llm-serving-perf'),remove!=='test')
    assert.equal([...skills.map.values()].some(skill=>skill.name==='bare-metal-soak'),remove!=='test')
    assert.equal([...skills.map.values()].some(skill=>skill.name==='huawei-cloud-modelarts-vllm-ascend-model-deploy'),remove!=='deploy')
    const [,route,tool]=entries[other(remove)]
    assert.ok(!tools.map.has(entries[remove][2]))
    assert.ok(tools.map.has(tool))
    assert.ok(!webServer.map.has(entries[remove][1]))
    assert.equal((await webServer.map.get(route).resource(new Request(`http://localhost${route}/`))).status,200)
    if(remove==='deploy') {
      const plan=await tools.map.get(tool).execute({action:'plan',modelConfig:'verified_chat',dataset:'gsm8k'},{agent:{session}})
      assert.equal(plan.executes,false)
    }
    await unload(other(remove)); await unload(remove)
    assert.deepEqual(inventories(),[[],[],[]])
  })
}
