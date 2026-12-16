# POC 测试插件（拆分原型）

独立包：`dsh-plugin-ascend-test`。使用自己的 `/model-testing/` UI 与受保护的评测 API；不注册部署、通用 SSH 命令、SFTP、脚本分发或监控工具。

测试 Host 私有化 evaluator、评测机目标绑定和仅存于内存的会话凭据。评测机由测试插件交互登记；凭据不会回传给 Agent。目标授权按 DSH session 绑定，Host 重启后需再次绑定。本原型只允许包内 AISBench / fixed-prefix Python worker，通过 test-only SSH backend 执行；不得改用通用命令接口。历史评测、清单、人工结果和项目索引暂沿用 `model-deployment-evaluations`、`model-deployment-catalogs`、`model-deployment-case-records`、`model-deployment-project-index`，方便迁移兼容。

构建：在 monorepo 根目录运行 `npm ci`，然后 `npm --prefix packages/testing run build`。本包独立发布前需要在隔离 DSH profile 确认 Host loader、session context 注入、worker SSH 参数、停止/卸载行为以及旧一体包互斥检查。
