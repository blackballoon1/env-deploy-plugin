# 混合批次与性能矩阵

仅使用 `run_ascend_evaluation`。EvalScope 多场景走[多场景批次](evalscope-suite.md#多场景批次)：`batch_plan` 和 `batch_start` 使用顶层 `suites`，每场景一个主任务。不要混传 `loads` 或 `datasets`。以下编排规则与预算上限仅适用于 `loads` 混合队列。

先查 `options`、`catalog`、`catalog_plan`，按用户指定的模型、评测位置和已启用清单核对。若工具参数中没有 `loads`，当前版本不支持混合队列，不要用多次 start 模拟一次授权。

## 编排

同一次提交在本会话任务中显示为一个主任务。通过「汇总报告」查看各子任务并导出单页签 Excel、Word 或 PDF。用例验收按实测证据判定，任务完成不代表全部用例通过。

- 同一批只用一个模型配置、评测端、项目和清单。按前后依赖排列 1–16 个不重复负载；相同设置合并。清单规划建议中的 `engine` 不传给子项。候选规则只供审核，不是可执行用例。内置摸高在定长负载上同时传入 `ramp:true`、`slaTtftMs`、`slaTpotMs`，并发为上限，按所有潜在档位计算预算。指定物理卡数和 EvalScope 仍须另行预览，保留原参数。前置精度的“完成”表示全量结果已核验，不表示达到业务门槛；要求达标才可继续时分批执行，先核对验收结果。
- `batch_plan` 传 `catalogVersion`、`modelConfig`、`location`、SSH 时的 `target`、`loads`。不同时传 `datasets` 或顶层 `engine`、`testType`。多输入长度 × 多并发先展开为明确的有序数组。示例仅展示 loads：

```json
[
  {"testType":"accuracy","dataset":"gsm8k"},
  {"testType":"performance","dataset":"aime2024","concurrency":2,"numPrompts":12},
  {"testType":"performance","performanceMode":"fixed_prefix","inputTokens":4096,"outputTokens":128,"multiPrefixes":2,"concurrency":4,"numPrompts":8}
]
```

- 精度限可核验全量 GSM8K、AIME 2024/2026。自然长度限 GSM8K、AIME 2024、TextVQA，沿用性能手册限制。定长单档是三组对照，不等同单一无共享测量。每组正式请求数须至少为多前缀数的两倍且不低于并发数。预热为单前缀一次、多前缀每个前缀一次。
- 展示预览返回的全量题数、性能正式请求与预热次数、定长目标 token（含预热，不含自然题集和精度）、每项参数及绑定编号和门槛。性能含预热不超过 4096 请求，定长总目标不超过 3200 万 token。超限先拆分计划；不能缩减用户要求后直接运行。

## 启动与恢复

明确确认整批消耗后，以同一组参数、预览的 `planId` 和 `confirmed:true` 调 `batch_start`。不得同时发起其他预览替换授权。按 `batch_list` 查看有序状态，`status(runId)` 核对单项证据。批次日志不是验收证据。每项前复核配置；SSH 断线后插件自动接回原任务，Host 重启后需在原会话重新连接或登记原评测机。只在原结果核验成功后续跑，无法核验时停止后续，禁止重发当前项。用户明确要求停止后续才用 `batch_stop(batchId,confirmed:true)`，不宣称当前请求已停止。断线先查批次记录，禁止直接重发。复用失败项、未提交项或全部时只提取负载，重新核实评测机、模型和清单，再预览确认。中断项不能当作未提交。
