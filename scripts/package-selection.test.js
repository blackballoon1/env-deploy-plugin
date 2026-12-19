import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {readFile} from 'node:fs/promises'

test('deployment and testing plugin packages build into isolated bundles',async()=>{
 const node=process.execPath
 for(const kind of ['deployment','testing']){
  const result=spawnSync(node,['scripts/build-plugin.mjs',kind],{encoding:'utf8',timeout:120000})
  assert.equal(result.status,0,`${kind} build failed\n${result.stderr||result.stdout}`)
  const manifest=JSON.parse(await readFile(`packages/${kind}/dist/build-manifest.json`,'utf8'))
  assert.equal(manifest.kind,kind)
  const js=await readFile(`packages/${kind}/dist/assets/index.js`,'utf8')
  if(kind==='deployment')assert.doesNotMatch(js,/POC 用例管理|run_ascend_evaluation|CaseCatalogPanel/)
  else assert.doesNotMatch(js,/DeploymentPanel|部署执行日志|registerSshExecTool/)
  assert.ok(manifest.assets.includes('assets/index.js'))
 }
})
