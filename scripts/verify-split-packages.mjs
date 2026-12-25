import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {mkdir, mkdtemp, readFile, readdir, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import assert from 'node:assert/strict'
import {pluginDefinitions} from '../packages/shared/plugin-manifest.js'

const root=resolve(import.meta.dirname,'..')
const scratch=await mkdtemp(join(tmpdir(),'ascend-pack-'))
const out=process.env.SPLIT_OUTPUT ? resolve(process.env.SPLIT_OUTPUT) : join(scratch,'archives')
await mkdir(out,{recursive:true})
assert.deepEqual(await readdir(out),[], 'Use a new, empty SPLIT_OUTPUT directory')
const npm=process.env.npm_execpath
assert.ok(npm,'Run via npm run verify:packages')
const run=(args,cwd=root,env={})=>execFileSync(process.execPath,args,{cwd,stdio:'inherit',env:{...process.env,...env}})
const archives=[], hashes=[]
async function install(kind,files) {
  const cwd=join(scratch,kind)
  await mkdir(cwd)
  await writeFile(join(cwd,'package.json'),'{"private":true}')
  run([npm,'install','--ignore-scripts','--no-audit','--no-fund','--prefer-offline',...files],cwd)
  const script=kind==='both'?'split-lifecycle.test.mjs':'split-runtime.test.mjs'
  run(['--test',join(root,'scripts',script)],cwd,{SPLIT_INSTALL:cwd,SPLIT_KIND:kind})
  return cwd
}
for(const [kind,key] of [['deploy','deployment'],['test','testing']]) {
  const {packageName,skillNames}=pluginDefinitions[key]
  const pkg=JSON.parse(await readFile(join(root,'packages',key,'package.json'),'utf8'))
  assert.equal(pkg.name,packageName)
  const file=`${packageName}-${pkg.version}.tgz`, archive=join(out,file)
  run([npm,'pack','--silent','--workspace',packageName,'--pack-destination',out])
  const cwd=await install(kind,[archive])
  const installed=join(cwd,'node_modules',packageName)
  const paths=(await readdir(installed,{recursive:true})).map(p=>p.replaceAll('\\','/'))
  const skills=paths.filter(p=>/^skills\/[^/]+\/SKILL\.md$/.test(p)).map(p=>p.split('/')[1])
  assert.deepEqual(skills.sort(),[...skillNames].sort())
   const required=kind==='test'?['dsh/evaluation-worker.py','dsh/fixed-prefix-worker.py','dsh/stability-worker.py','dsh/shared/delivery-zip.js','skills/vllm-ascend-test-execution/stability.md','skills/vllm-ascend-test-execution/mixed-queue.md','resources/baselines/poc-offline-v1.xlsx','resources/baselines/poc-offline-v2.xlsx']:['dist/host/ascend-docs.js','dist/host/THIRD_PARTY_NOTICES.txt','skills/vllm-ascend-deployment/scripts/official_docs.py']
   for(const p of ['cordis.patch.yml','dsh/client.js','dsh/host.js','dist/build-manifest.json',...required])assert.ok(paths.includes(p),`Missing ${p}`)
   if(kind==='test'){
     assert.ok(paths.includes('dsh/soak-worker.py'))
     assert.ok(paths.includes('skills/bare-metal-soak/SKILL.md'))
     const manifest=JSON.parse(await readFile(join(installed,'dist/build-manifest.json'),'utf8'))
     for(const module of ['src/client/DeliveryPanel.tsx','src/client/delivery-docx.ts','src/client/delivery-pdf.ts','src/client/report-reports.ts'])assert.ok(manifest.uiModules.includes(module),`Report delivery module missing from bundle: ${module}`)
   }
  const forbidden=kind==='test'?/ssh2-sftp|ssh-service|ssh-credentials|deployment-task|\/ssh-scp|\/ssh-tools|\/ascend-docs/:/\/baselines\/|worker\.py$|\/evaluation|case-catalog/
  for(const p of paths){
    assert.doesNotMatch(p,forbidden)
    assert.doesNotMatch(p,/__pycache__|\.py[co]$/)
    if(kind==='test') assert.doesNotMatch(p,/\/task-store\.js$/)
  }
  for(const module of ['plugin-manifest.js','node-metrics.js','metric-store.js']){
    assert.deepEqual(await readFile(join(installed,'dist/host',module)),await readFile(join(root,'packages/shared',module)))
  }
  run(['--check',join(installed,'dsh/client.js')],cwd)
  hashes.push(`${createHash('sha256').update(await readFile(archive)).digest('hex')}  ${file}`)
  archives.push(archive)
}
const paired=await install('both',archives)

await writeFile(join(out,'SHA256SUMS'),hashes.join('\n')+'\n')
if(process.env.SPLIT_COMPAT==='1'){const {execFileSync}=await import('node:child_process');execFileSync(process.execPath,[join(root,'scripts/compat-fixture.mjs')],{stdio:'inherit',env:{...process.env,SPLIT_REPO:root,SPLIT_WORKSPACE:paired,SPLIT_INSTALL:[join(paired,'node_modules/dsh-plugin-ascend-test'),join(paired,'node_modules/dsh-plugin-ascend-deploy')].join(';')}})}
console.log('Verified packages:',out, ...hashes)
