# EvalScope 1.16.0 文本性能测试

用户给出 ModelArts 公网 IPv4 服务 URL 时优先按 [llm-serving-perf](../llm-serving-perf/SKILL.md) 直连流程处理。仅映射模式需要检查受信配置。

其他情况优先核对 `run_ascend_evaluation(action:options)` 的 engines.evalscope.suiteDataset、configured、受信模型、评测端和清单版本。目录已指定不代表文件齐全。见[环境准备](environment.md)。不安排 SSH 自由命令，不自动清缓存或重启服务。

方法参考用户提供的 `llm-serving-perf` 1.4.0。插件使用随包执行器，不依赖外部 Skill 安装目录。

## 复测稳定性

摸高可传 `suite.variationPct`（整数 1–100，默认 10）。在最高达标档逐场景对比各次正式复测和首轮，分别计算所选统计量的 TTFT、TPOT、端到端 P95、请求吞吐、输出吞吐及总吞吐的最大绝对相对偏差。各项均小于阈值才标记稳定。若指标缺失且其余指标未超限，则标记证据不足。单轮不判稳定性。波动与 SLA 分开报告，不能把波动超限的档位称为稳定容量。结合报告任务时间窗核对服务及拓扑是否发生变化。

## 预览示例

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

- strategy 为 fixed 时 levels 只有一项。curve 按严格递增顺序跑完档位，sla 首次超限回退复测。最多 12 档，每档并发 1–256。摸高须提供 ttft（毫秒）或 tpot（毫秒/token）至少一个正门槛，各自统计量 ttftStat、tpotStat 可选 avg、p50、p90、p95、p99，默认 p95。尊重客户指定口径，不猜门槛。
- source 选 gsm8k、custom、aime 或 repeat。自然长度使用 scenario=natural，按文件顺序取互不重复的样本，重复提示词仅供诊断。AIME 含预热和复测最多 30 题。未指定单次样本数时每档按 4 倍并发与前缀数、长度桶数中的最大值计算。count 可指定每批正式量，最多 2048。定长、混长直连省略 warmup 时按当前档并发、前缀数和长度桶数的最大值预热。其余模式默认按最高并发覆盖前缀和长度桶。显式 warmup 各档固定，仅自然固定并发可填 0。
- 定长或混长选择 gsm8k 或 custom。scenario 用 none、single、multi 或 three。lengths 是输入 token 数组，weights 为相应整数百分比且合计 100，例如 [4096,8192] 与 [60,40]。share 为按最短输入计算的目标共享百分比，prefixes 为多前缀数量。发送真实语料拼接与区分标记，按本地模板计数，实测长度不符即停。与内置 fixed 的 token ID 结果分开报告。
- output 为 1–4096，exact=true 时请求忽略 EOS 并核实实测输出，否则仅指定上限。thinking 默认请求关闭，模型实际支持情况须核对。timeout 为请求超时秒数。只在用户核实后传推理总卡数 cards 和 PD 分离的 decodeCards。
- 每次预热和正式测量分别执行，预热不计 SLA。三组须在同一档全部通过。rounds 为边界总轮数 1–4，默认 3，首测后再复测三次传 4，复测超限继续回退。按 100% 成功率及完整证据判定，缺 TPOT 不填零。任务完成不等于达到 SLA。只报已测档位，缓存率只取服务上报值。独立计量，不自动计入用例覆盖。
