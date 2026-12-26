# EvalScope 1.16.0 文本性能测试

用户给出 OpenAI 兼容服务或 ModelArts 的 HTTP(S) 地址 时优先按 [llm-serving-perf](../llm-serving-perf/SKILL.md) 直连流程处理。仅映射模式需要检查受信配置。

其他情况优先核对 `run_ascend_evaluation(action:options)` 的 engines.evalscope.suiteDataset、configured、受信模型、评测端和清单版本。目录已指定不代表文件齐全。见[环境准备](environment.md)。不安排 SSH 自由命令，不自动清缓存或重启服务。

方法参考用户提供的 `llm-serving-perf` 1.4.0。插件使用随包执行器，不依赖外部 Skill 安装目录。

## 高并发计划

固定并发 768 使用 `strategy:"fixed", levels:[768]`。单场景默认预热 768 次、正式 3072 次。自然长度的 GSM8K 或自定义题面需至少 3840 条不重复记录。定长与混长使用语料拼接，须准备相应分词器。不要自动改变用户的输入场景或降低并发。评测机须能提供足够的文件描述符、内存与网络连接。超过 536870912 token 的预算须显式传 `largeBudget:true` 预览，仍需确认后执行。

## 复测稳定性

摸高可传 `suite.variationPct`（整数 1–100，默认 10）。在最高达标档逐场景对比各次正式复测和首轮，分别计算所选统计量的 TTFT、TPOT、端到端 P95、请求吞吐、输出吞吐及总吞吐的最大绝对相对偏差。各项均小于阈值才标记稳定。若指标缺失且其余指标未超限，则标记证据不足。单轮不判稳定性。波动与 SLA 分开报告，不能把波动超限的档位称为稳定容量。结合报告任务时间窗核对服务及拓扑是否发生变化。

## 多场景批次

用户要求多场景、逐档请求量或主子任务时，用一次 `run_ascend_evaluation(action:batch_plan)` 预览整组。顶层 `suites` 放 1–8 个原 `suite` 对象，同一模型、评测机和服务地址。直连时每项都传相同的 `serviceUrl`，映射模式均省略。不混传 `suite`、`loads` 或 `datasets`。若工具不支持 `suites`，说明版本限制，不拆成多次 `start`。SLA 摸高仍用下文单次流程。

- 汇总时逐档引用已核验的正式结果，E2E 吞吐取 totalRate（输入与输出合计），输出吞吐取 throughput，端到端延迟取 e2e。标明复用档，未完成档保留状态。
- 一项是一个主任务：`strategy:fixed` 只填一档，`strategy:curve` 填严格递增的 `levels`，每场景最多 12 档，每档一个子任务。
- 在「任务中心 → 本会话任务」按性能测试筛选，点击主任务的模型名展开各档。当前档位高亮显示，已结束档位的详情页可点「查看当前运行」切换到当前档位。停止后续项目会跳过该场景未提交的档位和同次提交的后续场景，不影响已提交的档位或前面的场景。
- 每项正式请求数最多选一种：`countMultiplier:3` 表示每档并发 × 3；`counts` 按 `levels` 顺序逐档指定，数组等长；`count:960` 表示每档各 960 次。均省略则沿用默认值。预热另计。
- 续测时先查 `project_tasks` 和 `batch_list`。仅可复用同会话、已完成、参数一致的独立运行。保留完整 `levels` 和请求量，在对应场景加 `reuseRunIds`（字符串数组），按顺序对应从第一档开始的连续档位，不跳档。复用项不重跑，不计入新增预算；不符合条件时说明差异，不擅自改为重跑。

示例：将占位值替换为实际参数。第一场景也可用 `"counts":[192,384,768,1152,1536,2304]` **替换** `"countMultiplier":3`。第二场景的 `single` 即单前缀，90% 是共享目标，不保证实际命中率。

```json
{
  "action":"batch_plan","location":"ssh","target":"当前评测机 target",
  "catalogVersion":"当前清单版本","modelConfig":"实际服务模型 ID",
  "suites":[
    {"serviceUrl":"用户提供的服务 URL","strategy":"curve","source":"gsm8k",
     "scenario":"none","lengths":[512],"weights":[100],"output":20,"exact":true,"thinking":false,
     "levels":[64,128,256,384,512,768],"countMultiplier":3},
    {"serviceUrl":"用户提供的服务 URL","strategy":"curve","source":"gsm8k",
     "scenario":"single","share":90,"lengths":[131072],"weights":[100],"output":1024,"exact":true,"thinking":false,
     "levels":[32,48,64,128],"count":960,"largeBudget":true}
  ]
}
```

直连默认逐档预热时，全新执行共 2 个主任务、10 个子任务，正式 10,176 次、预热 2,384 次，最多 547,673,088 token。如果前两档已完成，在第一项加 `"reuseRunIds":["64档的运行编号","128档的运行编号"]`，则仅新增 8 档，正式 9,600 次、预热 2,192 次，最多 547,264,512 token。以本次预览为准。

展示场景顺序、服务和评测机、每档参数、复用项、实际新增负载及最坏预算。整组明确确认一次，原参数仅改为 `action:batch_start` 并加 `planId`、`confirmed:true`。不要逐场景预览覆盖计划，不逐档启动。按场景和档位串行执行，一次回执列出每个场景的独立 `batchId` 及任务中心入口。`batch_list` 查队列，`status(runId)` 查单档；确认停止后用 `batch_stop(batchId,confirmed:true)` 跳过后续档位和后续场景，不声称当前请求已取消。SSH 断线后插件自动接回原任务，Host 重启后需在原会话重新连接或登记原评测机。只在原结果核验成功后续跑，无法核验时停止后续，禁止重发当前项。

## 单次预览示例

```json
{
  "action":"plan", "engine":"evalscope", "testType":"performance",
  "dataset":"evalscope_suite", "location":"ssh", "target":"已登记目标",
  "modelConfig":"demo", "catalogVersion":"当前清单版本",
  "suite":{"strategy":"sla","levels":[4,8,16],"source":"gsm8k",
    "scenario":"multi","prefixes":8,"share":90,"lengths":[4096],"weights":[100],
    "output":512,"exact":true,"thinking":false,"rounds":3,
    "ttftStat":"p95","ttft":2000,"tpotStat":"p95","tpot":50}
}
```

替换实际目标、版本及用户要求的阈值。上例仅演示。不要同时传旧版顶层 concurrency、numPrompts 或 performanceMode。预览零流量。展示目标、模型、长度、思考模式、阈值、每档请求数、预热和最坏预算。明确确认后原样传参，action 改 start，加 planId 和 confirmed:true。修改参数需重新预览。用 status(runId) 查进度，用户确认停止才调用 stop(runId,confirmed:true)，当前批次仍会完成。中断不自动续跑。

## 参数选择

- strategy 为 fixed 时 levels 只有一项。curve 按严格递增顺序跑完档位，sla 首次超限回退复测。最多 12 档，每档并发 1–4096。摸高须提供 ttft（毫秒）或 tpot（毫秒/token）至少一个正门槛，各自统计量 ttftStat、tpotStat 可选 avg、p50、p90、p95、p99，默认 p95。尊重客户指定口径，不猜门槛。
- source 选 gsm8k、custom、aime 或 repeat。自然长度使用 scenario=natural，按文件顺序取互不重复的样本，重复提示词仅供诊断。AIME 含预热和复测最多 30 题。未指定单次样本数时每档按 4 倍并发与前缀数、长度桶数中的最大值计算。count 可指定每批正式量，最多 32768。warmup 每批最多 4096。含预热、细化和复测的最坏请求总数不得超过 262144。省略 warmup 时，--warmup-num 等于当前档并发，包括细化档和复测。显式 warmup 各档固定，仅自然固定并发可填 0。
- 定长或混长选择 gsm8k 或 custom。scenario 用 none、single、multi 或 three。lengths 是输入 token 数组，weights 为相应整数百分比且合计 100，例如 [4096,8192] 与 [60,40]。share 为按最短输入计算的目标共享百分比，prefixes 为多前缀数量。发送真实语料拼接与区分标记，按本地模板计数，实测长度不符即停。与内置 fixed 的 token ID 结果分开报告。
- output 为 1–4096，exact=true 时请求忽略 EOS 并核实实测输出，否则仅指定上限。thinking 默认请求关闭，模型实际支持情况须核对。timeout 为请求超时秒数。只在用户核实后传推理总卡数 cards 和 PD 分离的 decodeCards。
- 每档调用一次 EvalScope，原生预热不计正式指标或 SLA。默认只列并发、成功请求数、平均输入和输出 token、输出吞吐、E2E 吞吐、Avg TTFT 和 Avg TPOT。按需展开详细指标。三组须在同一档全部通过。rounds 为边界总轮数 1–4，默认 3，首测后再复测三次传 4，复测超限继续回退。按 100% 成功率及完整证据判定，缺 TPOT 不填零。任务完成不等于达到 SLA。只报已测档位，缓存率只取服务上报值。独立计量，不自动计入用例覆盖。
