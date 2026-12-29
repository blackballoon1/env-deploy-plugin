import {useEffect,useState} from 'react'
import {reportState} from './report-model'
import {workbenchFetch} from './workbench-fetch'

export type JobSummary={
  id:string;created:number;status:string;model:string;completed:number;failed:number;alertCount:number
  parallel:number;output:number;seconds:number;file:string
}

export const soakStates:Record<string,string>={
  checking:'检查节点',running:'打流中',stopping:'等待停流回执',unknown:'跟踪中断，远端状态待核实',
  stopped:'已停止',completed:'已到时',low_disk:'磁盘空间不足',missing_data:'未找到合规样本',missing_evalscope:'未找到 EvalScope 1.16.0',
  unhealthy:'健康预检失败',evalscope_error:'打流进程异常',missing_summary:'轮次汇总缺失',no_success:'整轮无成功请求',
  incomplete_round:'轮次请求数不符',worker_error:'执行器异常',preflight_failed:'节点预检失败，未打流'
}
const statuses:Record<string,string>={checking:'running',running:'running',stopping:'stopping',completed:'completed',stopped:'cancelled',unknown:'incomplete'}

export function soakRecord(job:JobSummary){
  const status=statuses[job.status]??'failed'
  const load=`${job.parallel} 并发 · 输出上限 ${job.output} · ${job.seconds?job.seconds+' 秒':'手动停止'}`
  const summary=`已完成 ${job.completed.toLocaleString()} · 失败 ${job.failed} · 告警 ${job.alertCount}`
  return {id:job.id,time:job.created,mode:'高并发打流',model:job.model,dataset:job.file,load,summary,
    status,state:reportState(status),detail:soakStates[job.status]??job.status,attention:job.failed>0||job.alertCount>0}
}
export type SoakRecord=ReturnType<typeof soakRecord>
export type SoakListProps={soaks:SoakRecord[];onOpenSoak:(id:string)=>void}

export async function soakRequest(sessionId:string,operation:object,signal?:AbortSignal){
  const response=await workbenchFetch('./test-machines?'+new URLSearchParams({sessionId}),{
    method:'POST',headers:{'content-type':'application/json'},signal,
    body:JSON.stringify({sessionId,action:'soak',operation})})
  const result=await response.json()
  if(!response.ok)throw Error(result.error||'长稳操作失败')
  return result
}

export function useSoakRecords(sessionId:string|undefined,refresh:number){
  const [state,setState]=useState<{sessionId:string;records:SoakRecord[];error?:string}>()
  useEffect(()=>{
    if(!sessionId)return
    const controller=new AbortController()
    let timer:number
    async function load(session:string){
      try{
        const {jobs}=await soakRequest(session,{action:'status',listOnly:true},controller.signal)
        if(!controller.signal.aborted)setState({sessionId:session,records:jobs.map(soakRecord)})
      }catch(e){
        if(!controller.signal.aborted)setState(old=>({sessionId:session,records:old?.sessionId===session?old.records:[],error:String(e)}))
      }
      if(!controller.signal.aborted)timer=window.setTimeout(()=>load(session),10000)
    }
    void load(sessionId)
    return ()=>{controller.abort();clearTimeout(timer)}
  },[sessionId,refresh])
  return state?.sessionId===sessionId?state:undefined
}
