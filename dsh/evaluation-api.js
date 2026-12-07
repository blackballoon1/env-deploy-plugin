import { datasetConfigs } from './evaluation.js'

const name = 'run_ascend_evaluation'
const brief = r => ({runId:r.runId, status:r.status, phase:r.phase, dataset:r.dataset, modelConfig:r.modelConfig,
  metrics:r.metrics.slice(0,3).map(({metric,value})=>({metric,value})),
  ...(r.evidence && {samples: { expected: r.evidence.expected, valid: r.evidence.valid, correct: r.evidence.correct }}),
  ...(r.error && {note:r.error})})
const workbenchRun = r => ({...r, logs:r.logs.slice(-5).map(line => line.slice(0, 300)), metrics:r.metrics.slice(0, 40)})
const ownerId = id => {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9][\w.:-]{0,199}$/.test(id)) throw new Error('需要有效的当前 DSH 会话。')
  return id
}
export function evaluationBindings(service, targets) {
  const options = owner => {
    const sshTargets = targets.get(owner) ?? []
    return {sshTargets, allowedTargets: sshTargets.map(machine => machine.target), localAvailable: service.localAvailable, modelConfigs:service.configs?.() ?? [], datasets:service.datasets?.() ?? Object.keys(datasetConfigs).filter(id => id !== 'livecodebench')}
  }
  return {
    tool(ctx) {
      return ctx.tools.register({name,description:'在已部署模型上用 AISBench 跑 GSM8K、AIME 等数据集精度/accuracy 测试（包括部署后续测，请先加载 vllm-ascend-test-execution，无需用户点名）。options 查当前会话评测机和受信配置，start 后台真实评测，status 查结果。仅返回摘要，详细结果见测试工作台。',
        parameters:{type:'object',required:['action'],additionalProperties:false,properties:{
          action:{type:'string',enum:['options','start','status']},confirmed:{type:'boolean'}, location:{type:'string',enum:['local','ssh']},target:{type:'string'},modelConfig:{type:'string'},dataset:{type:'string',enum:Object.keys(datasetConfigs)},runId:{type:'string'},
        }},output:{schema:{type:'object',additionalProperties:true},render:(_args,result)=>[{type:'text',text:JSON.stringify(result)}]},
        async execute({action,runId,...input},{agent,signal}) {
          signal?.throwIfAborted()
          const owner=ownerId(agent?.session?.id)
          if(action==='options') return options(owner)
          if(action==='status') {
            const run=runId?await service.get(owner,runId):(await service.list(owner))[0]
            return run?brief(run):{status:'not-found'}
          }
          if(action!=='start') throw new Error('未知评测操作。')
          const settings=options(owner)
          if(!settings.modelConfigs.includes(input.modelConfig)) throw new Error('没有可用的受信模型配置，请先查看测试工作台。')
          if(input.confirmed!==true) throw new Error('用户明确要求运行后才可启动评测。')
          return brief(await service.start(owner,{...input,confirmed:true},settings))
        }})
    },
    async resource(request) {
      const json=(value,status=200)=>Response.json(value,{status,headers:{'cache-control':'no-store'}})
      try {
        const url=new URL(request.url)
        if(request.method==='GET') {
          const owner=ownerId(url.searchParams.get('sessionId'))
          return json({...options(owner),runs:(await service.list(owner)).slice(0,30).map(workbenchRun)})
        }
        if(request.method!=='POST') return json({error:'不支持的方法'},405)
        if(request.headers.get('origin')!==url.origin || !/^application\/json(?:;|$)/i.test(request.headers.get('content-type')??'')) return json({error:'需要同源 JSON 请求。'},403)
        if(Number(request.headers.get('content-length'))>4096) return json({error:'请求过大。'},413)
        const raw=await request.text(); if(raw.length>4096) return json({error:'请求过大。'},413)
        const {sessionId,...input}=JSON.parse(raw), owner=ownerId(sessionId)
        return json({run:await service.start(owner,input,options(owner))},202)
      } catch(error) {return json({error:String(error.message).slice(0,240)},400)}
    },
  }
}
