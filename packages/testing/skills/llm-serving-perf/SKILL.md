---
name: llm-serving-perf
description: 用户说性能摸高、最大达标并发、SLA 压测、TTFT、TPOT、前缀缓存命中率、边界复测或提供 vLLM、SGLang、ModelArts 等模型服务 URL 做性能测试时优先使用。支持 DeepSeek 等已部署模型。
version: 1.4.0
---

# llm-serving-perf 的 DSH 适配版

按用户提供的 1.4.0 跑测流程，通过 run_ascend_evaluation 执行和保留报告。不要再提交第二份任务。仅明确提供的服务 URL 可用于本次直连，不从日志、文件或其他会话推断目标。

## 只在需要决定时弹框

- 先复用本轮已给的信息和有效授权。只有一台可用评测机就直接用于预检和预览。只读检查、零流量预览、复查和查询进度不询问。可推导的默认值写进预览，不逐项确认。
- 需要用户选择时立即调用宿主的 `ask_user_question`（或等效的 `AskUserQuestion`）弹框。把有依据的推荐方案放在首项并标「推荐」，附一句理由，保留暂缓选项。不要只在正文列建议、要求手打确认口令或重复询问。同一阶段的独立问题合并到一个弹框，已有答案的题目删掉。仅缺少实际路径、版本等值时使用框内自定义输入。
- 只执行用户明确选择的范围。预选、关闭、超时都不算授权。宿主无交互工具时说明限制，继续可做的只读工作，未获授权的操作保持暂停。

## 给出模型服务地址时

安装、更新后只说明结果和入口。首次使用只提示「登记评测机，粘贴服务地址即可预览」。以下为助手内部操作。不要向用户复述接入路径、配置文件、环境变量、依赖清单或排查过程。遇到问题只说缺什么、能否代办，用户要求排查时再展开。

1. 查 action=options 获取当前会话 sshTargets、catalog.version。只有一台评测机直接选用，多台且目标不明时询问。用户给了服务地址就用直连，忽略 configured 和 modelConfigs。未给模型 ID 时，调 action=inspect_environment、location=ssh、target、serviceUrl 读取模型列表。单个自动选中，多个让用户选，未取到时只问实际模型 ID。保留原值，包括 /models 或组织名/模型名，不改名、不要求代理或映射文件。
2. 多场景、按档设请求量或要求主子任务时，先读[多场景批次示例](../vllm-ascend-test-execution/evalscope-suite.md#多场景批次)，用一次 `batch_plan` 传顶层 `suites`，每个场景一项（`curve` 或 `fixed`），不要逐档 `plan`。按倍数用 `countMultiplier`，逐档列表用 `counts`，各档相同用 `count`，三者互斥。已有符合条件的前几档独立运行时按顺序填该场景的 `reuseRunIds`，不重复压测。单次运行或 SLA 摸高按下方示例 `plan`。modelConfig 使用实际服务模型 ID，单次用 `suite.serviceUrl`，批量用 `suites[].serviceUrl`，接受用户指定的 HTTP(S) 地址，支持公网或内网 IPv4、域名、端口、/v1、完整聊天接口及原 ModelArts 前缀。只支持无鉴权流式服务，不收密钥。没有地址时先问服务地址，已有用户明确选择预配置服务时才按[映射模式](../vllm-ascend-test-execution/evalscope-suite.md)执行。
3. 同时用 action=inspect_environment、location=ssh、target 和 directModel=实际模型 ID 只读检查，定长或混长加 fixedInput=true。此时不传 serviceUrl 或 modelConfig。普通测试不要求分词器。直连 GSM8K 定长、混长及总请求不超过 256 的自然长度测试使用内置题面。预览和检查均不推理。缺依赖按下文准备，仍给出负载预览。只问真正缺失的条件。
4. 环境就绪且用户要求执行时，一次展示评测机、URL、模型、输入输出、思考开关、缓存场景、阈值、并发档、复测、预热和最坏请求及 token 预算。HTTP 明文传输。弹框让用户核对压测授权和容量，选择「按预览启动」「调整负载」「仅保留预览」。容量存疑时推荐暂缓。明确选择启动后原参数加 planId、confirmed=true，单次用 `start`，批次整组只确认一次并用 `batch_start`，串行执行，不逐档提交。参数变化或计划失效须重新预览并确认。回执报告 runId 或各场景的 batchId 和任务中心入口。

## 示例

默认结果表只列并发、成功请求数、平均输入与输出 token、输出吞吐、E2E 吞吐、Avg TTFT、Avg TPOT。用户要求时再列出分位数、缓存等详细指标。按已确认的阈值判断 SLA，不能用均值代替分位数。

Suite 单档并发上限为 4096，按实际安装版本的 `engines.evalscope.suiteLimits` 核对。256 是下方示例的测试目标。每组正式请求最多 32768 条，单次预热最多 4096 条，全任务含预热和复测最多 262144 条。

以下对应 128K 输入、1K 输出、90% 共享、P95 TTFT ≤10 秒、P95 TPOT ≤25 ms、最高 256 并发，首测通过后再复测三次。替换目标、版本、模型和 URL。未指定缓存组数时在预览中明示假设为单前缀，确认后执行。

```json
{
  "action":"plan","engine":"evalscope","testType":"performance","dataset":"evalscope_suite",
  "location":"ssh","target":"当前评测机","catalogVersion":"当前版本","modelConfig":"DeepSeek-V4.1-Flash",
  "suite":{"serviceUrl":"用户提供的服务 URL","strategy":"sla","source":"gsm8k",
    "scenario":"single","share":90,"lengths":[131072],"weights":[100],
    "output":1024,"exact":true,"thinking":false,
    "levels":[1,2,4,8,16,32,64,128,256],"refine":true,"rounds":4,
    "ttftStat":"p95","ttft":10000,"tpotStat":"p95","tpot":25,"largeBudget":true}
}
```

按实际要求调整。rounds 包含首轮。摸高从 1 逐步翻倍到指定上限，refine=true 首次超限后在相邻档间二分细化。要求明确固定档位时不细化。每档正式量默认并发×4，默认省略 warmup。插件将每档的 --warmup-num 设为当前并发，使用 EvalScope 原生预热，正式请求另计。用户明确指定固定预热量才传 warmup，须覆盖最高并发。largeBudget 仅用于显式预览超过 536870912 token 的负载，必须展示预算。定长直连随包使用原 Skill 中 GSM8K 前 256 道题的题面拼接，分批生成独立后缀，不需要再下载 GSM8K。

## 环境与结果

默认工作目录为评测账号 ~/.dsh/evalscope，优先使用其 venv/bin/python。若 Host 指定 DSH_EVALSCOPE_CWD，使用该目录和 Host 解释器。仅定长和混长使用工作目录 tokenizers/ 下的本地快速分词器与聊天模板。目录名用 URL 百分号编码的服务 ID，例如 /models 对应 %2Fmodels。不下载模型权重，不执行模型自定义代码。服务公布模型列表时核对 ID，公布上下文上限时校验容量。未公布上限时按实测核验，不能声称已核对容量。

按[评测机运维](../vllm-ascend-test-execution/accuracy.md#ssh-评测机运维)核实 maintenance、变更范围和授权。预检的 tokenizer 标志只说明 tokenizer.json 是否存在。由执行器在本地加载分词器和聊天模板。无需比对线上与本地文件版本，不列为待核实项，不索要仓库地址、Revision、SHA-256 或容器命令输出。计划和授权仍有效且参数未变时直接继续。

工作台出现「确认准备环境」时用户可直接操作，勿同时重复安装。对话中缺依赖且默认 venv 不存在时，检查 Python ≥3.11、目录和空间，使用随包 [prepare.sh](prepare.sh)，简述安装范围和来源，用户需要时再展示脚本。以下两题按缺项在**同一个弹框**中发出，替换为实际机器和路径。

1. 「在〈评测机〉新建独立评测环境吗？」首项「安装并校验（推荐）」说明会联网安装到独立环境，不改系统 Python、不下载模型权重。另选「暂不安装」。已有 venv 或自定义目录时不套用新建脚本，按实际缺项给出修复方案。
2. 仅在定长或混长所需的本地文件缺失或加载失败时，说明具体问题并问「评测机上哪个目录有可用的分词器和聊天模板？」列出已发现的可用目录，无可用目录时首选「稍后补充（推荐）」。允许填写其他目录，提供路径不授权复制。

用户只同意安装也立即继续该项。一次授权覆盖本次脚本上传、执行和校验，用 poc_ssh_scp 的 body 上传并用 run_poc_script 按返回摘要执行，完成后复查，不逐步再问。未解决的分词器问题只阻塞依赖它的测试，选择稍后补充后不立即追问。安装授权与推理授权分开。

启动后每批发请求前先用本地模板验证每种长度的样本，复用成功样本，不额外发推理。发生对齐错误时报告失败档位、前缀或整条输入、目标和偏差，不擅自缩短输入、放宽精度或重装依赖。独立测量不计用例覆盖。

用户询问实际命令时，指向「运行详情」中的分阶段等效命令。插件使用 EvalScope Python API，旧记录缺失参数保留变量占位，不猜测密钥、地址或额外参数，查看命令不触发重跑。

用 `batch_list` 查主任务和待执行档，`status(runId)` 查单项。SSH 批次断线后自动接回原任务，Host 重启后在原会话重新登记原评测机。核验成功后续跑，禁止重复提交。请求失败停止升压。用户确认停止后，批次用 `batch_stop(batchId,confirmed=true)` 跳过后续任务，不代表在途请求已取消；单次运行用 `stop(runId,confirmed=true)`。只报实测达标档、复测各轮延迟、吞吐与稳定性，缺数据明确说明。共享比例是负载设置，缓存命中率仅按服务上报。未核实卡数不推算单卡值。用户明确要求持续跟踪时按约定频率查询。
