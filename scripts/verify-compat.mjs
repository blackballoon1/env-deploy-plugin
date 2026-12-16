import {execFileSync} from 'node:child_process'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
const root=resolve(import.meta.dirname,'..'),out=await mkdtemp(join(tmpdir(),'split-compat-')),npm=process.env.npm_execpath
const run=(args,cwd=root,env={})=>execFileSync(process.execPath,args,{cwd,stdio:'inherit',env:{...process.env,...env}})
try{
 const archives=[]
 for(const kind of ['test','deploy']){const name=`dsh-plugin-ascend-${kind}`;run([npm,'pack','--silent','--workspace',name,'--pack-destination',out]);archives.push(join(out,`${name}-0.1.0.tgz`))}
 const paired=join(out,'paired');await (await import('node:fs/promises')).mkdir(paired);run([npm,'install','--ignore-scripts','--no-audit','--no-fund','--prefer-offline',...archives],paired)
 run([process.execPath,join(root,'scripts/compat-fixture.mjs')],root,{SPLIT_REPO:root,SPLIT_WORKSPACE:paired,SPLIT_INSTALL:[join(paired,'node_modules/dsh-plugin-ascend-test'),join(paired,'node_modules/dsh-plugin-ascend-deploy')].join(';')})
} finally {await rm(out,{recursive:true,force:true})}
