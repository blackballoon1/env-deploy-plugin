# 设计评审记录

> 对象：`architecture.md` / `user-journey.md` / `development-plan.md` 所述的 v2 插件（Winch）。
> 基线：`@deepseek-ai/dsh` 0.2.2-rc.5，Desktop profile，安装位于 `app.asar`。
> 方式：只读核实（Inspect 目录 + 安装包源码与 README），未安装插件、未改 profile。
> 产出：本文档记录事实、与原设计冲突的假设、以及据此做出的决定。改动已落回三份主文档。

---

## 1. 核实过的事实

| 能力 | 结论 | 依据 |
|---|---|---|
| 工具注册 | `ctx.tools.register({name, description, parameters, output:{schema, render}, execute})`；`execute` 返回规范化 JSON，模型可见内容由 `output.render` 决定 | `@deepseek-ai/dsh-tools/src/contracts.ts` |
| 长时后台任务 | `ctx.jobs.start({kind, label, owner, run})` 提供 job id、`updateProgress`、输出环、`cancel`，**完成时主动唤醒 agent**；纯内存，进程退出即丢 | `@deepseek-ai/dsh-jobs/src/types.ts`、`dsh-jobs-local/README.md` |
| 持久化 | `ctx.storageDomain.open({name, version, tables})`，落 `<harness home>/storages`；`table.get()` 同步读、`put/update` 异步写；无迁移 runner | `@deepseek-ai/dsh-storage-domain/src/spec.ts`、`dsh-storage-json/README.md` |
| 凭据 | `ctx.credentials.modifyRecord('<scope>/<id>', async () => ({kind:'grant', payload}))`；**官方明说不隔离 agent**（同一 OS 用户可读） | `@deepseek-ai/dsh-credentials/README.md` |
| skill 随插件安装 | `ctx.skills.registerProvider()` 从包内读文件即可（官方 `dsh-skill-badge` 同形态） | `@deepseek-ai/dsh-skill/src/index.ts` |
| SSH 到用户机器 | **不可用**：DSH 的 `ssh` 服务是内部 OpenSSH remote-helper 通道，只有 `request / connectStream(endpoint) / ready / dispose`，无主机与凭据入参；且该包当前未安装 | Inspect Service 目录、包目录扫描 |
| 依赖安装 | profile 自身是 pnpm workspace，已装 bundle 的运行依赖（`zod`/`ws`/`qrcode`）确实落在 profile 的 `node_modules` | `~/.dsh/profiles/desktop/{package.json,pnpm-workspace.yaml,node_modules}` |
| 客户端卡片 | `tool.call.toolview` 按**工具名** keyed，keyDomain 开放（"including custom tools"）；`conversation.chat.node` 的 key 被固定表锁死，需先注册事件定义拿到 kind；client 半是纯 JS，经 `window.__ModuleLoader__` 加载，**无需打包、无需 pnpm** | Client `Slots.listSubTree` 目录、`dsh-client-ui-workflow-run/lib/client.js` |
| 行动卡 | `actionCards` 绑定 `propose_action`、每轮一张、Turn 结束后才显示 → **不适合进度卡** | `dsh-action-cards/README.md`、`dsh-client-ui-action-cards/README.md` |

---

## 2. 与原设计冲突的假设

| # | 原设计说 | 实际 | 处置 |
|---|---|---|---|
| A1 | 架构未提 SSH 依赖来源 | DSH 无通用 SSH 客户端能力 | 自带 `ssh2`（纯 JS），列入 `dependencies`；M0 必须先验证一次安装链路与 `pendingBuilds` 批准 |
| A2 | `deploy_status` 轮询 job 进度 | `jobs` 完成会主动唤醒 agent；但 job 是内存态 | 轮询只服务"用户主动问"；**接管必须靠远端真源**，见 A3 |
| A3 | "关掉 DSH 后重开接管进度"作为实现细节 | 无远端契约就无法验收 | 升级为 M0 契约：远端 `<remote_root>/<deployment_id>/` 下的 plan/state/progress/pid 四件套 |
| A4 | "密码/密钥进加密凭据" | 凭据库不隔离 agent | `user-journey.md` 改为诚实表述，并新增"凭据不进日志、不进证据包"的红线 |
| A5 | 5 张自定义卡片 | 每张都是 client 半工作量；`chat.node` 还需先注册 kind | 降级为分级：Markdown（L0）→ `tool.call.toolview`（L1，v1 只做 2 张）→ `chat.node`（L2，v1 不做） |
| A6 | 工具 13 个 | `docs_index` 不该由模型触发；`evidence_bundle` 应是失败时自动采集 | 收敛为 9 个模型可见工具，其余转为内部能力/显式命令 |

---

## 3. 已补进 architecture.md 的章节

- **安全与转义**（参数白名单、shell 引用、`bash -n`、占位符残留检测、证据脱敏）
- **资源所有权**（docker label + 远端目录 + pid 文件，让"只碰自己的资源"可测）
- **状态与接管契约**（本地缓存 vs 远端真源）
- **卡片分级**（L0/L1/L2，并说明为何排除 `actionCards`）
- 目录骨架补齐 DSH 展示要求：`locale/{en,zh}.json`、`icon.svg`、`docs/DETAIL.md`

---

## 4. 已决策

| 决策 | 结论 | 日期 |
|---|---|---|
| 卡片投入 | v1 只做 2 个 `tool.call.toolview`，其余用 Markdown | 2026-11-30 |
| 文档原文来源 | **运行时按 tag 从网络拉取**（用户选择）。因此强制：拉取后本地缓存（按 tag + sha 内容寻址），网络失败回退缓存或用户指定目录，并在卡片上标明"用的是离线副本 @ tag" | 2026-11-30 |
| SSH | 自带 `ssh2`，不自造协议、不依赖 DSH 的 `ssh` 服务 | 2026-11-30 |

> 文档来源这条的代价要写清：**控制器所在机器**必须能出网（不是目标机器）；出不了网时只能降级到缓存，而缓存缺失时分支 B 的"文档里没有"结论必须换成"无法检索"，不能混为一谈。

---

## 5. 已验证（2026-11-30，M0 第一步）

一次性验证了"零依赖 bundle 能不能装"这个前提：

| 检查 | 结果 |
|---|---|
| `install_bundle`（本地目录） | `application: applied`，`enabled: true`，无 warnings，2.6s 完成 |
| 插件激活 | 新 bundle 经 HMR 立即生效，无需重启 |
| 工具注册 | `winch_doctor` 出现在 `Tool.listTools` 中，参数 schema（原始 JSON Schema）被接受 |
| 依赖服务 | 待下一次调用 `winch_doctor` 时输出；`storageDomain`/`credentials`/`jobs`/`skills` 预期齐全 |
| 展示元数据 | `locale/{en,zh}.json` 与 `icon.svg` 已就位，**渲染结果需在 Plugins 页用肉眼确认** |

两个发现，写进后续排期：

1. **纯 JS 插件必须直接写原始 JSON Schema**。`parameters` 与 `output.schema` 在 `ToolDefinition` 里已是编译后的 JSON Schema；作者 DSL（每属性 `required: true`）只在 `defineTool()` 内被编译，而 bundle 无法从 profile 解析 `@deepseek-ai/dsh-tools`。所以骨架里手写了 `{type:'object', properties, required:[…]}`。
2. **`install_bundle` 会顺带收敛 profile 依赖**（本次输出 `Packages: -13`），属 pnpm 正常剪枝，但说明每次安装都会改动共享 profile；多人/多插件环境下需要在安装后复核其他插件仍可用。
3. **开发循环用"卸载 + 重装"，不是热更新**。探针法实测：改 `index.js` 后不重装，运行中的插件仍是旧代码（输出里没有新加的标记）；`remove_bundle` + `install_bundle` 后立即生效，无需重启 DSH；同版本重复安装报 `already-installed`。另外**当前会话看不到新注册的工具**——工具清单在请求组装时固定，验证必须开新会话（或让 agent 派子 agent）。这条对 4–5 周的迭代节奏影响很大：一次循环 2–3 秒，不需要为"少重装"做任何设计妥协。
4. **不能依赖 zod，尽管 `storageDomain` 的 spec 要求 ZodType**。两个事实叠加：`storageDomain` 只在 open 时调 `valueSchema.parse(raw)`（`dsh-storage-domain/src/index.ts:126`）；而本插件的 realpath 在 workspace，`require.resolve('zod')` 从那里 `MODULE_NOT_FOUND`（profile 里有 zod 4.6.7，但 pnpm 装在 profile 的 `node_modules`，与链接目录的解析路径不同）。因此 `host/schema.js` 自带一个只实现 `parse` / `safeParse` 的校验器：**零依赖成立，也不依赖解析路径的运气**。真 DSH 里 add → list → drop 已验证。
5. **运行时依赖必须装在工作区，不能指望 profile**。`profile` 用 pnpm 的 `link:` 引用本目录，pnpm **不会为链接包安装依赖**，所以 `package.json` 里声明 `ssh2` 既不报错也不生效。正确做法是在仓库目录执行 `npm install`；默认缓存目录在沙箱外会 `EPERM`，需加 `--cache .npm-cache`，并用 `--ignore-scripts` 跳过可选原生构建。实测 `ssh2@1.17.0` 装好后 CJS 与 ESM 都能从真实路径解析，`install_bundle` 不受影响。这条也给分发包定了调子：**发布时必须带上依赖或写清安装步骤**。
6. **动态 import 在 Host 进程里确实可用**。`machine_probe` 在真 DSH 里调过一次：`await import('ssh2')` 成功（没有 `ERR_MODULE_NOT_FOUND`），凭据读取、连接、错误归因全部生效，返回给模型的是「连接超时：网络不可达或防火墙拦截」这种可行动结论。也就是说，第 5 条指出的解析路径问题，用工作区 `node_modules` 就彻底解决了，不需要任何打包技巧。
7. **设置页没有会话**，因此 `ctx.remote.commands` 那条官方推荐的 UI→Host 通道在这里用不了（命令需要 agent）；手写 bundle 也没有 Typert 代码生成，拿不到自己的 Remote 命名空间。可行路径是插件自注册同源 HTTP 路由（`ctx.webServer.register`），实测 `GET /winch/api/machines` 返回 200。注意 `resource` 形式只接 GET/HEAD，增删必须用 `handler`。

## 6. 仍未核实（开工前/开工中补）

1. `conversation.chat.node` 是否接受第三方注册的新 `ChatNodeKind`——只见过 `workflow-run` 一个完整样例，v1 不用它，风险可延后。
2. `ssh2` 安装时的 `pendingBuilds` 具体内容与是否需要批准（`cpu-features` 可选原生件）。
3. 运行时从网络拉 `GLM5.2.md` 的实际可达性与速率（GitHub raw 在目标网络的可用性）。
4. `storageDomain` 的 `zod` 依赖在 bundle 内解析是否稳定（profile 已装 `zod`，但包名解析路径未实测）。
