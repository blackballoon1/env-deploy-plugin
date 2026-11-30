# 架构：插件、skill、卡片的分工

> 判断标准只有一条：**插件给事实，skill 做判断，Client 做呈现。**
> 与运行版本的对照结论见 [design-review.md](design-review.md)。

## 1. 分工原则

| 归插件（代码） | 归 skill（说明书） |
|---|---|
| 可测试、可复现、幂等 | 需要理解用户意图、文档语义 |
| 需要系统权限（SSH、docker、下载） | 需要权衡与取舍（选哪个方案） |
| 长时间运行、需要断点续传 | 失败归因与话术 |
| 产出结构化数据 | 决定"什么时候问用户""问什么" |
| 出了 bug 能写单测 | 出了 bug 只能靠改 prompt 和案例 |

## 2. Host 半：模型可见的工具（9 个）

| 工具 | 做什么 | 对应用户旅程 |
|---|---|---|
| `machine` | 登记 / 列出 / 移除机器，存凭据引用（`action: add \| list \| drop`） | 阶段 1 |
| `machine_probe` | 连通性、系统、NPU、Docker、磁盘、出网 | 阶段 2 |
| `assets_prepare` | 拉镜像、下权重（后台任务：续传、进度、校验） | 阶段 3–4 |
| `docs_search` | 按模型/拓扑/台数查候选章节；带 `section_id` 时返回该节原文与块清单 | 阶段 5 |
| `plan_render` | 用选中的块 + 参数绑定渲染脚本，产出 diff | 阶段 5 |
| `plan_preflight` | 镜像、路径、互通、端口、磁盘 | 阶段 6 |
| `deploy_start` | 分组并发拉起，后台任务 | 阶段 7 |
| `deploy_status` | 状态、健康、阶段进度、日志增量、证据摘要 | 阶段 7–9 |
| `deploy_stop` | 停进程停容器（只动自己的资源） | 阶段 9 |
| `winch_doctor` | 自检：插件版本、bundle 位置、依赖服务是否就位 | 全程排障 |

`winch_doctor` 是第 10 个工具，超出"9 个"的原定上限一位，但它同时是 M0 的验收手段（证明 bundle 装得上、工具注册成功、依赖服务齐全），且部署类插件没有它排障会很被动，因此保留。

**不暴露给模型的内部能力**（不进工具表，避免模型决定"什么时候建索引""要不要采证据"）：

| 能力 | 触发方式 |
|---|---|
| `docs/index` 构建与缓存 | 首次检索时自动按需构建；`Config` 可配缓存目录 |
| `evidence/collect` | 任何阶段判定失败时自动采集，摘要并入 `deploy_status` 输出 |
| `diagnose` 规则引擎 | 同上，纯函数，产出结论 + 置信度 + 建议 |
| 接管/巡检 | 插件激活时读远端状态，产出状态摘要 |

工具数量控制在 10 个以内。**不要为"选哪个章节"造工具**——那是判断，不是数据。

## 3. Host 半：非工具部分

### 3.1 状态存储

用 `ctx.storageDomain`，域 `winch`、`version: 1`。目前只有 `machines` 一张表；`deployments` / `assets` 等需要时再加，加之前先确认同一 `version` 下旧数据仍可读，否则递增版本并配 `compatibleVersions`。
落盘位置由 DSH 决定（`<harness home>/storages/winch.json`），插件不自造状态目录。

- **不引入 zod**。`storageDomain` 只在 open 时调 `valueSchema.parse(raw)`，因此 `host/schema.js` 自带一个只实现 `parse` / `safeParse` 的校验器就够；这也是**必须**的——插件以 junction 链接进 profile，模块解析走真实路径，`import 'zod'` 在那里解析不到。
- 无迁移 runner：新字段一律声明为 optional，`version` 递增时配 `compatibleVersions`。
- 本地状态是**缓存与索引**，不是真源（见 §7）。

### 3.2 凭据

`ctx.credentials.modifyRecord('winch/<machineId>', async () => ({ kind: 'grant', payload: { password } | { privateKey, passphrase } }))`。

- 凭据库只受 OS 账户保护，**不隔离 agent**。因此插件侧强制：凭据字段不进入任何日志、证据包、工具返回值和 `presentationMeta`。
- 凭据只存引用；`machine` 工具的返回值里只出现机器 id 与用户名。

### 3.3 后台任务

用 `ctx.jobs.start({ kind: 'winch/deploy', label, owner: exec.agent.id, run(job) })`：

- `job.updateProgress('下载 GLM-5.3 42% · 118 MB/s · ETA 1h10m')` 是进度卡的唯一数据源；
- `job.append(line, { channel })` 承接远端日志；
- 完成时 agent 会被自动唤醒，**不需要模型轮询**；
- job 是内存态，进程退出即丢——所以"接管"读远端，不读 job（§7）。

### 3.4 文档索引

按 tag 固定，运行时从网络拉取（已决），**必须缓存**：

```
assets/docs/<tag>/<file>.md           # 原文快照
assets/docs/<tag>/index.json          # 块、硬件 tab、角色、推断文件名
```

- 缓存键 = tag + 内容 sha；同一 tag 二次运行直接命中，不再下载。
- 网络不可用时回退缓存；缓存也没有时，`docs_search` 返回"无法检索"而**不是**"文档里没有这个组合"——两者话术完全不同。
- 解析失败（tab/占位符/include 形态超出预期）时降级为"模型主导 + 工具校验"，并在结果里标明降级。

### 3.5 skill 注册

`ctx.skills.registerProvider()`，正文放 `skills/winch/SKILL.md`，`source: 'bundled'`、`rank: 600`，名字 kebab-case 且与 `actionCards` 无关。

### 3.6 界面数据通道

设置页在浏览器里，拿不到 `ctx.storageDomain`；设置页又**没有会话**，`ctx.remote.commands` 那条路走不通；手写 bundle 也没有 Typert 生成的 Remote 描述符。所以界面读数据走**插件自己的同源路由**：

```
Host:  ctx.webServer.register({ kind: 'exact', path: '/winch/api/machines', handler })
Client: fetch('/winch/api/machines')          // GET 列表，POST 增删
```

- `resource` 形式只接收 GET/HEAD，所以增删必须用 `handler`（自己管响应）。
- webserver 本身没有鉴权，路由只绑在回环地址上；插件再加一层**同源判断**（带 `Origin` 时必须与 `Host` 一致），挡掉跨站页面。
- 响应里永不含凭据；请求体上限 64 KiB。
- 操作逻辑只有一份（`host/machines-ops.js`），工具与路由共用——即 DSH 文档说的"一个操作，两个调用方"。

### 3.6 规则引擎

`host/diagnose.js` 导出纯函数：`(evidence) => Diagnosis | null`。不碰网络、不碰状态，输入证据包、输出结论，保证可单测。

## 4. skill 内容

1. **意图映射**：用户说"1P1D""两机并行""PD 分离"分别对应文档里的什么；硬件型号怎么判。
2. **决策表**：`(模型, 拓扑, 台数) → 用哪一节`；查不到时的标准回答（分支 B 话术）。
3. **参数收集**：先问什么、哪些有默认值、哪些必须用户给（存储方式与路径）。
4. **失败归因**：日志关键字 → 判断 → 建议；安全边界（不装驱动、不 mount、不删权重除非确认）。

skill 里**不要写实现细节**（命令、API），那些会漂移；写判断和话术。

## 5. Client 半：卡片分级

| 级别 | 手段 | 成本 | 用在哪 |
|---|---|---|---|
| L0 | 工具结果 Markdown（`output.render`） | 零 | 体检表、方案参数表、预检表、验收命令、状态摘要 |
| L1 | `tool.call.toolview`，key = 工具名 | 中 | 进度时间线、故障卡（折叠 + 红项高亮 + 一键复制） |
| L2 | `uiConversation.events.register()` + `conversation.chat.node` | 高（要先注册新 kind） | v1 不做 |

另有一类**不属于对话流**的面，单独记：**设置页**（`settings.section`，一页一个 id）。它不受"没有会话就没有界面"的限制，适合放**管理型**操作——机器清单的增删就在这里（`client.js`）。右侧栏（`sidebar.right.pane.tab`）留给"当前部署的实时状态"，但它按会话存布局，无会话不显示，且要等 M4 有真实状态才有意义。

- **v1 只做 2 个 L1 卡片**：`deploy_start`/`assets_prepare` 的进度时间线、`deploy_status` 的故障卡。其余全部 L0。
- 数据通过 `output.presentationMeta` 下发，卡片据此渲染；不自己订阅会话事件、不写 DOM。
- **排除 `actionCards`**：它绑定 `propose_action`、每轮一张、Turn 结束后才显示，没有 running 中间态，不适合进度/状态卡。

## 6. 安全边界

**这是插件唯一拿用户输入拼命令的地方，按攻击面写。**

| 输入 | 规则 |
|---|---|
| 主机 | 仅 IPv4/IPv6/主机名白名单字符；拒 `-` 开头 |
| 存储路径 | `^/[A-Za-z0-9._/-]+$`，拒绝 `..`、`$`、反引号、空格 |
| 端口 | 1–65535 整数 |
| 模型名/镜像 tag | `^[A-Za-z0-9._:/-]+$` |
| 其它参数 | 走绑定表，只允许文档里声明过的键 |

渲染后三道闸：

1. 未绑定占位符检测：仍含 `<...>`、`${...}`、`{{...}}` → 直接失败，不进预检。
2. `bash -n` 语法检查。
3. diff 只允许参数行变化，多一行都拒绝执行。

证据包采集后先脱敏（`password`/`token`/`privateKey`/`Authorization` 行替换为 `***`），再落盘和展示。

## 7. 状态与接管契约

**远端是真源，本地是缓存。**

```
<remote_root>/<deployment_id>/
  plan.json         # 绑定的方案快照：来源章节 @ tag、参数、脚本 sha
  state.json        # probing / assets / starting / running / failed / stopped
  progress.jsonl    # 进度行，逐行追加，可 tail
  node.pid          # 拉起后的 pid
  logs/             # vllm 与容器日志
```

- **启动**：先写 `plan.json` + `state.json`，再拉起。
- **接管**：插件激活或用户问"还活着吗"时，读这四样 + `pgrep -F node.pid` + master 的 `curl /v1/models`，重建当前阶段。旧 job 不会复活，卡片上如实标注"监控已停止/已接管"。
- **幂等**：同一 `<deployment_id>` 重复执行任一阶段只补差，不重来。
- **所有权**：容器打 `--label com.winch.deployment=<deployment_id>`；停止与清理只按这个标签和 `<remote_root>/<deployment_id>/` 目录操作，绝不按镜像名或进程名批量杀。

## 8. 目录骨架

```
env-deploy-plugin/
├── package.json              # dsh.bundle.patch + dsh.client + dependencies(ssh2)
├── cordis.patch.yml
├── index.js                  # 组装：注册工具 + skill provider + 状态域
├── host/
│   ├── state.js              # storageDomain 域定义（version 1）
│   ├── schema.js             # 极简记录校验器（替代 zod，见 §3.1）
│   ├── executor.js           # 执行器契约 + ssh2 实现 + 转义/截断/错误归因
│   ├── machines.js           # 机器领域逻辑（纯函数）
│   ├── probe.js
│   ├── assets.js             # 拉镜像、下权重
│   ├── docs.js               # 拉取、缓存、索引、检索、取节
│   ├── plan.js               # 绑定校验、渲染、diff、占位符检测
│   ├── preflight.js
│   ├── deploy.js             # 分组并发、远端四件套
│   ├── evidence.js           # 采集 + 脱敏
│   └── diagnose.js           # 规则引擎（纯函数）
├── skills/winch/SKILL.md
├── client.js                 # 2 个 toolview 卡片
├── locale/{en,zh}.json       # meta.title / meta.description / meta.detail
├── docs/DETAIL.md            # 插件详情页
├── icon.svg
└── test/                     # fixture 文档、日志片段、fake-ctx、fake-executor
```

`test/fake-executor.js` 放在 `test/` 而不是 `host/`：它只服务测试，不该进发布包。

**运行时依赖**要单独说明：profile 用 `link:` 引用本目录，不会为链接包安装依赖，所以 `ssh2` 必须在**本目录**执行一次 `npm install` 才解析得到（`node_modules/` 与 `.npm-cache/` 都已 gitignore，`package-lock.json` 入库）。

`locale/*.json`、`icon.svg`、`docs/DETAIL.md` 是 DSH 的展示要求；缺了插件在 Plugins 页会显示包名与默认图。

## 9. 用户旅程 → 组件映射

| 阶段 | 谁承担 | 关键接口 |
|---|---|---|
| 1 登记 | 工具 + L0 表 | `machine` |
| 2 体检 | 工具 + L0 表 | `machine_probe` |
| 3 镜像 | 工具 + 后台任务 | `assets_prepare(kind=image)` |
| 4 权重 | 工具 + 后台任务 | `assets_prepare(kind=weights, storage)` |
| 5 检索 | **工具给候选，skill 做选择** | `docs_search` |
| 5 方案 | 工具渲染 + 模型绑定 | `plan_render` |
| 6 预检 | 工具 | `plan_preflight` |
| 7 启动 | 工具 + 后台任务 + L1 时间线 | `deploy_start` |
| 8 验收 | 工具 | `deploy_status` |
| 9 日常 | 工具 + skill 话术 + L1 故障卡 | `deploy_status` / `deploy_stop` |
| 故障 | 自动采集 + 规则，模型兜底 | `evidence` + `diagnose` |

阶段 5 的分工是核心：**工具返回"有哪些节、每节几个块、属于哪个硬件 tab"，模型决定"用哪节"并生成参数绑定表，工具再校验绑定是否合法并渲染。** 模型不做字符串替换，只做选择。

## 10. 反模式

1. **把"选章节"写成 if-else**：文档会改版，模型擅长这件事，别抢。
2. **让模型自由拼命令**：必须走"绑定表 + 工具渲染 + 校验"，否则不可测。
3. **长任务同步等**：下载两小时不能挂在工具调用上，要 `ctx.jobs` + job id。
4. **skill 里贴代码**：skill 写判断，代码写实现，分开才不会一起腐烂。
5. **自造状态目录和凭据加密**：DSH 已有 `storageDomain` 与 `credentials`，重复实现只会带来泄漏面。
6. **靠名字杀进程/删容器**：所有权必须落在 label 与部署目录上。

## 11. 关键决策（已定）

| 决策 | 结论 | 理由 |
|---|---|---|
| 插件形态 | 自包含 DSH bundle，单机本地运行 | 用户自行下载使用，无服务端 |
| SSH 通道 | 自带纯 JS `ssh2`；不用 DSH 的 `ssh` 服务 | 后者是内部 remote-helper 通道，无主机/凭据入参 |
| 方案来源 | 社区文档驱动，按 tag 固定，运行时拉取 + 内容寻址缓存 | 不硬编码脚本，跟随社区；离线时回退缓存 |
| 检索分工 | 工具索引 + 模型选择 | 文档的 tab/占位符需要理解 |
| 存储 | 共享盘 / 每台本地，路径用户指定 | 现实环境两种都有 |
| 状态 | `storageDomain` 缓存 + 远端四件套真源 | 保证关掉 DSH 后能接管 |
| 故障处理 | 规则优先、模型兜底、人工决策 | 快、稳、可测试 |
| 自动修复边界 | 只碰插件自己拥有的资源（label + 部署目录） | 让"越权"可测 |
| 卡片 | L0 为主 + 2 个 L1 toolview，不做 L2 | 投入产出比；chat.node 要先注册 kind |
