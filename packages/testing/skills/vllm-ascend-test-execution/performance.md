# AISBench 在线性能测试：并发、吞吐与延迟

使用 [vLLM Ascend v0.30.0「执行性能评估」](https://docs.vllm.ai/projects/ascend/zh-cn/v0.30.0/developer_guide/evaluation/using_ais_bench.html#2-aisbench) 的 `--mode perf`，从本次 `performances/` 下的产物取数。不是精度 `--mode all`，也不是服务端累计计数的前后差。纯文本用 GSM8K（性能专用模板）或 AIME 2024；图文用 TextVQA（`textvqa_gen_base64`），每个请求包含问题和对应图像。此 AISBench 分支不提供固定长度、指定前缀或自动并发摸高。定长合成输入、目标输出及单/多前缀缓存对照使用独立的[定长测试手册](fixed-prefix.md)，不要用自然题目替代定长负载。

## 复用精度评测准备

`run_ascend_evaluation(action:'options')` 返回当前会话的 `performance` 能力、评测机、受信模型配置和数据集。没有 `performance` 表示当前插件不支持，不用精度模式代跑。复用[精度手册](accuracy.md)中的 AISBench checkout、venv、CLI、API 依赖、SSH 登记、数据根目录及已核对的服务 ID 和统一入口。仅在缺项时按同一版本 README 准备；安装、下载需要单独授权，不部署或重启模型。确认性能任务配置存在、评测账号可读、服务支持流式响应。GSM8K 同时需要 train 和标准 test（测量使用 test）；AIME 2024 使用原 30 题。

## TextVQA 图文负载

官网命令 `ais_bench --models vllm_api_stream_chat --datasets textvqa_gen_base64 --summarizer default_perf --mode perf` 测的是图文流式生成。工作台用绑定实际服务入口的受信聊天配置派生流式配置，而不是直接使用示例的模型地址。服务须能在同一请求中接收文本与一张 base64 图像；仅有 `/v1/models` 响应不能证明该链路可用。

数据准备：按[所用 AISBench 版本的 TextVQA 说明](https://github.com/AISBench/benchmark/blob/48cd5261f602f0e7975af6b4e3a2f96a17e8fa9d/ais_bench/benchmark/configs/datasets/textvqa/README.md)在评测机的数据根目录下准备 `ais_bench/datasets/textvqa/`：

```text
textvqa/
├── textvqa_json/textvqa_val.jsonl            # 题面：question / question_id / image
├── textvqa_json/textvqa_val_annotations.json # 标注（不打分也要，加载器会读）
└── train_images/<image 字段的 basename>.jpg   # JPEG 原图，4 B ≤ 单张 ≤ 4 MiB
```

插件只取前 N 条：按 jsonl 顺序复制前 N 行、这些行的标注和图片到私有快照，再把 `image` 重写成快照内的绝对路径。所以**严格来说只要前 N 张图**；`data/textvqa/train_images/x.jpg` 这类官方相对写法会按 basename 重挂到 `train_images/`，不必改写 jsonl，也不必建软链。整套下载只是省心。

**提交前先做这一步只读核对**：缺任何一项都会在 `phase: preflight` 直接失败并返回「性能数据预检失败」，此时不会向模型发请求，也不要用重跑试探。

```bash
DS=<数据根>/ais_bench/datasets/textvqa   # 数据根 = AIS_BENCH_DATASETS_CACHE，或 AISBench checkout 根
wc -l "$DS/textvqa_json/textvqa_val.jsonl"          # 行数须 ≥ numPrompts
ls "$DS/textvqa_json/textvqa_val_annotations.json"  # 须存在且覆盖前 N 个 question_id
ls "$DS/train_images" | wc -l                       # 须覆盖前 N 条用到的图片
```

来源与体量：HuggingFace `maoxx241/textvqa_subset`，整套 val 为 4984 题、3157 张去重原图、约 870 MB。`huggingface.co` 不通时改用 `hf-mirror.com` 同一仓库的 `resolve/main/<path>` 逐文件拉取（32 并发约 15 分钟）。首次准备属于「下载/整理数据」，先说明来源、体积和耗时并取得同意；`/tmp` 常是 tmpfs，重启或清理会丢数据，复跑前确认还在。仅有配置模板不等于已有数据，不自动下载。

示例：「用 GLM 的 TextVQA 测图文性能，并发 1、请求 2，先预览。」对应 `plan(testType:'performance',dataset:'textvqa',modelConfig:<受信配置>,concurrency:1,numPrompts:2)`。预览不发送图像；正式测量会把图像和题面发送至所选服务，不额外预热。缺图、数据未准备或模型不支持图像时，不改用纯文本，也不沿用上次 GSM8K 的负载授权。结果表示该批图文请求的吞吐与延迟，不衡量 OCR 或答题准确率。

## 如何判断本次覆盖哪些性能用例

`plan` 给出当前清单中各性能条目的 `matched` / `unmatched`（在 `performancePlan` 下），包括编号、标题和依据。核对时列出匹配项和不匹配原因。匹配数是**拟验证数**，不是新增覆盖数；同一编号重复运行只计一次。没有匹配也可以独立测量，但新增覆盖为 0。内置 `PERF-001` 要固定输入长度，不能用自然长度的真实题目替代。

为**已启用的自定义五列或七列清单**登记规则：先 `catalog` 读取用例原文；仅当全部要求都可表达时，才提出规则。用 `rule_preview(catalogVersion:<当前版本>,caseId:<编号>,performanceRule:<规则>)` 生成新版本，不改当前清单。不从 Excel 的“结果”自动提取阈值，不将额外环境、固定输出长度、时长、实际 RPS 或峰值并发要求简化成并发上限。向用户展示原文、负载、指标单位、阈值（或仅测量）及影响；确认后才 `activate(catalogVersion:<规则预览返回的完整版本>,confirmed:true)`。启用会切换整个项目清单，旧版运行不会追认；启用规则不等于授权运行。

例如规则 `{"dataset":"gsm8k","inputLength":"natural","concurrency":4,"numPrompts":32,"metrics":["request_throughput","ttft_p95"]}` 表示按真实题目长度、最多同时 4 请求、总计 32 个请求，仅测量请求吞吐和首 token 延迟 P95。可加 `modelConfig` 限定配置；已明确门槛时才加如 `"thresholds":[{"metric":"ttft_p95","op":"<=","value":500}]`。时间单位 ms，吞吐单位 req/s 或 token/s。模态随数据集确定（TextVQA 为图文）。

正式运行只绑定启用版本中匹配的条目。工作台按成功请求数、产物来源、指标与单位逐条核验：通过、未达标、仅测量都说明用例已执行并有证据；失败、中断、缺失证据不计覆盖。`status(runId)` 查看单条证据，`coverage(modelConfig)` 查累计及运行编号。

## 核对负载、确认、运行

1. 明确模型、评测机、数据集、整数并发上限 `concurrency`（1–64）和正式请求数 `numPrompts`（不少于并发，最多 GSM8K 1319、AIME 2024 30、TextVQA 32（插件单次图文负载上限，不是数据集大小））。只问缺项。并发是最多同时在途的请求，不是 RPS，也不是已测得的实际并发。输出上限及采样策略沿用受信模型配置；真实题目不保证 token 长度固定。比较不同并发时保持模型、数据、样本数、生成参数及其他服务负载一致。
2. `plan(testType:'performance',dataset:'gsm8k',modelConfig:<受信配置>,concurrency:4,numPrompts:32)` 只预览，记录完整 `catalogVersion`。向用户核对在线服务和资源影响。工作台仅在评测机派生单次流式模型配置，不修改精度配置；不额外发预热请求。
3. 用户明确确认这组负载后，用 `start` 提交同样的 testType、dataset、modelConfig、concurrency、numPrompts、完整 catalogVersion、location、SSH 时的 target 及 confirmed:true。不要用 SSH 手工压测；不要因跟踪中断自动重跑。精度和性能共享会话执行锁。工作台「性能测试」提供相同的表单和确认。
4. 用 `status(runId)` 报告运行状态、成功/失败请求数、请求吞吐（req/s）、输出吞吐（token/s）、流式首 token 延迟 TTFT 和端到端延迟 E2E（ms，按实测分位数）。仅报有产物证据的指标；缺失、失败、超时或版本不兼容不报零。本模式不产生准确率，不计入精度覆盖，也不自动覆盖要求约定输入长度的 `PERF-001`。
5. 工作台「性能测试 · 本会话记录」会按中文名列出同一批数字：请求吞吐、输出吞吐、首 token 延迟 P50/P95、端到端延迟 P50/P95，以及成功/失败请求数；聊天里的结论要与它一致。若卡片显示「尚无实测指标」，先看状态与 `phase`：`running` 表示还没跑完，`incomplete`/`failed` 表示没有可用产物，不要据此推断性能。

示例：「用现有 GLM 服务和 GSM8K 测性能，并发 4，正式请求 32，先给我看计划。」此时只预览，不启动。
