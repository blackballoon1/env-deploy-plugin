import type {Job} from './Soak'
import type {Point} from '../../../shared/ResourceTrends'
import type {ReportDocument,Curve} from './report-reports'

const time=(at:number)=>new Date(at).toLocaleString('zh-CN',{hour12:false})
const value=(n?:number|null)=>typeof n==='number'&&Number.isFinite(n)?String(+n.toFixed(4)):'—'

export function soakReport(job:Job,history:Record<string,Point[]>,status:string):ReportDocument{
  const c=job.config, service=history['服务']??[]
  const nodes=c.nodes.map((node,i)=>({key:node.role+' · '+node.target,label:node.role+' 节点 '+(i+1)}))
  if(!c.nodes.some(node=>node.target===c.load.target))nodes.push({key:'打流机 · '+c.load.target,label:'打流机'})
  const sections:ReportDocument['sections']=[]
  const success=job.completed?((job.completed-job.failed)*100/job.completed).toFixed(2)+'%':'—'
  sections.push({heading:'任务概览',notes:[
    '创建于 '+time(job.created)+' · '+(job.ended?'结束于 '+time(job.ended):'尚未确认结束，以下为导出时已记录的数据'),
    '最近请求进度更新于 '+(job.last?time(job.last):'—')
  ],tables:[
    {headers:['固定并发','每轮请求数','输出上限（token）','计划时长（秒）','采样周期（秒）','忽略 EOS'],
      rows:[[value(c.parallel),value(c.number),value(c.output),c.seconds===0?'手动停止':value(c.seconds),value(c.interval),c.ignoreEos?'是':'否']]},
    {headers:['当前轮次','已完成请求','成功','失败','成功率','累计告警数'],
      rows:[[value(job.round),value(job.completed),value(job.completed-job.failed),value(job.failed),success,value(job.alertCount)]]}
  ]})
  if(job.alerts.length)sections.push({heading:'最近异常',notes:['按时间倒序，最多保留最近 100 次异常采样。'],tables:[
    {headers:['时间','来源','异常详情'],rows:job.alerts.map(a=>[time(a.at),a.name==='服务'?'服务':nodes.find(n=>n.key===a.name)?.label??'节点',a.text])}
  ]})
  const charts:Curve[]=[]
  for(const [key,title] of [['qps','请求吞吐（req/s）'],['ttft','TTFT P50（ms）'],['tpot','TPOT P50（ms）']] as const){
    if(service.filter(p=>Number.isFinite(p[key])).length>=2)
      charts.push({title:title+' · 横轴为采样序号',points:service.map((p,i)=>({c:i+1,v:p[key]??null}))})
  }
  sections.push({heading:'服务性能',charts,notes:service.length?
    ['健康探测 100 表示 HTTP 200，0 表示失败。吞吐和延迟按采样窗口统计。']:['暂无服务采样。'],
    tables:service.length?[{headers:['序号','采样时间','吞吐（req/s）','TTFT P50（ms）','TPOT P50（ms）','失败率（%）','健康探测'],
      rows:service.map((p,i)=>[String(i+1),time(p.at),value(p.qps),value(p.ttft),value(p.tpot),value(p.errorRate),value(p.health)])}]:[]})
  for(const {key,label} of nodes){
    const points=history[key]??[]
    sections.push({heading:label+' · 资源采样',notes:points.length?[]:['暂无节点采样。'],tables:points.length?[{
      headers:['采样时间','CPU（%）','内存（%）','卡号','HBM（%）','AICore（%）','设备健康'],
      rows:points.flatMap(p=>(p.devices?.length?p.devices:[undefined]).map(d=>[
        time(p.at),value(p.cpu),value(p.ram),value(d?.id),value(d?.hbm),value(d?.utilization),d?.health||'—'
      ]))
    }]:[]})
  }
  return {title:'裸机高并发长稳测试报告',subtitle:'导出时间',generated:time(Date.now()),
    summary:['模型 '+c.model+' · '+status,'覆盖所选任务全部时间范围。历史数据按时间分桶，每桶保留最后一次采样。缺失值以 — 表示。'],
    sections,footnotes:['节点按配置顺序编号。中断轮只计已读取的请求，测试结束不代表 SLA 达标。']}
}
