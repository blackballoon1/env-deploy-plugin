# DeepSeek Harness · Ascend 部署与 POC 测试

这是一个仓库、两个可单独安装的 DSH 插件。需要部署模型就装「模型部署」；已有模型服务、只想做评测就装「POC 测试」。两个插件也可以同时启用。

**[复制一句话，让 AI 帮你安装](docs/插件使用指南.md)** · [手动安装与回退](docs/手动安装与回退.md) · [部署教程](docs/user/部署插件使用指南.md) · [测试教程](docs/user/测试插件使用指南.md) · [部署后接续评测](docs/user/部署与测试联动指南.md) · [常见问题](docs/user/常见问题.md)

| DSH 侧栏 | 安装包 | 独立能力 |
| --- | --- | --- |
| [模型部署](packages/deployment/README.md) | `dsh-plugin-ascend-deploy` | 官方方案、SSH、脚本、监控、日志诊断和推理验收 |
| [POC 测试](packages/testing/README.md) | `dsh-plugin-ascend-test` | 用例与覆盖、独立评测机、AISBench 精度和性能测试、长稳记录 |

使用同一批次的拆分包及 `SHA256SUMS`。仅选择包含上述包名的 [Ascend 发布](https://github.com/blackballoon1/env-deploy-plugin/releases)，没有对应版本时使用维护者提供的已验证制品或从源码构建。不要直接按“最新版本”下载旧一体包。切换前先备份数据并停用旧插件 `dsh-plugin-poctest`、`dsh-plugin-model-deployment`。

## 安装后的首次体验

- **模型部署**：打开会话侧栏的「模型部署」，在对话中说「只演练部署 DeepSeek-V4.1-Flash，使用模拟机器，不连接真实环境」。演练结果不代表真实推理验收通过。
- **POC 测试**：打开「POC 测试 → 用例管理」，先[浏览内置清单与覆盖情况](docs/测试工作台-用例覆盖快速体验.md)，无需评测机。要远程评测，请在「POC 测试 → 评测机」独立登记，插件重启后重新绑定。不会继承部署 SSH 凭据。
- **联合使用**：传递已验收的模型 ID 和服务地址，不传递密码。核对评测机、受信配置与负载，先预览后确认。部署成功不会自动发起评测。

## 目录结构

```text
dsh-plugin-poctest/             # 本地仓库目录
├── packages/deployment/        # [新版] 模型部署插件
├── packages/testing/           # [新版] POC 测试插件
├── packages/shared/            # [共用] 插件定义
├── dsh/                        # [原结构] 一体版后端，另保留新版身份测试
├── src/                        # [原结构] 一体版前端与解析器
├── skills/                     # [原结构] 一体版技能
├── locale/                     # [原结构] 一体版国际化
├── resources/                  # [原结构] 历史测试资源
├── test/                       # [原结构] 旧版回归测试
├── scripts/                    # [共用] 构建与验证
└── docs/                       # [共用] 用户与开发文档
```

[查看完整新旧目录对照](docs/project-structure.md)。`[原结构]` 仅为目录树注释，保留用于兼容和回归。

## 开发与交付

使用 Node.js 24 和 npm，在仓库根目录运行：

```sh
npm ci --ignore-scripts
npm run verify:packages
```

交付终端 `Verified packages:` 指向的目录中的两个 `.tgz` 和 `SHA256SUMS`。可用 `SPLIT_OUTPUT` 指向一个新的空目录。不要在根目录直接执行 `npm pack`。

| 命令 | 用途 |
| --- | --- |
| `npm run build` | 构建两个插件，输出到各包的 `dist/` |
| `npm run build:deployment` / `npm run build:testing` | 单独构建 |
| `npm test` | 构建并执行拆分边界、Host 和生命周期测试 |
| `npm run check` | 拆分版类型检查和测试 |
| `npm run verify:packages` | 类型检查、打包、隔离单装、双装和测试 |
| `npm run verify:compat` | 额外使用临时历史数据验证打包后的读写兼容 |
| `npm run demo:dsh` | 在独立临时 profile 离线安装双包并启动演示，需要 DSH CLI 和依赖缓存 |

新功能只修改 `packages/deployment/` 或 `packages/testing/`。共享身份定义在 [packages/shared](packages/shared/plugin-manifest.js)，构建时复制进各包。根目录旧业务源码仅用于兼容和回归，原测试与构建分别用 `npm run test:legacy` 和 `npm run build:legacy`。旧版发布请使用对应历史分支。

[项目结构](docs/project-structure.md) · [开发约定](Agent.md) · [工作台布局](docs/workbench-layout.md) · [构建与发布](docs/development/构建与发布.md) · [历史数据验证](docs/POC历史数据兼容fixture.md)
