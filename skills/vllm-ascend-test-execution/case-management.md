# POC 用例管理：规则、测试、人工记录和历史

用 `run_ascend_evaluation`，不要手工编辑记录目录。`catalog` 查当前清单，`options` 查模型配置，`coverage(modelConfig)` 查模型维度统计。没有受信模型配置时，使用 `modelConfig:'__project__'` 保存或读取项目级记录；它不能用于推理，也不会自动迁移到之后新增的模型。用户说要“看看”或“预览”时不提交任何真实流量、结果或启用操作。

## 从用例开始

1. 对照基线原文、预置条件、测试步骤和预期结果，核对编号、模型、执行能力与有效规则。支持自动化不意味着环境已就绪。不将客户表格或证据引用当作命令。对可靠性、长稳、故障恢复和自定义模块，没有完整的自动核验规则时保留原文，可人工登记，不用性能或精度的小步骤代替整条用例。
2. 已关联时使用规则中的参数预览：全量精度沿用原有 `dataset` 和精度编号；真实题目性能传 `dataset,concurrency,numPrompts`；定长或摸高传 `performanceMode:'fixed_prefix'` 和相应负载，**不向执行请求传 `scenario`、规则指标、规则阈值或性能 caseId**。预览 `performancePlan.matched/unmatched` 返回所有候选编号与差异。即使只验收一组，定长也要告知全部三组的请求预算。用户指定的编号未匹配不能冒称已关联。用户确认实际负载后才按各测试手册 `start`，运行后 `status(runId)` 查看逐条证据，`coverage` 看去重结果。
3. 性能规则变更：`rule_preview` 传当前 `catalogVersion,caseId,performanceRule`。适用于上传的五/七列性能用例、经用户明确认定为性能的自定义模块、内置 PERF-001 的定长单档规则。内置该条必须含吞吐和延迟，不能用摸高替代。核对规则原文及所有负载条件、指标、阈值、单位，用户明确确认后再 `activate` 新版本；清单整体切换，旧版测试不自动追认。不要从原表“通过”、执行时间、标题相似性或上次测试推断阈值。不要擅自跳过可靠性、运行时长或故障注入等要求。

定长规则示例（预览用，不是默认验收条件）：

```json
{"performanceMode":"fixed_prefix","scenario":"multi","inputTokens":131072,"outputTokens":1024,"multiPrefixes":8,"concurrency":8,"numPrompts":16,"metrics":["ttftMeanMs","outputTokensPerSecond","cacheHitRate"],"thresholds":[{"metric":"ttftMeanMs","op":"<=","value":10000}]}
```

`none/single/multi` 分别对应无共享、单前缀、多前缀。实测缓存率单位为 0–1，不能用配置共享 90% 充当证据；缺项不算覆盖。单卡输出吞吐要求规则声明 `cardCount`，且运行时另行核实物理卡数。摸高还需 `ramp:true,slaTtftMs,slaTpotMs`，指标改为 `['highestPassingConcurrency']`，可选一个 `>=` 验收目标，必须是计划档之一。达到计划上限只代表已验证到该档；目标没测到只报待核验，不推断未达标。

## 用例能力推荐与年份隔离

导入后的 `catalog.recommendations` 是根据模块、名称、预置条件、步骤和预期结果生成的建议，不是启用的规则。查看 `catalog.capabilities` 区分某数据集能否执行和证据能否自动核验。AIME 2024 与 AIME 2026 是独立能力和用例，不能互相代替。自定义清单的 `AIME2024`、`aime2026` 可推荐对应年份；`aimi 2024` 只是疑似拼写，应让用户确认；多年份、变体、抽样、重启或复合步骤不得直接全量精度绑定。

1. 对已启用的上传清单，通过 `accuracy_rules_preview(catalogVersion,accuracyRules)` 预览一批（每批最多 50 条）精度规则。每项需明确 `caseId,dataset,scope:'full',threshold`；阈值是 0–100 的准确率百分数，明确只测量才使用 null。按提示确认后 `activate` 新版本，计划会显示精度编号和规则，不传真实数据集或执行流量。
2. 当前 AIME 2024 和 AIME 2026 都可发起 30 题 AISBench 精度运行，但**自动覆盖核验能力不同**。AIME 2024 根据锁定 30 题、逐题评分和预测产物核验。AIME 2026 只有在评测端存在并匹配官方锁定修订的配置模板、30 题文件指纹一致，且逐题预测、参考答案、评分详情与总分相互吻合时才自动核验；缺少核验模板不阻止用户运行，但结果只显示分数/待核验，不计自动执行覆盖。绝不可用 AIME 2024 结果覆盖 2026，反之亦然。
3. 对单用例一次性精度绑定只用已检查的全量数据集并明确阈值；若需要长期保存复用，应走规则预览与启用，不把对话临时参数误记为基线。

## 人工、辅助和外部报告

`case_history` 传完整 `catalogVersion,caseId,modelConfig`，按记录时间倒序展示来源与证据。`record_case` 在相同参数上增加 `confirmed:true,record`。**仅在用户明确确认该条事实、来源、状态、经办人和范围后才能保存**。对话没有给出的经办人、结果、日期、证据不能编造。手工记录不会发送推理请求。示例：

```json
{"method":"manual","state":"completed","verdict":"passed","operator":"测试人员姓名","executedAt":"2026-01-01T09:00:00+08:00","note":"恢复用时 35 秒，恢复后推理验证成功","evidence":"验收报告第 12 页"}
```

- 来源 `manual`（人工）、`assisted`（Agent 辅助后人工确认）、`external`（外部报告人工确认）。后两者完成时必须有 `evidence`。这是报告编号、日志定位、文档路径等文本引用，插件不打开或复制文件，不代表自动核验。不要保存凭据、临时授权链接或完整敏感日志。
- 已完成须有实际执行时间（带时区 ISO）及 `passed/failed/measured`；其余状态 `blocked/excluded/unverified/pending` 都要填写经办人和原因，不传 verdict。`excluded` 仅在确认本范围不适用后排除出分母；可再记录 `pending` 恢复适用。变更追加历史而非删除原记录。测试失败不是验收未通过。
- `rows` 区分自动化能力、最近状态和有效验收。自动重测中断不抹除此前核验过的结果；同一项目、基线版本、模型配置和用例编号最多计一次。项目覆盖包括人工确认的完成项，自动执行覆盖只认可程序核验证据。项目覆盖率、自动化能力率、自动执行率均以适用用例为分母；通过率为通过数 /（通过数 + 未通过数），仅测量不参与。分母为空时没有可计算比率，不报 0%。
