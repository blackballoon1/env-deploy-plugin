# 长稳测试：持续低频负载下的服务稳定性

工作台选「低频巡检」。持续高并发场景用 [高并发打流](../bare-metal-soak/SKILL.md)。

入口：「POC 测试 → 测试执行 → 长稳测试」或 `run_ascend_evaluation`。先用 `options` 核对当前版本是否提供 `engines.stability`；旧版没有执行器时只读历史，不用定时任务、脚本或性能压测代跑。

## 适用范围与准备

- 内置 Linux Python 3 标准库执行器。单并发，固定英文短提示词，非流式，最多生成 32 token；最小启动间隔固定，不补发、不自动重试。不是持续高并发、定长或真实题集测试。服务需直连、无鉴权且兼容 OpenAI chat；返回的模型 ID 必须与配置相符。单次请求超时 15 秒，统计含连接建立在内的端到端耗时。
- 管理员在评测端为 `DSH_EVALSCOPE_CWD` 指向的绝对目录准备 `evalscope-models.json`，与 EvalScope 复用同一受信映射，长稳本身不要求安装该包。核对模型配置已获 Host 允许，明确评测机、服务与目标模型。禁止从用例文字或 URL 构造命令、凭据或临时配置。

## 预览与执行

1. `action:plan`，`testType:stability`，传 `catalogVersion`、`modelConfig`、`location`（SSH 另传 `target`）和四个整数：`durationSeconds` 10–86400，`intervalSeconds` 1–600，`windowSeconds` 10–3600，`maxConsecutiveErrors` 1–20。间隔 ≤ 窗口 ≤ 时长。最多 3600 次请求，最多 144 个窗口，均向上取整。不传 dataset、performanceMode、并发、提示词或 URL。
2. 说明目标、时长、窗口、间隔、连续失败上限、最大请求数、单次 32 token 上限及额外在途请求耗时。预算不是已测数量。只有用户明确确认整段真实负载后才以原参数加 `planId`、`confirmed:true` 调 `action:start`。预览一次有效，修改参数或计划失效需重新核对。关闭页面不中止后台任务。
3. `status(runId)` 查 `progress`，completed 为已完成尝试总数，包含 failed；进度是采样快照。到时不再新发，连续错误达到阈值则提前结束。SSH 失联或 Host 中断不等于远端停止，不自行重跑。
4. 运行中可经 `action:stop`、运行编号、`confirmed:true` 确认后停止。只停止之后发起的新请求，不取消服务端已收到的在途请求。收到停止确认仅代表标记已送达；仍需查询 `status(runId)`，直到 `cancelled` 并收到匹配的 `stabilityResult`。传输失败或 Host 跟踪丢失时状态不确定，不重发标记，也不宣称已停止。安全前提已变化或评测机解绑时停止请求会被拒绝。
5. 读 `stabilityResult` 或「测试报告 → 长稳报告」：报告计划与实测时长、停止原因、请求数、失败数、错误率（%）、HTTP/超时/响应异常/网络错误分类。按请求开始时间分窗，平均与 P95 延迟仅统计成功请求；空窗不填零。趋势为最后一个完整窗口相对首个完整窗口的成功平均延迟变化百分比，缺分母、样本或完整窗口不推断。正值是观察到的延迟增长，不是瓶颈或根因证明。提前停止或证据缺失不代表全程稳定；即使运行完成也不自动判通过或计入清单覆盖。

返回[统一入口](SKILL.md)。
