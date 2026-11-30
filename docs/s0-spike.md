# S0 结论：文档索引可行性

> 样本：`vllm-ascend` 仓库的 `docs/source/tutorials/models/GLM5.2.md`（main 分支），
> 214,823 字节 / 5,087 行，sha256 前 16 位 `b589356ff0896862`。
> 解析器：[`host/docs.js`](../host/docs.js)。样本与产物不入库（见 `.gitignore` 的 `docs/samples/`）。

## 结论先说

**可解析，而且确定性成立**：同一份输入连跑两次，索引逐字节一致。`docs` 这条路线不需要退化成"模型主导"。

| 指标 | 数值 |
|---|---|
| 行数 | 5,087 |
| 识别出的节 | 89 |
| 代码块 | 95 |
| 硬件 tab | 3 个：`950DT products` / `A3 series` / `A2 series` |
| 索引大小 | 92 KB（95 块） |

## 文档的真实形态（原设计没预料的部分）

1. **硬件 tab 是 mkdocs 的 content tabs**（`=== "A3 series"`），而**代码块与子标题都缩进在 tab 里面**。
   朴素的 `^``` ` / `^#` 抓取只能拿到 6 个代码块、31 个标题——真实值是 95 和 89。
   所以解析器必须按缩进跟进 tab 上下文，这一条决定了 M2 的做法。
2. 代码块有 4 空格的额外缩进，围栏语言标记在 `shell` 上，**没有文件名**。
3. 模板变量是 **mustache**（`{{ vllm_ascend_version }}`），不是 `<placeholder>`；同时 `<proxy_ip>`
   这类尖括号占位符也存在。`plan_render` 必须同时处理两种形态。

## 与设计假设的对照

| 设计文档的说法 | 实测 | 影响 |
|---|---|---|
| 阶段 5：脚本 4 个（`run_dp_template.sh` ×2、`launch_online_dp.py`、代理脚本） | 文档里出现 7 个脚本：`run_dp_template.sh`、`start_p_engine.sh`、`start_d_engine.sh`、`start_p_pool.sh`、`start_d_engine_pool.sh`、`launch_online_dp.py`、`load_balance_proxy_server_example.py` | 比假设多，说明"脚本清单"必须从文档推导，不能写死 |
| 阶段 5：方案卡列"脚本 N 个 + 改动 3 行" | **单机（5.1.1）与多机（5.1.2）多数直接用 `vllm serve` 命令行，不是脚本**；脚本集中在 5.2（1M 上下文）与 PD 场景 | `plan_render` 要支持两种形态：**直接命令渲染** 与 **脚本模板渲染**。这是计划外的工作量，M3 的预估要加 |
| 镜像 tag 按硬件推导：A3 → `-a3`、950DT → `-a5` | 文档里确实如此（`{{ vllm_ascend_version }}-a3` / `-a5`），但 **A2 无后缀** | 规则是三元的，不是二元；硬编码 `if a3 else a5` 会错 |
| 参数只有"挂载路径与 MODEL_PATH" | 第 5 章扫出约 50 个环境变量，其中真正需要用户提供的是 `P0_IP` / `D0_IP` / `NIC_NAME` / `NETWORK_INTERFACE` / `YOUR_MODEL_PATH` 这一小组 | 参数绑定表要区分"用户必须给"与"文档直接抄"，否则会问用户一大堆没意义的变量 |

## 对 M2/M3 的具体结论

- **检索必须以 `(模型, 拓扑, 台数, 硬件)` 四元组做键**，因为同一节下三个 tab 各有一套块；只按节检索会取错硬件。
- **索引不能整份给模型**（92 KB）。`docs_search` 返回摘要与候选节，`docs_section` 按 block id 取块原文——与原设计一致，但现在是实测数据支撑的。
- FAQ 章节（`Q: ...`）会被识别成节，检索时需要按前缀降权或过滤，否则会污染候选。
- 节 id 必须去重：同一 hardware tab 下不同硬件有同名子标题（"Start the Engine" 出现 3 次），拼接 id 时会撞车。

## 还没验证的

- **按 tag 拉取的可行性**：本次只验了 `main` 分支。`v0.30.0` 这类 tag 的文档可能与此不同，M2 需要先跑一次 tag 差异对比。
- **耗时**：本机解析 5,087 行是毫秒级，但没有在目标机器（可能离线、可能慢盘）上测过。
- **其他模型文档**：本 spike 只跑了 GLM5.2.md。若其他模型的文档形态不同（例如没有 hardware tab），解析器的分支覆盖需要再验。
