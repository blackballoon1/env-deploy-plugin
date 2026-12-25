import {copyFile, mkdir, readFile, writeFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {build} from 'esbuild'
import {pluginDefinitions} from '../packages/shared/plugin-manifest.js'

const kind = process.argv[2]
if (!['deployment','testing'].includes(kind)) throw Error('Expected deployment or testing')
const root = resolve(import.meta.dirname, '..')
const dir = join(root, 'packages', kind)
const definition = pluginDefinitions[kind]
const {name, version} = JSON.parse(await readFile(join(dir,'package.json'),'utf8'))
if (name !== definition.packageName) throw Error('Package identity mismatch')
await mkdir(join(dir,'dist/host'),{recursive:true})
for (const module of ['plugin-manifest.js','plugin-update.js','node-metrics.js','metric-store.js']) {
  await copyFile(join(root,'packages/shared',module),join(dir,'dist/host',module))
}
const defaults = {absWorkingDir:dir, bundle:true, format:'esm', metafile:true}
const ui = await build({...defaults, entryPoints:['src/client/main.tsx'], outfile:'dist/assets/index.js',
  platform:'browser', target:'es2022', jsx:'automatic', define:{'process.env.NODE_ENV':'"production"'}})
const host = await build({...defaults, entryPoints:['dsh/host.js'], platform:'node', target:'node20', packages:'external', write:false})
const inputs = result => Object.keys(result.metafile.inputs).filter(p=>!p.includes('node_modules/')).sort()
const uiModules = inputs(ui), hostModules = inputs(host)
const required = kind==='testing' ? ['TestingPanel','CaseCatalogPanel'] : ['DeploymentPanel','Monitoring']
for (const panel of required) if (!uiModules.includes(`src/client/${panel}.tsx`)) throw Error(`Missing ${panel}`)
const forbidden = kind==='testing' ? /DeploymentPanel|Monitoring\.tsx|Logs\.tsx|ssh2-sftp|ssh-tools|ssh-scp|deployment-task/ : /TestingPanel|CaseCatalogPanel|case-catalog|evaluation\.js|evaluation-api|FixedPrefixPerformance/
for (const path of [...uiModules,...hostModules]) if (forbidden.test(path)) throw Error(`Unexpected ${kind} dependency: ${path}`)
const dist=join(dir,'dist')
await mkdir(join(dist,'host'),{recursive:true})
await writeFile(join(dist,'host/plugin-host.js'),host.outputFiles[0].contents)
if (kind==='deployment') {
  // Start the parser build in its workspace so esbuild's metafile paths and license lookup agree.
  const {execFileSync} = await import('node:child_process')
  execFileSync(process.execPath,[join(root,'scripts/build-host.mjs')],{cwd:dir,stdio:'inherit'})
}
if(kind==='testing' && (!uiModules.includes('src/client/Stability.tsx') || !hostModules.includes('dsh/evaluation-api.js') || !hostModules.includes('dsh/evaluation.js'))) {
  throw Error('测试插件的 UI 或 Host 长稳入口未包含在此构建中。')
}
await copyFile(join(root,'public/favicon.png'),join(dist,'favicon.png'))
await writeFile(join(dist,'index.html'),`<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="./assets/index.css"><title>${kind==='testing'?'POC 测试':'模型部署'}</title></head><body><div id="root"></div><script type="module" src="./assets/index.js"></script></body></html>`)
const assets=['index.html','favicon.png','assets/index.css','assets/index.js']
await writeFile(join(dist,'build-manifest.json'),JSON.stringify({name,version,kind,patchId:definition.patchId,route:definition.route,loaderId:definition.loaderId,hostModules,uiModules,assets},null,2)+'\n')
