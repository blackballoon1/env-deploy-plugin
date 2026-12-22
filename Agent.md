# 开发与 Agent 协作规范

适用于本仓库。目录概览见 [README](README.md#目录结构)，各插件职责和 SSH 操作约定见下文。

## 项目结构与依赖方向

根目录只管理工作区、构建与验证。`test/` 直接验证两个插件的源码，`test/fixtures/legacy/` 仅保留旧版兼容测试需要的模块和基线，不得作为业务依赖。新功能、修复和 Skill 改动写入所属插件，勿在旧版做镜像修改。

- `packages/deployment/`（模型部署）：部署、通用 SSH、脚本、监控、日志和推理验收。入口为 [Host](packages/deployment/dsh/host.js) 和 [Client](packages/deployment/dsh/client.js)。
- `packages/testing/`（POC 测试）：用例、覆盖、评测与独立评测机。入口为 [Host](packages/testing/dsh/host.js) 和 [Client](packages/testing/dsh/client.js)。遵循现有 `dsh/case-*.js`、`dsh/evaluation*.js`、`dsh/domain/` 和 `dsh/infrastructure/` 分工，不为对齐部署包强建目录。
- 两包须能独立安装和卸载。公共身份定义只改 [共享清单](packages/shared/plugin-manifest.js)，构建会复制至各包 `dist/host/`。不要编辑生成文件、跨包导入业务源码或依赖未安装的兄弟包。

以下路径相对各插件目录，按包内实际分层使用：

| 目录 | 放什么 | 不放什么 |
| --- | --- | --- |
| `dsh/domain/` | 任务契约、状态迁移、校验与其他纯业务规则 | SSH、HTTP、SQLite、DSH 工具注册等 I/O 与框架代码 |
| `dsh/service/` | 机器探测、监控采样、脚本运行跟踪、日志采集等用例 | 工具注册、DSH 弹窗、HTTP 路由和 SDK 细节 |
| `dsh/infrastructure/` | SSH 后端及连接池、HTTP 适配、SQLite 和文件存储、文档加载 | 不属于传输或持久化的部署决策 |
| `dsh/tools/` | DSH 参数定义、会话校验、调用用例、结果展示 | 直接启动 SSH、读写数据库或重复实现业务规则 |
| `dsh/shared/` | 宿主与前端共用、可跨运行环境的常量及纯逻辑 | Node 专属 I/O、主机凭据和服务实例 |
| `src/client/` | 工作台 UI、交互和视图状态 | 宿主凭据、SSH 连接、远端操作实现 |

- 各包 `dsh/host.js`、`dsh/client.js` 与 `src/client/main.tsx` 保持入口职责，组装依赖、注入实例和绑定生命周期，不承载业务流程。菜单、路由或操作变化时同步更新[使用指南](docs/插件使用指南.md)、相关用户教程和所属包内 Skill。
- 工具和 HTTP 是入口适配层，调用用例；用例依赖领域规则及注入的能力。新用例优先注入 `run`、`upload`、`store` 等窄接口，不直接依赖具体后端。不允许领域层反向依赖用例、基础设施或工具，也不要为了方便引入循环依赖。
- 架构迁移与行为修改尽量分开。移动模块时同步检查测试、文档、技能链接、动态导入、构建资源相对路径及打包清单。

## 设计模式：优先复用，按问题选用

优先识别可复用的变化点并使用现有模式：如果某项能力已有两个实现、需要隔离外部依赖、或者持有需要释放的资源，应先检查现有抽象能否复用。**不要为了模式数量增加类、接口或只转发一层的方法。**

| 模式 | 何时使用 | 本仓库中的例子 |
| --- | --- | --- |
| **工厂 + 依赖注入** | 创建有配置或生命周期的服务，或需要无真实 I/O 的测试替身 | 入口调用 [SSH 服务工厂](packages/deployment/dsh/infrastructure/ssh/ssh-service.js)，注入服务调用方和负责释放 |
| **门面 + 策略** | 多个实现共享一组能力，需要把选路留在一个地方 | SSH 门面统一 `run / stream / upload / resolveTarget`，业务不按后端类型分支 |
| **适配器** | 隔离外部 SDK、框架或协议，减少变化扩散 | 部署 SSH 后端封装 `ssh2`；工具将 DSH 参数转换为用例输入 |
| **状态机** | 执行有明确阶段、失败和非法转换 | 用[任务契约](packages/deployment/dsh/domain/contract.js)统一校验迁移，不在不同入口各写一套 |
| **仓储** | 业务需要保存、读取或查询任务，不应绑定底层格式 | 以[任务存储](packages/deployment/dsh/infrastructure/storage/task-store.js)为边界，不把 SQLite 查询写进用例 |
| **资源租用** | 多个并发操作共享连接或其他资源 | [SSH 连接池](packages/deployment/dsh/infrastructure/ssh/ssh-connection-pool.js)统一管理连接；操作用完释放，入口停止时统一清理 |

新增抽象时，应能说明它隔离了什么变化、由谁持有，以及如何测试。单一、稳定的纯逻辑优先用普通函数；优先组合而不是继承。资源状态不要放进可变模块全局变量。

## SSH 与运行安全

- 部署远端操作走部署包 SSH 服务。测试包通过[独立评测器](packages/testing/dsh/test-evaluator.js)按当前会话绑定评测机，只运行包内固定 Worker，不接入通用命令、SFTP 或部署凭据。两包均不得把凭据写入命令行、工具结果或日志。
- 先校验目标和操作范围，再执行；同一预览的执行绑定固定参数，脚本上传与执行保持分离。`ssh_scp` 默认允许原子替换；未授权覆盖时显式传 `overwrite: false`，按确认方案执行回读校验。
- SSH 断开、取消和超时不代表远端脚本已结束，也不应触发自动重跑。保持工具返回形状，除非任务明确要求调整。
- 为外部 I/O 考虑取消、超时、失败和清理；重试策略由知道操作是否可安全重试的一层决定，不在传输层盲目重试写操作。

## 变更与验证

- 先阅读相关实现和测试，保留工作区原有改动，不顺手改无关范围。新增模块前先确认所属层及依赖方向。
- 优先写针对行为的测试。SSH、存储和 DSH 注册测试优先注入替身；新增或修改 I/O 时覆盖适用的失败、取消和资源释放场景。默认不连接真实机器或使用真实凭据。
- 在根目录运行 `npm run build` 构建双包，以 `npm run verify:packages` 为主验证，覆盖制品、单装、组合安装与生命周期。已有构建产物时可用 `npm run test:split` 快速回归。业务回归使用 `npm run test:regression`，不要在根目录执行 `npm pack`。
- 若 Windows 沙箱限制 Node 测试子进程，可按工作区 `test:split` 的文件列表用 `node --test --test-isolation=none` 单进程检查；明确说明未完成的验证。通过源码测试不等于已验证制品、重载 DSH 或完成人工交互验收。

## 发布到 GitHub

- 用户明确要求推送 GitHub `master` 时，使用本仓库专用的 GitHub SSH Deploy Key，目标为 `git@github.com:blackballoon1/env-deploy-plugin.git` 的 `refs/heads/master`，不要推到 CodeHub 的 `origin`。
- 优先使用本机已配置的密钥；若需显式指定，使用 `$HOME/.ssh/github_env_deploy_plugin`，启用 `IdentitiesOnly=yes`、`BatchMode=yes` 和 `StrictHostKeyChecking=yes`，可使用已有的 `$HOME/.ssh/known_hosts_github_env_deploy_plugin`。只引用本地路径，不读取或记录私钥内容，不关闭主机身份校验。
- 推送前核对远端基线、测试结果与提交范围；工作区有其他改动时使用独立工作区，仅提交用户要求的内容。不要强制推送。推送后核对远端分支的提交哈希。
