import {useState} from 'react'
import {reportModelLabel,acceptanceRates,cacheComparison,comparisonAxis,concurrencyCurve,plateauEvidence,fixedNames,groupNames,scaling,type CurvePoint,type ReportRow,type Scenario} from './report-model'

const n=(v:number|null|undefined)=>v==null?'未采集':v.toLocaleString('zh-CN',{maximumSignificantDigits:6})
const pct=(v:number|null)=>v==null?'不可算':`${n(v)}%`
const delta=(v:number)=>`${v>0?'+':''}${n(v)}`
const scopes=Object.keys(groupNames) as Scenario[]

export function Rates({row}:{row:ReportRow}){
  const a=acceptanceRates(row.acceptance)
  return a.total?<small>本轮绑定覆盖率 {pct(a.coverage)}（已核验 {a.covered}/{a.total}） · 验收通过率 {pct(a.passed)}（通过 {row.acceptance.passed}/{a.judged} 个已判定用例）</small>:null
}

function Curve({points,anchor}:{points:CurvePoint[];anchor:ReportRow}){
  const [metric,choose]=useState('输出吞吐')
  const options=new Map(points.flatMap(p=>p.metrics.map(m=>[m.label,m.unit] as const)))
  const unit=options.get(metric)
  const limit=metric===fixedNames.ttftMeanMs?anchor.limits?.ttftMeanMs:metric===fixedNames.tpotMeanMs?anchor.limits?.tpotMeanMs:undefined
  const values=points.map(p=>p.metrics.find(m=>m.label===metric)?.value)
  const present=values.filter((v):v is number=>v!=null)
  const max=Math.max(...present,limit??0),last=points.at(-1)!.concurrency,first=points[0].concurrency
  const x=(i:number)=>first===last?250:24+452*(points[i].concurrency-first)/(last-first)
  const y=(v:number)=>114-92*v/(max||1)
  const knee=plateauEvidence(points)
  const rising=knee?.时延.filter(p=>p.后档>p.前档).map(p=>p.指标)??[]
  return <>
    <label>并发曲线指标<select value={metric} onChange={e=>choose(e.target.value)}>{[...options].map(([k,u])=><option key={k} value={k}>{k}（{u}）</option>)}</select></label>
    <figure className="rc-plot"><figcaption>{metric} · {unit}　纵轴 0 至 {n(max)}{limit!=null&&<span className="rc-failed">　虚线：SLA ≤ {n(limit)} {unit}</span>}</figcaption>
      {present.length>1?<svg viewBox="0 0 500 132" role="img" aria-label={`并发上限与${metric}，实测点见下表`}>
        <line x1={24} x2={476} y1={114} y2={114} stroke="var(--border-strong)"/>
        {limit!=null&&<line x1={24} x2={476} y1={y(limit)} y2={y(limit)} stroke="var(--red)" strokeWidth={2} strokeDasharray="5 4"/>}
        {values.map((v,i)=>{
          const prev=values[i-1]
          return v==null?null:<g key={i}>
            {prev!=null&&<line x1={x(i-1)} x2={x(i)} y1={y(prev)} y2={y(v)} stroke="currentColor" strokeWidth={2}/>}
            <circle cx={x(i)} cy={y(v)} r={4} fill={limit!=null&&v>limit?'var(--red)':'currentColor'}><title>并发 {points[i].concurrency} · {n(v)} {unit}</title></circle>
          </g>
        })}</svg>:<p>有效档位不足两档，不连线。</p>}
      <div><span>并发 {first}</span>{last!==first&&<span>并发 {last}</span>}</div>
    </figure>
    <div className="rc-scroll"><table><thead><tr><th>并发上限</th>{points.map(p=><th key={p.concurrency}>{p.concurrency}</th>)}</tr></thead>
      <tbody><tr><th>{metric} ({unit})</th>{points.map((p,i)=><td key={p.concurrency} className={p.selected?'rc-active':''}>{n(values[i])}</td>)}</tr></tbody></table></div>
    {knee?<section className="prefix-insight" aria-label="吞吐与时延联查">
      <strong>并发 {knee.并发.join(' → ')} · 首次出现输出吞吐持平或下降</strong>
      {[knee.吞吐,...knee.时延].map(p=><div key={p.指标}>{p.指标} · {n(p.前档)} → {n(p.后档)} {p.单位}</div>)}
      <p>{rising.length?`${rising.join('、')} 同时上升。建议复测这两档，并采集同一时段的排队时长和设备利用率。`:knee.时延.length?'所列时延未升高。建议重复测量两档，检查吞吐波动。':'缺少同口径时延，请补采两档时延。'}仅凭这两档无法确定硬件瓶颈或容量上限。</p>
    </section>:<p>{points.length<2?'档位不足。':'已测相邻档内未发现可确认的输出吞吐持平或下降。'}</p>}
  </>
}

function Samples({row,peer}:{row:ReportRow;peer?:ReportRow}){
  if(!row.samples)return null
  const scale=peer&&comparisonAxis(row,peer)==='物理卡数'
  const misses=row.samples.filter(s=>s.exceeded.length)
  return <>
    {row.limits&&<p className={misses.length?'rc-failed':''}>平均 TTFT ≤ {n(row.limits.ttftMeanMs)} ms，平均 TPOT ≤ {n(row.limits.tpotMeanMs)} ms/token。{misses.length?`首次超限：${misses.map(s=>`并发 ${s.concurrency} ${groupNames[s.scenario]} ${s.exceeded.map(k=>`${fixedNames[k]} ${n(s.values[k])}`).join('、')}`).join('；')}`:'已测档均达标，更高档未知。'}</p>}
    <strong>缓存与单卡吞吐 · 同档对照</strong>
    <div className="rc-scroll"><table><thead><tr>{['并发','场景','缓存命中率','输出 token/s','单卡 token/s','吞吐变化','平均 TTFT 变化','平均 TPOT 变化',...(scale?['小卡数 → 大卡数','加速比','扩展效率']:[])].map(h=><th key={h}>{h}</th>)}</tr></thead>
      <tbody>{row.samples.map(s=>{
        const diff=cacheComparison(row,s),v=s.values
        const eff=peer&&scale?scaling(row,peer,s.scenario,s.concurrency):null
        return <tr key={`${s.scenario}-${s.concurrency}`}><th>{s.concurrency}</th><td>{groupNames[s.scenario]}</td><td>{v.cacheHitRate==null?'未采集':pct(v.cacheHitRate)}</td><td>{n(v.outputTokensPerSecond)}</td><td>{n(v.outputTokensPerSecondPerCard)}</td>
          {diff?Object.values(diff).map((d,i)=><td key={i}>{pct(d)}</td>):<td colSpan={3}>基准</td>}
          {scale&&(eff?<><td>{eff.基准卡数} → {eff.对照卡数}</td><td>{n(eff.加速比)}×</td><td>{pct(eff.扩展效率百分比)}</td></>:<td colSpan={3}>无可比实测值</td>)}</tr>
      })}</tbody></table></div>
    <small>变化 = 相对同档无共享的增减，时延下降为改善。命中率只取请求级缓存计数，不能由吞吐推断。{row.cards?`本轮按用户确认的 ${row.cards} 张物理卡折算。`:'卡数未经确认，不折算。'}{scale?'扩展效率 = 同场景同档输出吞吐倍数 ÷ 卡数倍数。':'需选择仅物理卡数不同的记录才能计算扩展效率。'}</small>
  </>
}

export function Insights({rows,anchor,scenario,onScenario,peer,onPeer}:{rows:ReportRow[];anchor:ReportRow;scenario:Scenario;onScenario:(s:Scenario)=>void;peer?:ReportRow;onPeer:(id:string)=>void}){
  const points=concurrencyCurve(rows,anchor,scenario)
  const matches=rows.filter(r=>comparisonAxis(anchor,r))
  const label=(r:ReportRow)=>`${reportModelLabel(r)} · ${r.evaluator} · ${r.load} · ${new Date(r.time).toLocaleString('zh-CN')}`
  return <>
    <Rates row={anchor}/>
    <details><summary>测试环境及版本快照</summary><dl>
      {['模型配置','模型标识','模型版本','量化方式','工具与模式','评测端','清单版本','样本版本','模板修订','最大上下文','配置摘要','物理卡数'].map(k=><div key={k}><dt>{k}</dt><dd>{k==='评测端'?anchor.evaluator:String(anchor.criteria[k]??'未记录')}</dd></div>)}
    </dl><small>仅含运行时保存的字段。未记录的硬件、部署和工具版本不以当前环境补填。</small></details>
    {anchor.thresholds?.map(t=><p key={t}>精度门槛 ≥ {n(t)}% · 实测较门槛 {delta(anchor.metrics[0].value-t)} 个百分点</p>)}
    <label>多模型 / 配置横向对比<select value={peer?.id??''} onChange={e=>onPeer(e.target.value)}><option value="">{matches.length?'选择一轮对照':'暂无单变量可比记录'}</option>{matches.map(r=><option value={r.id} key={r.id}>{comparisonAxis(anchor,r)} · {label(r)}</option>)}</select></label>
    <small>模型标识、版本和量化方式取自提交时的管理员登记。配置同时变化时，不能将差异单独归因于量化。</small>
    {peer&&<><p>对照：{label(peer)} · {comparisonAxis(anchor,peer)}不同。{comparisonAxis(anchor,peer)==='配置摘要'&&String(peer.criteria.配置摘要)}</p>
      <div className="rc-scroll"><table><thead><tr><th>指标</th><th>选中</th><th>对照</th><th>选中 − 对照</th></tr></thead><tbody>
        {anchor.metrics.map(m=>{const v=peer.metrics.find(o=>o.label===m.label&&o.unit===m.unit)?.value
          return <tr key={m.label}><th>{m.label} ({m.unit})</th><td>{n(m.value)}</td><td>{n(v)}</td><td>{v==null?'不可比':`${delta(m.value-v)} ${m.unit==='%'?'个百分点':m.unit}`}</td></tr>})}
      </tbody></table></div></>}
    {points.length>0&&<><strong>并发与性能 · 实测档位</strong>
      <small>{anchor.limits?'仅选中轮次，平均 TTFT / TPOT 曲线显示各自门槛。':'仅并发不同的记录，同档优先选中轮，否则取该档最近一轮。'}连线只示趋势，未测档不作估算。</small>
      {anchor.samples&&<label>前缀场景<select value={scenario} onChange={e=>onScenario(e.target.value as Scenario)}>{scopes.map(k=><option key={k} value={k}>{groupNames[k]}</option>)}</select></label>}
      <Curve key={scenario} points={points} anchor={anchor}/>
      <Samples row={anchor} peer={peer}/>
    </>}
  </>
}
