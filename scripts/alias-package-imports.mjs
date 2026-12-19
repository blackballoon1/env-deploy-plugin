import {readdir,readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
const kind=process.argv[2]
if(!['deployment','testing'].includes(kind))throw Error('expected package type')
const files=[]
async function walk(path){for(const item of await readdir(path,{withFileTypes:true})){const full=join(path,item.name);if(item.isDirectory())await walk(full);else if(/\.(?:tsx|ts|jsx|js|css)$/.test(item.name))files.push(full)}}
await walk(join('src','client'))
for(const file of files){let s=await readFile(file,'utf8');s=s.replaceAll("'./DeploymentPanel'","'../../scripts/empty-deployment-panel.js'").replaceAll('"./DeploymentPanel"','"../../scripts/empty-deployment-panel.js"').replaceAll("'./TestingPanel'","'../../scripts/empty-testing-panel.js'").replaceAll('"./TestingPanel"','"../../scripts/empty-testing-panel.js"');await writeFile(file,s)}
