import {mkdtemp,rm,mkdir,writeFile,readFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {pathToFileURL} from 'node:url'
import {createCaseCatalog} from '../dsh/case-catalog.js'
import {createCaseRecords,managedCoverage} from '../dsh/case-management.js'
import {evaluationProjects} from '../dsh/evaluation-project.js'
import {createEvaluationService} from '../dsh/evaluation.js'
import {evaluationBindings} from '../dsh/evaluation-api.js'
import {openTaskStore} from '../dsh/infrastructure/storage/task-store.js'
import {builtinWorkbookPath} from '../dsh/case-catalog.js'

const root=await mkdtemp(join(tmpdir(),'split-compat-')),repo=process.env.SPLIT_REPO||process.cwd()
const packages=process.env.SPLIT_INSTALL?.split(';')
const cwd=process.env.SPLIT_WORKSPACE?join(process.env.SPLIT_WORKSPACE,'node_modules/dsh-plugin-poctest') : repo
const modules=async pkg=>{
 const base=packages?.length ? join(packages[pkg==='testing'?0:1],'dsh') : join(repo,'packages',pkg,'dsh')
 const at=async f=>import(pathToFileURL(join(base,f)))
 return {at,base}
}
function fakeChat(){const tools=new Map();return{tools:{register(x){tools.set(x.name,x);return()=>tools.delete(x.name)}},toolsMap:tools}}
try {
 const ws=join(root,'workspace');await mkdir(ws,{recursive:true});const project=join(ws,'service-project');await mkdir(project)
 const session={id:'compat-session',header:{cwd:project}},ctx={sessions:new Map([[session.id,session]]),workingDirectory:{get:()=>project}}
 await mkdir(join(root,'legacy-data'),{recursive:true})
 const projects=evaluationProjects(ctx,join(root,'project-index')),catalogs=createCaseCatalog(join(root,'legacy-data')),records=createCaseRecords(join(root,'legacy-data','model-deployment-case-records'))
 const projectInfo=await projects.resolve(session.id),catalog=await catalogs.active(projectInfo.key),projectKey=projectInfo.key
 const cfg='compat_chat';await writeFile(join(root,'legacy-data','allowed-model-configs.json'),JSON.stringify([cfg]))
 let actualCalls=0
 const service=createEvaluationService({rootDir:join(root,'legacy-data','model-deployment-evaluations'),platform:'linux',executeRun:async()=>{actualCalls++;return{failure:'invalid-fixture'}}})
 const bindings=evaluationBindings(service,new Map(),{catalogs,projects,records,templatePath:builtinWorkbookPath})
 const chat=fakeChat();bindings.tool(chat);const tool=chat.toolsMap.get('run_ascend_evaluation')
 const legacyPreview=await tool.execute({action:'coverage',modelConfig:cfg},{agent:{session}})
 const modelScope='__project__',manual={method:'manual',state:'completed',note:'fixture evidence',operator:'split-test',verdict:'passed',executedAt:new Date().toISOString()}
 const identity={action:'record_case',caseId:catalog.cases[0].id,modelConfig:modelScope,catalogVersion:catalog.version,record:manual,confirmed:true}
 await tool.execute(identity,{agent:{session}})
 const projectScope={key:projectKey}
 const managed=managedCoverage(catalog,[],cfg,await records.list({projectKey,catalogVersion:catalog.version,modelConfig:modelScope}))
 const digest=createHash('sha256').update(JSON.stringify(legacyPreview)).digest('hex')
 const taskStore=openTaskStore({directory:join(root,'legacy-data','model-deployment','tasks')})
 const plan={model:'fixture/model',version:'v0.30.0',topology:'colocated',scripts:[]}
 const task=taskStore.createTask({mode:'mock',model:plan.model,plan});taskStore.recordApproval(task.id,{step:'prepare',planVersion:1,detail:{fixture:true}})
 const runs=await service.list(session.id),versions=await catalogs.active(projectKey),files={records:await records.list({projectKey,catalogVersion:versions.version,modelConfig:modelScope}),serviceRuns:runs,managed}
 const before={coverageDigest:digest,runCount:runs.length,manualCount:files.records.length,managedCovered:managed.covered,task:taskStore.snapshot(task.id)}
 service.dispose();taskStore.close()
 const testing=await modules('testing'),deployment=await modules('deployment')
 const newRecords=(await testing.at('case-management.js')).createCaseRecords(join(root,'legacy-data','model-deployment-case-records'))
 const newCatalog=(await testing.at('case-catalog.js')).createCaseCatalog(join(root,'legacy-data'))
 const newProjects=(await testing.at('evaluation-project.js')).evaluationProjects(ctx,join(root,'project-index'))
 const newService=(await testing.at('evaluation.js')).createEvaluationService({rootDir:join(root,'legacy-data','model-deployment-evaluations'),platform:'linux',executeRun:async()=>{actualCalls++;throw Error('should not execute')}})
 const newBindings=(await testing.at('evaluation-api.js')).evaluationBindings(newService,new Map(),{catalogs:newCatalog,projects:newProjects,records:newRecords,templatePath:builtinWorkbookPath})
 const newChat=fakeChat();newBindings.tool(newChat);const newTool=newChat.toolsMap.get('run_ascend_evaluation')
 const afterPreview=await newTool.execute({action:'coverage',modelConfig:cfg},{agent:{session}})
 const afterRecords=await newRecords.list({projectKey,catalogVersion:versions.version,modelConfig:modelScope})
 const afterManaged=managedCoverage(await newCatalog.active(projectKey),[],modelScope,afterRecords)
 const newTaskStore=openTaskStore({directory:join(root,'legacy-data','model-deployment','tasks')}),afterTask=newTaskStore.snapshot(task.id)
 const after={coverageDigest:createHash('sha256').update(JSON.stringify(afterPreview)).digest('hex'),runCount:(await newService.list(session.id)).length,manualCount:afterRecords.length,managedCovered:afterManaged.covered,task:afterTask}
 for(const field of ['coverageDigest','runCount','manualCount','managedCovered'])if(before[field]!==after[field])throw Error(`legacy/new mismatch ${field}: ${before[field]} vs ${after[field]}`)
 if(JSON.stringify(before.task.task)!==JSON.stringify(after.task.task)||JSON.stringify(before.task.events)!==JSON.stringify(after.task.events))throw Error('deployment task/event history changed between versions')
 await newRecords.append({projectKey,catalogVersion:versions.version,modelConfig:modelScope},catalog.cases[1].id,{...manual,note:'added by split test'})
 const postSplit=(await records.list({projectKey,catalogVersion:versions.version,modelConfig:modelScope}));if(postSplit.length!==2)throw Error('legacy package could not read split-plugin writes')
 newService.dispose();newTaskStore.close()
 process.stdout.write(JSON.stringify({before:{manuals:before.manualCount,covered:before.managedCovered,runs:before.runCount,taskEvents:before.task.events.length},after:{manuals:afterRecords.length,covered:afterManaged.covered,runs:after.runCount,taskEvents:after.task.events.length},rollbackReadable:postSplit.length,actualInferenceCalls:actualCalls,legacyPackage:'fixture monolith checkout',splitPackages:packages??['workspace prototype']},null,2)+'\n')
} finally {await rm(root,{recursive:true,force:true})}
