# DeepSeek Harness · Ascend 部署与 POC 测试

这是一个仓库、两个可单独安装的 DSH 插件。需要部署模型就装「模型部署」；已有模型服务、只想做评测就装「POC 测试」。两个插件也可以同时启用。

**[复制一句话，让 AI 帮你安装](docs/插件使用指南.md)** · [手动安装与回退](docs/手动安装与回退.md) · [用户手册](#用户手册) · [部署后接续评测](docs/user/部署与测试联动指南.md) · [常见问题](docs/user/常见问题.md)

| DSH 侧栏 | 安装包 | 独立能力 |
| --- | --- | --- |
| [模型部署](packages/deployment/README.md) | `dsh-plugin-ascend-deploy` | 官方方案、SSH、脚本、监控、日志诊断和推理验收 |
| [POC 测试](packages/testing/README.md) | `dsh-plugin-ascend-test` | 用例与覆盖、独立评测机、AISBench 精度和性能测试、长稳记录 |

## 用户手册

| 插件 | 在线阅读 | 离线阅读 | 可编辑版 |
| --- | --- | --- | --- |
| 模型部署 | [部署插件使用指南](docs/user/部署插件使用指南.md) | [PDF](docs/user/昇腾模型部署插件用户指南.pdf) | [Word](docs/user/昇腾模型部署插件用户指南.docx) |
| POC 测试 | [测试插件使用指南](docs/user/测试插件使用指南.md) | [PDF](docs/user/昇腾POC%20测试插件用户指南.pdf) | [Word](docs/user/昇腾POC%20测试插件用户指南.docx) |

## 0.1.5 使用入口

- **部署到华为云**：按 [ModelArts 指南](docs/user/部署插件使用指南.md#modelarts-在线服务)准备镜像和权重，创建在线推理服务并验收。普通 SSH 服务器仍走原部署流程。
- **比较多个性能场景**：参考[多场景预览示例](docs/user/测试插件使用指南.md#一次提交多个性能场景)，先核对各档正式请求和预热预算，再确认执行。在「任务中心」展开模型名查看进度，到「测试报告」选择主任务导出整组结果。

## 快速更新（0.1.2 起）

在 DSH 说 **「更新昇腾插件」**，只更新已安装且启用的昇腾插件。也可以说「更新部署插件」或「更新测试插件」。

不想打字？打开插件面板标题右侧 **··· → 检查更新**。发现新版后点「立即更新」，核对当前插件的更新草稿并手动发送。不会静默安装。旧版没有菜单时，见[首次升级说明](docs/插件使用指南.md#首次升级到-012)。

**[最新正式版](https://github.com/blackballoon1/env-deploy-plugin/releases/latest)** · [模型部署包](https://github.com/blackballoon1/env-deploy-plugin/releases/latest/download/dsh-plugin-ascend-deploy.tgz) · [POC 测试包](https://github.com/blackballoon1/env-deploy-plugin/releases/latest/download/dsh-plugin-ascend-test.tgz) · [校验值](https://github.com/blackballoon1/env-deploy-plugin/releases/latest/download/SHA256SUMS)。旧一体版请先按[迁移步骤](docs/手动安装与回退.md)备份、停用旧插件。固定链接指向正式版，不跟随每次源码提交。

## 安装后的首次体验

- **模型部署**：打开会话侧栏的「模型部署」，在对话中说「只演练部署 DeepSeek-V4.1-Flash，使用模拟机器，不连接真实环境」。演练结果不代表真实推理验收通过。
- **POC 测试**：打开「POC 测试 → 用例管理」，先[浏览内置清单与覆盖情况](docs/测试工作台-用例覆盖快速体验.md)，无需评测机。要远程评测，请在「POC 测试 → 评测机」独立登记，插件重启后重新绑定。不会继承部署 SSH 凭据。
- **联合使用**：传递已验收的模型 ID 和服务地址，不传递密码。核对评测机、受信配置与负载，先预览后确认。部署成功不会自动发起评测。

## 目录结构

```text
dsh-plugin-poctest/             # 本地仓库目录
├── packages/deployment/        # 模型部署插件
├── packages/testing/           # POC 测试插件
├── packages/shared/            # 构建时共享的插件定义
├── public/                     # 公共静态资源
├── test/                       # 双插件业务回归测试
│   └── fixtures/legacy/         # 旧版读写兼容样例，不参与打包
├── scripts/                    # 构建、安装验证与兼容测试
└── docs/                       # 安装与使用指南
```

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
| `npm run test:regression` | 串行运行针对两个插件源码的业务回归测试 |
| `npm run check` | 拆分版类型检查和测试 |
| `npm run verify:packages` | 类型检查、打包、隔离单装、双装和测试 |
| `npm run verify:compat` | 额外使用临时历史数据验证打包后的读写兼容 |
| `npm run demo:dsh` | 在独立临时 profile 离线安装双包并启动演示，需要 DSH CLI 和依赖缓存 |

新功能只修改 `packages/deployment/` 或 `packages/testing/`。共享身份定义在 [packages/shared](packages/shared/plugin-manifest.js)，构建时复制进各包。旧版完整代码可在 Git 历史中查看。独立部署任务服务的入口已迁至 [部署插件](packages/deployment/dsh/task-service-cli.js)。

开发前请阅读[开发约定](Agent.md)。
