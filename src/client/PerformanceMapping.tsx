type PlanEntry = {id:string;title:string;reason:string}
export type PerformancePlan = {matched:PlanEntry[];unmatched:PlanEntry[]}
export function readPerformancePlan(raw:unknown): PerformancePlan | undefined {
  // 后端在负载不合法时会显式返回 null；这与旧版后端不提供字段同样按“无预览”处理。
  if (raw === undefined || raw === null) return undefined // Older hosts only support standalone runs.
  const plan = raw as PerformancePlan
  const ids = new Set<string>()
  for (const rows of [plan?.matched,plan?.unmatched]) {
    if (!Array.isArray(rows)) throw Error('性能映射预览格式无效，无法核对用例。')
    for (const row of rows) {
      if (!row || ![row.id,row.title,row.reason].every(v=>typeof v==='string' && v.trim()) || ids.has(row.id)) throw Error('性能映射预览条目无效，无法核对用例。')
      ids.add(row.id)
    }
  }
  return plan
}
export function PerformanceMapping({plan}:{plan?:PerformancePlan}) {
  if (!plan) return <p>后端未提供性能用例映射预览；只能按独立测量核对，不声明覆盖。</p>
  return <div aria-label="性能用例映射"><strong>{plan.matched.length ? `拟验证 ${plan.matched.length} 条用例（待运行证据核验）` : '无匹配用例，预计新增覆盖 0 条'}</strong>{[...plan.matched.map(c=>({...c,label:'拟验证'})),...plan.unmatched.map(c=>({...c,label:'不匹配'}))].map(c=><p key={c.id}>{c.label}：{c.id} · {c.title} — {c.reason}</p>)}</div>
}
