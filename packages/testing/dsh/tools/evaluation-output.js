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
  if (args?.action === 'status' && result.runId && result.caseCoverage?.cases) {
    // Keep measured evidence, not the potentially long descriptions from Excel.
    const {cases,...coverage} = result.caseCoverage
    const rows = cases.map(({title,steps,preconditions,expectedResult,result,executedAt,...evidence})=>evidence)
    return text(JSON.stringify({...result,caseCoverage:{...coverage,cases:rows}}))
  }
  // Plans and other finished runs need their exact identifiers, metrics and verdicts.
  return text(JSON.stringify(result))
}
