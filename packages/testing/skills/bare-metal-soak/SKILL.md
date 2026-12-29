---
name: bare-metal-soak
description: 用 POC 测试插件对裸机推理服务做高并发长稳，复用 SLA 摸高档位循环 EvalScope 打流，查看全部 P/D、混部、网关节点的 CPU、内存、显存、NPU、服务健康和推理性能趋势，查询、恢复跟踪或停止。
---

## 选择场景

在「POC 测试 → 测试执行 → 长稳测试 → 高并发打流」或用 run_poc_soak 操作。低频、定时短探测走同页「低频巡检」。Standard 的 AK/SK 监控接口尚未接入，不收集凭据。仅使用当前 POC 会话的已登记机器和随包 Worker。不要通过部署插件或临时 Shell 启动。

## 预览与启动

1. 对齐服务、模型、部署拓扑、输入输出 token 数和模板。复用同场景 SLA 摸高的最高通过档，缺证据时先按用户指定并发或用 llm-serving-perf 摸高。例如 100K 输入、1K 输出、90% 命中、150 类前缀，TTFT P50 ≤ 10 s、TPOT P50 ≤ 20 ms，最高通过 512。长稳阶段默认只保持该并发与请求长度，复用小样本，不再构造百万条数据或控制命中率。
2. list_poc_test_evaluators 对照实例清单，逐台列出打流机、P、D、混部、网关及所有副本。缺机器先在「评测机」登记。每个物理服务器选一次，按实际角色填 P、D、混部、网关。打流机自动采 CPU、内存。仅选定节点会被监控，不能凭网关健康判定各后端可用。
3. 打流机 Linux 环境准备 evalscope[perf]==1.16.0。默认目录 ~/.dsh/evalscope，可由 Host DSH_EVALSCOPE_CWD 指定。解释器顺序为 Host 指定的 DSH_EVALSCOPE_PYTHON、工作目录 venv/bin/python、系统 Python。使用 soak-data/ 下已授权的普通 .jsonl 文件，每行非空文本或 OpenAI messages 数组，不嵌入请求参数、密钥或原始客户敏感数据。核对样本长度、服务上下文、磁盘空间与连接数。output 是上限，服务支持时按原策略设 ignoreEos。每轮会保存明细，长上下文占用可能很大，按小规模试跑估算预算。
4. 仅预览时调用以下计划，替换实际目标。seconds=0 表示手动停止，也可指定正秒数。默认健康检查使用同源 /health，可用 health 指定同源路径完整 URL。interval 为采样秒数，stall 为无进展秒数，failures 为连续探测失败次数，rise 为内存与显存涨幅百分点，degrade 为相对首个成功窗口的性能变化百分比，reserve 为磁盘保留 GiB。

```json
{"action":"plan","config":{"target":"load-target","nodes":[{"target":"prefill-target","role":"P"},{"target":"decode-target","role":"D"},{"target":"router-target","role":"网关"}],"url":"http://10.0.0.10:8000","model":"my-model","file":"prompts.jsonl","parallel":512,"number":1000000,"output":1024,"seconds":0,"interval":30,"stall":180,"failures":3,"rise":10,"degrade":50,"reserve":10,"ignoreEos":false}}
```

5. 向用户展示实际目标、节点覆盖、负载、停止条件和磁盘预算。获得对应真实负载授权后用 action=start、planId 和 confirmed=true。预览 10 分钟有效且只能消费一次。记录 id，节点预检通过后由一台打流机启动。正常换轮有排空间隔，异常退出、零成功、汇总缺失或磁盘不足即停。告警仅提示核查。

## 值守与收尾

- 执行页展开「告警与磁盘保护」调整阈值，收起后设置仍生效。查看实时曲线时展开「资源与服务趋势」。
- 同会话多次打流时，在「任务中心 → 本会话任务」按类型或在「测试报告」按场景筛选「高并发打流」。按编号、并发或样本名查找，核对创建时间后点击「查看详情」或「查看报告」。工具操作仍传完整 id。
- 需要 Excel 时，在工作台「高并发打流」「任务中心」或「测试报告」选中任务，点击「导出长稳 Excel 报告」。文件包含模型名、任务概览、最近异常和全时段分桶采样，覆盖所有节点。运行中导出为当时快照。

- action=status 传 id 查询最新采样和异常。工作台「任务中心」「测试报告」按时间、节点和设备筛选趋势。逐节点核对卡数、时间戳与采样间隙。服务健康失败、请求错误、无完成增量和 SSH 失联分别报告。内存或 HBM 增长仅提示异常，结合缓存与停流后的观测判断。不要把配置并发当成持续实测值。
- 关闭页面不会停流。Host 中断期间节点采集会中断，远端打流可能继续。在原会话重新连接已保存的评测机或手动登记原目标后 action=attach 传 id 只恢复跟踪，不能重发 start。停止用 action=stop、id、confirmed=true，再查询直到 stopped 或明确终态。中断轮只统计已读到的请求，服务端可能仍有在途请求。
- 报告实际时间范围、轮次、成功/失败、服务异常、各节点趋势、缺失数据与证据路径。远端工作目录下 soak-任务ID/round-N 保留日志和结果库。测试结束不自动判定 SLA 达标。
