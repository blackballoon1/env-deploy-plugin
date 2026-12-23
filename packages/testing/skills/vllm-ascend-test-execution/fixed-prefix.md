# 定长上下文与前缀缓存对照（不是 AISBench 自然数据集）

适用于合成定长输入、目标输出、单/多共享前缀、TTFT/TPOT、缓存命中率与单卡吞吐。执行器直接向受信 vLLM 服务的 `/v1/completions` 发 token ID 流式请求，不依赖 EvalScope kit。默认只测一个并发档，不是精度、缓存架构探测或长稳测试。要按 SLA 自动提高并发，走[有上限的并发爬升](sla-ramp.md)，不要把普通单档任务循环重跑。

1. `options` 查 `performance.fixedPrefix`、可用评测机和受信模型配置。旧 host 没有此能力时不改用 GSM8K 或手动 SSH 发流量。确认服务支持 completion token ID、流式输出及最终 usage；评测机的受信模型配置须指向同一模型和本地 tokenizer。服务 `/v1/models` 必须列出同名模型并报告正整数 `max_model_len`；缺失或上下文不足在推理前停止。需要本地 `tokenizer.json`。Python 缺少 `tokenizers` 时，执行器自动从 BPE、WordPiece、WordLevel 或 Unigram 词表读取 ID 并排除 added_tokens。长输入的流式请求读超时为 600 秒。如默认 `python3` 不在正确环境，可由管理员在 Host 配置 `DSH_AISBENCH_FIXED_PYTHON` 为评测机上可信解释器的绝对路径。不要自动安装、切换目标或清空服务缓存。
2. 核对计划：`testType:'performance', performanceMode:'fixed_prefix'`；不要传真实数据集。明确 `location`、SSH 时的 `target`、`modelConfig`。`1K=1024 token`，因此 `128K–1K` 为 `inputTokens:131072,outputTokens:1024`；服务上下文需至少 132096 token。目标输出不等于实测输出。并发是上限，不是 QPS。只有用户核实了参与推理的物理卡数才传 `cardCount` 与 `cardCountSource:'user_confirmed'`，不从 TP、评测机设备数推断。
3. 用 `plan` 生成零流量预览。例如 `action:'plan', testType:'performance', performanceMode:'fixed_prefix', location:'ssh', target:<已登记评测机>, modelConfig:<受信配置>, inputTokens:131072, outputTokens:1024, concurrency:8, numPrompts:16, multiPrefixes:8`。`numPrompts` 是**每组**的正式请求数。在示例中会按顺序跑无共享、单共享、8 个共享前缀，总计 48 个正式请求；另外预热 1+8 个前缀，每个预热输入同长、目标输出 1 token。正式请求上限之外还有预热成本。每组使用不同数据，不修改服务端缓存策略。输入和输出、组数、并发和评测机都应向用户展示并确认，避免在繁忙服务直接开跑。
4. 用户明确同意该次负载后，原样带回参数、`planId`、完整 `catalogVersion` 和 `confirmed:true` 调 `start`。查询 `status(runId)`。参数修改或预览过期需重新 `plan`、重新确认；发生错误先查原运行，不自动重跑。核对 `performancePlan` 拟绑定的用例编号与差异，按[用例管理手册](case-management.md)逐场景验证已启用规则；无匹配为独立测量，不追认历史结果，不覆盖自然题目。

## 报告怎么读

- `none` 不构造公共长前缀；`single` 与 `multi` 分别共享 1 个或多份前缀，每份占单条输入 `floor(0.9 × inputTokens)`。这是**配置比例**，不是实测缓存命中率。比较条件是相同的输入/目标输出、请求数、并发和服务配置，不代表单前缀=片上、多前缀=外置缓存。
- 实测缓存命中率用正式请求可归因的缓存 token 数除以对应输入 token 数，不推断缓存层级；后端未返回可归因证据时显示「未采集」，不能用共享比例、延迟改善或其他租户的全局计数代替。
- TTFT 反映至首个有效流式输出的延迟；TPOT 用首末有效输出的时间差除以实际输出 token 数减一。流式块可能含多个 token，这是客户端观测口径，不是服务端逐 token 跟踪。报告均值与 P95；不足两个 token 时 TPOT 不可用。
- 每组按正式测量窗口计算 QPS、输出吞吐、逻辑总吞吐（实际输入+输出）、单卡**输出**吞吐；预热不计入。逻辑总吞吐包含复用的输入，不等于硬件实际重算 token 数。报告成功/失败数，区分目标长度、实际长度和长度达标比例。缺项不填 0，失败或部分成功不能作完整对照或达标结论。
