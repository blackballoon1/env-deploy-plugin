# 项目结构

根目录是 npm 工作区，交付物是两个可单装、可并装的 DSH 插件。使用方法见[插件使用指南](插件使用指南.md)和[工作台布局](workbench-layout.md)。

## 目录树（含原一体版标识）

`[原结构]` 表示拆分前一体插件保留的路径，不是新功能入口；标识只是注释，不属于实际文件名。省略依赖、缓存和部分子目录。

```text
dsh-plugin-poctest/                  # 本地仓库目录，不是安装包名
├── packages/                        # [新版] 双插件源码
│   ├── deployment/                  # [新版] 模型部署
│   │   ├── dsh/                     # Host、工具、部署服务和 SSH
│   │   ├── src/                     # 工作台与官方文档解析器
│   │   ├── skills/                  # 部署与日志诊断
│   │   └── locale/                  # 国际化
│   ├── testing/                     # [新版] POC 测试
│   │   ├── dsh/                     # Host、清单、评测机和 Worker
│   │   ├── src/client/              # 测试工作台
│   │   ├── skills/                  # 评测技能
│   │   ├── resources/baselines/     # 内置用例基线
│   │   └── locale/                  # 国际化
│   └── shared/                      # [共用] 构建时分发插件定义
├── dsh/                             # [原结构] 一体版后端；下列测试仍在使用
│   └── shared/plugin-manifest.test.js  # [新版] 双插件身份与互斥测试
├── src/                             # [原结构] 一体版前端和文档解析器
├── skills/                          # [原结构] 一体版技能
├── locale/                          # [原结构] 一体版国际化
├── resources/                       # [原结构] 兼容测试使用的历史资源
├── test/                            # [原结构] 一体版回归测试
├── dist/                            # [原结构] 本地旧版构建产物（若存在）
├── cordis.patch.yml                 # [原结构] 一体版注册声明
├── index.html                       # [原结构] 一体版页面入口
├── vite.config.js                   # [原结构] 一体版 Vite 配置
├── scripts/                         # [共用] 构建、打包和兼容验证
│   └── build.mjs                    # [原结构] 仅供 build:legacy
├── public/                          # [共用] 静态资源
├── docs/                            # [共用] 用户和开发文档
├── .github/workflows/               # [新版] 双平台验证与发布
├── ascend-archives/                  # [新版] 本地验证制品（若存在）
├── package.json                     # [共用] 私有 npm 工作区
├── package-lock.json                # [共用] 依赖锁文件
├── tsconfig.json                    # [共用] 基础编译配置
└── tsconfig.split.json              # [新版] 双插件类型检查
```

## 插件入口

| 右侧栏 / 包名 | 入口 | 负责范围 |
|---|---|---|
| 模型部署 · `dsh-plugin-ascend-deploy` | [Host](../packages/deployment/dsh/host.js) · [Client](../packages/deployment/dsh/client.js) · [页面](../packages/deployment/src/client/main.tsx) | `/ascend-deploy/`：部署文档、机器与 SSH、方案、脚本、任务、监控、日志及推理验收。 |
| POC 测试 · `dsh-plugin-ascend-test` | [Host](../packages/testing/dsh/host.js) · [Client](../packages/testing/dsh/client.js) · [页面](../packages/testing/src/client/main.tsx) | `/model-testing/`：独立评测机、清单、用例关联、评测、覆盖与证据。 |

## 修改应落在哪里

- **部署**：在 `packages/deployment/` 下开发。`dsh/domain/` 放纯规则，`dsh/service/` 组织用例，`dsh/infrastructure/` 适配 SSH、HTTP、存储和官方文档，`dsh/tools/` 注册工具。官方文档解析器的构建入口是 [src/host/ascend-docs.js](../packages/deployment/src/host/ascend-docs.js)。
- **测试**：在 `packages/testing/` 下开发。[评测 API](../packages/testing/dsh/evaluation-api.js) 对接工作台与工具，[评测服务](../packages/testing/dsh/evaluation.js) 管理运行，[用例清单](../packages/testing/dsh/case-catalog.js) 与 [覆盖规则](../packages/testing/dsh/case-coverage.js) 处理项目用例。评测机由[独立评测器](../packages/testing/dsh/test-evaluator.js)管理，远程执行限于包内的评测 Worker。模板位于本包 `resources/baselines/`。
- **界面与技能**：分别维护所属插件的 `src/client/`、`locale/` 和 `skills/`。部署与日志诊断 Skill 归部署包，测试 Skill 归测试包。更新界面入口时同步操作文档和包内 Skill。
- **共享标识**：包名、路由、加载标识和 Skill 清单以 [plugin-manifest.js](../packages/shared/plugin-manifest.js) 为源，构建时复制到各包 `dist/host/plugin-manifest.js`。不要手改产物或在安装后依赖仓库相对路径。部署后续测可以沿用已验收的服务信息，但不要共享 SSH 凭据、连接池或执行权限。
- **旧版**：根级 `dsh/`、`src/`、`skills/`、`locale/`、`resources/` 和旧测试仅保留作历史兼容与回归，冻结业务开发。不要把新功能写到同名旧文件，也不要在根目录打包一体插件。

## 构建与验证

在仓库根目录使用 Node.js 24 和 npm。首次安装依赖用 `npm ci --ignore-scripts`。命令定义见[工作区配置](../package.json)。

| 命令 | 用途 |
|---|---|
| `npm run build` | 构建两个插件；只构建一个时用 `npm run build:deployment` 或 `npm run build:testing`。 |
| `npm run verify:packages` | **主验证**：拆分类型检查、构建打包、检查制品、隔离单装与组合安装、运行拆分测试。使用脚本输出的归档目录和同批校验清单。 |
| `npm run test:split` | 已构建后的快速回归；依赖现有构建产物，不能替代主验证。 |
| `npm run build:legacy` / `npm run test:legacy` | 仅用于旧版对照，不代表新插件构建或验证通过。 |

[构建脚本](../scripts/build-plugin.mjs)检查两包的依赖边界；[制品验证](../scripts/verify-split-packages.mjs)检查实际安装内容。自动化通过后，界面改动仍须在 DSH 会话中验证侧栏入口、会话切换和交互；无需为文档核对发起真实部署或评测。
