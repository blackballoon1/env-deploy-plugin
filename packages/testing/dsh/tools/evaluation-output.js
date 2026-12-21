// Project only the chat view. Keep the canonical result and workbench evidence intact.
export const evaluationDescription = 'POC 测试：options 查评测机和模型，plan 零推理预览，明确确认负载后按原参数、清单版本和所需 planId 传 confirmed:true 启动 start。批量先 batch_plan 再确认 batch_start。提交后只报一次回执，默认结束本轮，不轮询或重跑。按需用 status(runId)、batch_list、project_tasks 查询。stop 和 batch_stop 须明确确认，仅停止后续请求或任务。清单启用、人工记录和原产物复核也须明确确认。精度、性能、长稳、用例与覆盖规则见 vllm-ascend-test-execution。'

const text = value => [{type:'text',text:value}]
const taskCenter = '进度见「POC 测试 → 任务中心」。'

export function renderEvaluation(args, result) {
  if (args?.action === 'batch_start' && result.batch?.batchId && result.batch.status === 'running') {
    const {batchId,items} = result.batch
    return text(`已提交后台批次 ${batchId}（${items.length} 项）。${taskCenter}`)
  }
  if (result.runId && result.status === 'running') {
    const subject = [result.modelConfig,result.dataset].filter(Boolean).join(' / ')
    if (args?.action === 'start') {
      const kind = result.stability ? '长稳' : result.performance ? '性能' : '精度'
      return text(`${subject} ${kind}测试已提交后台。运行编号：${result.runId}。${taskCenter}`)
    }
    if (args?.action === 'status') {
      const {completed,failed} = result.progress ?? {}
      const progress = Number.isInteger(completed) ? `已尝试 ${completed} 次${Number.isInteger(failed)?`，失败 ${failed} 次`:''}。` : ''
      const phase = {submitted:'已提交',preflight:'预检中',evaluating:'评测中',collecting:'汇总中'}[result.phase] ?? '运行中'
      const stop = result.stopRequestedAt ? '已请求停止，尚未确认结束。' : ''
      return text(`${subject}（${result.runId}）：${phase}。${progress}${stop}${taskCenter}`)
    }
  }
  if (args?.action === 'status' && result.runId && result.dataset && !result.performance && !result.stability
      && (!result.testType || result.testType === 'accuracy') && ['completed','failed','incomplete'].includes(result.status)) {
    const {runId,modelConfig,dataset,status,metrics,samples,caseCoverage,note} = result
    const state = {completed:'已完成',failed:'失败',incomplete:'结果待核验'}[status]
    const parts = [`${[modelConfig,dataset].filter(Boolean).join(' / ')}（${runId}）：${state}`]
    for (const {metric,value,unit} of metrics ?? []) {
      if (Number.isFinite(value)) parts.push(`${metric === 'accuracy' ? '准确率' : metric} ${value}${unit ?? ''}`)
    }
    if (Number.isInteger(samples?.valid)) parts.push(`有效样本 ${samples.valid}/${samples.expected ?? '未知'}，答对 ${samples.correct ?? '未知'}`)
    if (caseCoverage?.cases?.length) {
      const verdict = {passed:'达标',failed:'未达标',measured:'仅测量',unverified:'待核验'}
      const rows = caseCoverage.cases.slice(0,5).map(({id,status,threshold}) => `${id} ${verdict[status] ?? '待核验'}${Number.isFinite(threshold)?`（阈值 ${threshold}%）`:''}`)
      parts.push(rows.join('、'))
      if (caseCoverage.cases.length > rows.length) {
        const failed = caseCoverage.cases.filter(c => c.status === 'failed').length
        const pending = caseCoverage.cases.filter(c => !['passed','failed','measured'].includes(c.status)).length
        parts.push(`仅列前 5 条，共 ${caseCoverage.cases.length} 条，未达标 ${failed} 条，待核验 ${pending} 条，详见「测试报告」`)
      }
    }
    if (note) parts.push(note)
    return text(parts.join('；'))
  }
  if (args?.action === 'status' && result.runId && result.caseCoverage?.cases) {
    // Keep measured evidence, not the potentially long descriptions from Excel.
    const {cases,...coverage} = result.caseCoverage
    const rows = cases.map(({title,steps,preconditions,expectedResult,result,executedAt,...evidence})=>evidence)
    return text(JSON.stringify({...result,caseCoverage:{...coverage,cases:rows}}))
  }
  // Plans and other finished runs need their exact identifiers, metrics and verdicts.
  return text(JSON.stringify(result))
}
