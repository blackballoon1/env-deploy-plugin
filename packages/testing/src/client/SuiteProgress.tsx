import type {Run} from './TestingPanel'
import {groups} from './suite-tables'

const duration=(seconds:number)=>seconds<60?`${seconds} 秒`:`${Math.floor(seconds/60)} 分 ${seconds%60} 秒`

export function SuiteProgress({run,compact=false}:{run?:Run;compact?:boolean}){
  if(!run?.suiteProgress||!['running','stopping'].includes(run.status))return null
  const {suiteProgress:p,suiteLive:live,performance:plan}=run
  const rows=run.suiteResult?.rows??[]
  const measured=live?.completed??0,warm=live?.warm??0
  const done=rows.reduce((n,r)=>n+r.count+(r.warmupNum??0),0)+measured+warm
  const total=plan?.total
  const adaptive=plan?.suite?.strategy==='sla'
  const scope=adaptive?'预算使用':run.batchId?'子任务':'总进度'
  const percent=total?Math.floor(100*done/total):null
  const title=total?`${scope} ${done}/${total} · ${percent}%`:`已核验 ${rows.length} 批`
  const bar=total?<progress style={{display:'block',width:'100%',accentColor:'var(--blue)'}} aria-label={scope} max={total} value={done}/>:null
  if(compact)return <small>{title}{bar}</small>
  const now=Date.now()
  const stale=live&&now-Date.parse(live.updatedAt)>=120000&&run.phase==='evaluating'
  const elapsed=(now-Date.parse(run.createdAt))/1000
  const eta=total&&!adaptive&&!stale&&!run.stopRequestedAt&&done>=3&&done<total&&elapsed>0?
    Math.ceil(elapsed*(total-done)/done):null
  const levels=Array.isArray(plan?.suite?.levels)?plan.suite.levels.filter(Number.isInteger):[]
  const verified=new Set(rows.filter(r=>!r.warm).map(r=>r.c))
  return <section className="prefix-insight" aria-label="性能测试进度">
    <strong>{title} · 含预热</strong>
    {bar}
    <p>并发 {p.c} · {groups[p.group]??p.group} · 第 {p.round} 轮 · 已核验 {rows.length} 批</p>
    <p>{p.warmupNum?<>预热 {warm}/{p.warmupNum} · </>:null}{p.warm?'预热':'正式'} {measured}/{p.count}
      {live?.completed!=null&&<> · 成功 {measured-(live.failed??0)} · 失败 {live.failed} · 剩余 {p.count-measured}</>}</p>
    <progress aria-label="当前批次请求" max={p.count} value={measured}/>
    {live?.rate!=null&&<p>暂计输出 {live.rate} tok/s（含预热耗时） · TTFT P95 {live.ttft} ms</p>}
    <p>{adaptive?'摸高可能提前结束，百分比仅表示预算使用量':eta?`按当前平均速度预计还需 ${duration(eta)}`:'剩余时间未知'}</p>
    {levels.length>1&&<p>{levels.map(c=><span key={c} style={{display:'inline-block',marginRight:10}}>
      {c} 并发 · {c===p.c?'执行中':verified.has(c)?'已测':adaptive?'待定':'等待'}
    </span>)}</p>}
    {stale?<p className="tc-warning">超过 2 分钟未收到新增请求结果，请检查长请求或评测机连接。</p>:
      <small>{live?.completed!=null?`最近上报 ${new Date(live.updatedAt).toLocaleTimeString()} · 运行数据待核验`:'等待请求结果上报'}</small>}
  </section>
}
