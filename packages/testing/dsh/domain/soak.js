import {serviceEndpoint,validServiceModel} from './evalscope-suite.js'

export const roles=['P','D','混部','网关']
const ranges={parallel:[1,4096],number:[1,100000000],output:[1,1048576],seconds:[0,31536000],
  interval:[5,3600],stall:[10,86400],reserve:[1,1048576],rise:[1,100],degrade:[1,1000],failures:[1,100]}
export function soakConfig(raw,targets){
  const config={number:1000000,interval:30,stall:180,reserve:10,rise:10,degrade:50,failures:3,ignoreEos:false,...raw}
  if(!validServiceModel(config.model)||typeof config.ignoreEos!=='boolean'||typeof config.file!=='string'||
     !/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,119}\.jsonl$/.test(config.file))throw Error('请核对模型和样本文件名。')
  for(const [key,[min,max]] of Object.entries(ranges)){
    if(!Number.isSafeInteger(config[key])||config[key]<min||config[key]>max)throw Error(key+' 范围为 '+min+'–'+max)
  }
  if(config.number<config.parallel||config.stall<config.interval)throw Error('每轮请求数须覆盖并发，无进展阈值须覆盖采样周期。')
  const url=serviceEndpoint(config.url)
  if(url.includes('/v2/infer/'))throw Error('此模式仅支持裸机服务。')
  const base=new URL(url).origin
  const health=config.health||base+'/health'
  if(typeof health!=='string'||!health.startsWith(base+'/')||!/^\/[a-zA-Z0-9_/-]{1,128}$/.test(health.slice(base.length)))throw Error('健康接口须为同源无鉴权地址。')
  const find=target=>{
    const row=targets.find(t=>t.target===target)
    if(!row?.bindingId)throw Error('请先在本会话登记打流机和全部监控节点。')
    return {target,hostname:row.hostname,port:row.port,bindingId:row.bindingId}
  }
  if(!Array.isArray(config.nodes)||!config.nodes.length||config.nodes.length>128)throw Error('请选择监控节点。')
  const seen=new Set()
  const nodes=config.nodes.map(({target,role})=>{
    if(!roles.includes(role)||seen.has(target))throw Error('节点重复或角色无效。')
    seen.add(target)
    return {...find(target),role}
  })
  if(!nodes.some(n=>n.role!=='网关')||nodes.some(n=>n.role==='P')!==nodes.some(n=>n.role==='D'))throw Error('请选择混部节点或同时选择 P、D 节点。')
  return {...Object.fromEntries(Object.keys(ranges).map(k=>[k,config[k]])),url,health,model:config.model,
    file:config.file,ignoreEos:config.ignoreEos,load:find(config.target),nodes}
}

export function serviceAlerts(event,state,config){
  const alerts=[]
  if(event.health!=null){
    state.errors=event.health===0?(state.errors||0)+1:0
    if(state.errors>=config.failures)alerts.push('健康探测连续失败')
  }
  if(event.missing)alerts.push('未读取到请求进度')
  if(event.stalled)alerts.push('请求完成数长时间无变化，检查服务或采集')
  if(event.errorRate>0)alerts.push('窗口内有失败请求')
  if(event.qps>0&&event.ttft>0&&event.errorRate===0){
    state.base??=event
    if(event.ttft>state.base.ttft*(1+config.degrade/100)||
       state.base.tpot>0&&event.tpot>state.base.tpot*(1+config.degrade/100)||
       event.qps<state.base.qps*(1-config.degrade/100))alerts.push('较首个成功窗口性能下降')
  }
  return alerts
}
