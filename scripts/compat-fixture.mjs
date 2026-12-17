import {mkdtemp,rm,mkdir,writeFile,readFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {pathToFileURL} from 'node:url'
import {createServer} from 'node:http'
import {Readable} from 'node:stream'
import {createCaseCatalog as oldCatalog,builtinWorkbookPath} from '../test/fixtures/legacy/dsh/case-catalog.js'
import {createCaseRecords as oldRecords,managedCoverage as oldCoverage} from '../test/fixtures/legacy/dsh/case-management.js'
import {managedCoverage as oldCoverageFn} from '../test/fixtures/legacy/dsh/case-management.js'
import {evaluationProjects as oldProjects} from '../test/fixtures/legacy/dsh/evaluation-project.js'
import {createEvaluationService as oldEvaluation} from '../test/fixtures/legacy/dsh/evaluation.js'
import {evaluationBindings as oldBindings} from '../test/fixtures/legacy/dsh/evaluation-api.js'
import {openTaskStore as oldTaskStore} from '../test/fixtures/legacy/dsh/infrastructure/storage/task-store.js'
import {createTaskRuntime as oldTaskRuntime} from '../test/fixtures/legacy/dsh/infrastructure/http/task-service.js'
import {createLocalTaskClient} from '../test/fixtures/legacy/dsh/infrastructure/http/task-client.js'
import {createDeploymentTaskService as oldDeploymentTaskService} from '../test/fixtures/legacy/dsh/service/deployment-task.js'

const root=await mkdtemp(join(tmpdir(),'split-compat-')),repo=process.env.SPLIT_REPO||process.cwd(),installed=process.env.SPLIT_INSTALL?.split(';')
const moduleFor=(kind,file)=>import(pathToFileURL(join(installed?.length?join(installed[kind==='testing'?0:1],'dsh'):join(repo,'packages',kind,'dsh'),file)))
const chat=()=>{const map=new Map();return{map,tools:{register(x){map.set(x.name,x);return()=>map.delete(x.name)}}}},same=(n,a,b)=>{if(JSON.stringify(a)!==JSON.stringify(b))throw Error('compatibility mismatch: '+n)}
let evalOld,evalNew,taskStore,taskRuntime,server
try{
 const data=join(root,'profile'),workspace=join(root,'workspace'),project=join(workspace,'project');await mkdir(project,{recursive:true});await mkdir(data,{recursive:true})
 const session={id:'fixture-session',header:{cwd:project}},ctx={sessions:new Map([[session.id,session]]),workingDirectory:{get:()=>project}},projects=oldProjects(ctx,join(data,'model-deployment-project-index')),projectKey=(await projects.resolve(session.id)).key
 const catalogRoot=join(data,'model-deployment-catalogs'),recordsRoot=join(data,'model-deployment-case-records'),catalog=oldCatalog(catalogRoot),records=oldRecords(recordsRoot),uploaded=await catalog.preview(projectKey,await readFile(builtinWorkbookPath),'compat.xlsx');await catalog.activate(projectKey,uploaded.version)
 const model='fixture_chat',evalRoot=join(data,'model-deployment-evaluations');await mkdir(evalRoot,{recursive:true});await writeFile(join(evalRoot,'allowed-model-configs.json'),JSON.stringify([model]))
 const scope={projectKey,catalogVersion:uploaded.version,modelConfig:'__project__'},manual={method:'manual',state:'completed',note:'fixture evidence',operator:'split-check',verdict:'passed',executedAt:new Date().toISOString()};let calls=0
 evalOld=oldEvaluation({rootDir:evalRoot,platform:'linux',executeRun:async()=>{calls++;throw Error('inference forbidden in fixture')}})
 const oldApi=oldBindings(evalOld,new Map(),{catalogs:catalog,projects,records}),oldChat=chat();oldApi.tool(oldChat)
 const oldTool=oldChat.map.get('run_ascend_evaluation')
 await oldTool.execute({action:'record_case',caseId:uploaded.cases[0].id,modelConfig:'__project__',catalogVersion:uploaded.version,record:manual,confirmed:true},{agent:{session}})
 const oldCoverage=await oldTool.execute({action:'coverage',modelConfig:'__project__'},{agent:{session}})
 const oldRows=await records.list(scope),oldManaged=oldCoverageFn(uploaded,[],model,oldRows)
 const taskDir=join(data,'tasks');taskStore=oldTaskStore({directory:taskDir});const taskPlan={nodes:[{target:'node-a',role:'colocated',devices:[]}],links:[],image:'fixture/image',weights:'existing',startup:'start model',acceptance:'GET /health',distribution:[]},oldRuntime=oldTaskRuntime({store:taskStore,stream:async()=>{throw Error('fixture stream disabled')}}),oldRequest=createLocalTaskClient(oldRuntime.dispatch),lookup=async(model,{version,section})=>({status:'selected',selected:{id:section,deploymentMode:'colocated'},model,version,modelTitle:model,url:`https://fixture.invalid/${version}/${section}`,sections:[],setup:[],resources:{}}),oldDeploy=oldDeploymentTaskService({request:oldRequest,lookup})
 const task=await oldDeploy.record(session.id,{action:'create',model:'fixture/model',version:'v0.30.0',section:'install',plan:taskPlan}),taskId=task.id;await oldDeploy.record(session.id,{action:'start',taskId,planVersion:1});await oldDeploy.record(session.id,{action:'step',taskId,step:'inspect',stepStatus:'success',evidence:'fixture inspect',planVersion:1});const taskBefore=taskStore.snapshot(taskId)
 taskStore.close();taskStore=null;await oldRuntime.close();evalOld.dispose();evalOld=null
 const cat2=(await moduleFor('testing','case-catalog.js')).createCaseCatalog(catalogRoot),rec2=(await moduleFor('testing','case-management.js')).createCaseRecords(recordsRoot),projects2=(await moduleFor('testing','evaluation-project.js')).evaluationProjects(ctx,join(data,'model-deployment-project-index'))
 evalNew=(await moduleFor('testing','evaluation.js')).createEvaluationService({rootDir:evalRoot,platform:'linux',executeRun:async()=>{calls++;throw Error('unexpected inference')}})
 const api2=(await moduleFor('testing','evaluation-api.js')).evaluationBindings(evalNew,new Map(),{catalogs:cat2,projects:projects2,records:rec2}),newChat=chat();api2.tool(newChat);const newCoverage=await newChat.map.get('run_ascend_evaluation').execute({action:'coverage',modelConfig:'__project__'},{agent:{session}}),newRows=await rec2.list(scope),newManaged=(await moduleFor('testing','case-management.js')).managedCoverage(await cat2.active(projectKey),[],model,newRows)
 taskStore=(await moduleFor('deployment','infrastructure/storage/task-store.js')).openTaskStore({directory:taskDir})
 taskRuntime=(await moduleFor('deployment','infrastructure/http/task-service.js')).createTaskRuntime({store:taskStore,stream:async()=>{throw Error('fixture stream disabled')}})
 const client=createLocalTaskClient(taskRuntime.dispatch),deploy2=(await moduleFor('deployment','service/deployment-task.js')).createDeploymentTaskService({request:client,lookup}),existing=await deploy2.record(session.id,{action:'status',taskId})
 for(const key of ['id','status','planVersion']) same(`deployment ${key}`,taskBefore.task[key],existing[key])
 await deploy2.record(session.id,{action:'step',taskId,step:'prepare',stepStatus:'success',evidence:'split prepare',planVersion:1})
 await taskRuntime.close();taskRuntime=null;taskStore.close();taskStore=oldTaskStore({directory:taskDir})
 const afterRollback=taskStore.snapshot(taskId);if(afterRollback.events.length!==taskBefore.events.length+1)throw Error('legacy store could not read split task event')
 same('coverage API',oldCoverage,newCoverage);same('case records',oldRows,newRows);if(oldManaged.covered!==newManaged.covered)throw Error('coverage changed')
 await rec2.append(scope,uploaded.cases[1].id,{...manual,note:'split write'});if((await records.list(scope)).length!==2)throw Error('legacy store cannot read split record');if(calls!==0)throw Error('fixture caused inference')
 process.stdout.write(JSON.stringify({catalog:uploaded.version,records:[oldRows.length,newRows.length,2],coverage:[oldManaged.covered,newManaged.covered],taskEvents:[taskBefore.events.length,afterRollback.events.length],rollbackReadable:true,inferenceCalls:calls},null,2)+'\n')
 await evalNew.dispose();evalNew=null
} finally {
 delete process.env.DSH_DEPLOY_SERVICE_URL
 try{evalOld?.dispose()}catch{};try{if(evalNew)await evalNew.dispose()}catch{};try{if(taskRuntime)await taskRuntime.close()}catch{};try{taskStore?.close()}catch{}
 await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:250})
}
