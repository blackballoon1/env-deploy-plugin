# POC 测试 · 已部署服务评测

`dsh-plugin-ascend-test` 独立提供「POC 测试」入口（`/model-testing/`），可管理用例、覆盖证据、精度与性能评测。只测已有服务无需安装部署包。长稳使用内置单并发定频执行器，支持分窗报告与连续错误提前停止，详见[长稳手册](skills/vllm-ascend-test-execution/stability.md)。

0.1.2 起，在「POC 测试」标题右侧点 **··· → 检查更新**，或发送「更新测试插件」。点「立即更新」只填入当前插件的更新草稿，核对后手动发送。

## 安装与首次验收

1. 从[最新正式版](https://github.com/blackballoon1/env-deploy-plugin/releases/latest)取得 `dsh-plugin-ascend-test.tgz` 和同批 `SHA256SUMS`，核对哈希。已安装可用[一句话更新](https://github.com/blackballoon1/env-deploy-plugin/blob/master/docs/插件使用指南.md)。
2. 确认无进行中的写入，备份 profile、清单、评测及人工记录，停用旧 `dsh-plugin-poctest`、`dsh-plugin-model-deployment`。完全退出 Desktop 后在制品目录执行（Web 请在 Host 上替换为实际 profile）：

```sh
dsh plugin --profile desktop add ./dsh-plugin-ascend-test.tgz --offline
```

3. 离线安装需预备依赖缓存。重启对应 Host，确认包为 `active`，打开「POC 测试」，不登记机器也可查看内置用例。插件不会自动安装 AISBench 或下载数据集。
4. 已有无鉴权模型服务时，可先在「评测机」登记 Linux SSH 目标，到「测试执行 → 性能测试 → 文本性能测试」填写地址并识别模型。直连无需配置 AISBench。使用 AISBench 时可选 Linux Host 本地环境或已登记的 SSH 评测机。评测端准备 Python、AISBench、服务配置及数据；Host 通过 `DSH_AISBENCH_MODEL_CONFIGS` 或允许清单授权配置短名，必要时用 `DSH_AISBENCH_CWD` 指定评测端工作目录。
5. 直连先预览重复提示词，并发 1、预热 0、正式请求 2。使用 AISBench 时先要求「只预览 GSM8K 性能，并发 1、请求 2，不启动」。核对目标、配置、数据和清单后另行确认运行。按运行 ID 检查成功与失败数、指标及产物，不能把预览当作通过。

## 在 SSH 评测机上准备 AISBench 和数据集

登记评测机后可直接要求「只检查评测环境，列出 GSM8K 缺项」。内置检查和正式评测不需要开启运维，也不需要部署插件。SSH 授权按会话绑定，不继承部署授权。凭据默认只存内存，Windows Host 可主动选择「记住登录」并由当前系统账户加密保存。插件重载或 Host 重启后，在原会话点击「重新连接」或手动登记，运维需另行开启。

需要 AI 在远端安装依赖或准备数据时，在「POC 测试 → 评测机」为目标机器点 **开启运维**（默认关闭）。这会允许当前会话以该 SSH 账号执行命令、传输文件和运行脚本，不会自动安装。先核对来源、版本、目标目录和脚本，再确认执行。按[环境准备指引](skills/vllm-ascend-test-execution/accuracy.md#ssh-评测机运维)核验完成后点 **关闭运维**。撤销授权会中断跟踪，不保证远端进程停止。

## 从清单到报告

1. 在「用例管理」选择模型统计范围，展开「规划待测项」。相同负载合并，规则未确认或无法自动核验的条目单列。预填精度批次或逐组核对性能参数，不会自动发送请求。
2. 在精度或性能页选择评测端，按需检查工具环境。只读检查不安装依赖、执行模型配置或调用模型接口。探测成功不代表正式预检通过。
3. 性能测试中的「批量性能与混合队列」可将已关联用例预填为有序负载，也可按预设生成多输入长度和并发矩阵。执行前核对整批预算；精度前置只保证已核验，不保证业务达标。任务中心可复用负载重新预览。精度多选后先预览再确认。批次在 Host 上串行运行，关闭页面无需重新提交。建议将不支持完整核验的数据集单独运行。任务中心可停止后续项目，不能终止当前推理。失败或证据不完整会停止后续；支持远端跟踪的 SSH 批次在 Host 重启后可回原会话重新连接或登记同一评测机，尝试恢复。先核实原运行，避免重复提交。
4. 提供 vLLM、SGLang 等 OpenAI 兼容服务地址或 ModelArts 地址，点「识别模型」后预览负载。对话做性能摸高时，使用 [llm-serving-perf 的 DSH 适配版](skills/llm-serving-perf/SKILL.md)。直连使用已登记的 SSH 评测机，可免配模型映射和 Host 工作目录。性能页可选 AISBench 自然长度、内置三组定长对照、SLA 并发摸高或 EvalScope 重复提示词与 AIME 2024 真实题面。EvalScope 适配 `evalscope[perf]==1.16.0`、Python ≥3.11，映射模式需在 Host 指定 `DSH_EVALSCOPE_CWD` 和可选 `DSH_EVALSCOPE_PYTHON`（均为评测机绝对路径）。模型目录映射、无鉴权直连与流式 usage 要求见[评测 Skill](skills/vllm-ascend-test-execution/SKILL.md)。ACSBench 等未接入工具仅可登记已有外部报告。
5. 「测试报告」基于本会话已加载的运行记录，核对指标证据并按已知参数分组；相同参数不代表同一硬件或模型版本。可导出脱敏 JSON 或将分析摘要插入对话，草稿不会自动发送。同页「报告导出」提供离线 HTML 模型上架验收报告和测试结果明细。明细支持单页签 Excel、Word、图片版 PDF 和包含结构化摘要及 SHA-256 校验和的脱敏证据包。低频巡检单独勾选后附加。高并发打流与其他任务在「任务中心」和「测试报告」按时间混排，从详情独立导出 Excel。验收率按本次运行计次，不能代替按清单 ID 去重的项目覆盖率。

## EvalScope 多场景性能测试

固定并发或多档曲线可在对话中一次预览多个场景。例如：「同一评测机和服务，分别测无共享前缀和单前缀共享 90%，每组并发 8、16，每档正式请求数为并发的 3 倍。只预览，不启动。」核对两个主任务、四个子任务、144 次正式请求及另计的预热请求。SLA 自动摸高请单独预览。

确认后按场景和档位串行执行。每档使用 EvalScope 原生预热，默认次数等于该档并发，预热不计入正式指标。报告默认展示八项核心指标，可按需展开详细指标后导出。在「任务中心 → 本会话任务」点击模型名展开各档，选择「汇总报告」查看本场景。要导出全部档位，在「测试报告」选择主任务。E2E 吞吐包含输入和输出，输出吞吐仅统计生成的 token。复用条件和停止范围见[场景批次说明](skills/vllm-ascend-test-execution/evalscope-suite.md#多场景批次)。

## 源码开发

在仓库根目录用 Node.js 24 运行 `npm ci --ignore-scripts`、`npm run build:testing`。交付前指定新的空目录为 `SPLIT_OUTPUT` 并运行 `npm run verify:packages`。

仓库文档：[安装、离线与回退](../../docs/插件使用指南.md) · [测试实操](../../docs/user/测试插件使用指南.md) · [联动](../../docs/user/部署与测试联动指南.md) · [常见问题](../../docs/user/常见问题.md)。独立包内可查[评测 Skill](skills/vllm-ascend-test-execution/SKILL.md)。

### 精度报告中的版本与量化对比

管理员可在 Host 的 `allowed-model-configs.json` 数组中登记 `{"name":"demo_chat","modelId":"demo","modelVersion":"v1.2","quantization":"W8A8"}`。后两项可选，限 1 至 64 个字符，以英文字母或数字开头，其余可含英文字母、数字和 `._+-`。精度任务提交时记录标签，历史记录不补填。

在「测试报告」选择一轮精度结果，再从「多模型 / 配置横向对比」选择对照轮。模型标识和版本均已登记且一致时，可区分量化方式变化与配置、量化方式同时变化。差值按选中轮减对照轮计算。标签来自管理员登记，归因前还需核对实际部署、推理参数及错题原始回答。
