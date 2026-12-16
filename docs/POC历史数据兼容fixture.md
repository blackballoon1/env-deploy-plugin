# POC 历史数据兼容 fixture

此测试在全新临时目录运行旧版存储模块与两个已安装 tarball 中的拆分模块，不读取或改动任何 DSH profile。

先执行 `npm ci --ignore-scripts` 与 `npm run build:packages`，将两个 tarball 安装到同一空目录。设置：

- `SPLIT_REPO`：源码 checkout 根目录
- `SPLIT_WORKSPACE`：已安装两个 tarball 的目录
- `SPLIT_INSTALL`：测试包与部署包已安装的 `dsh` 目录，以分号分隔

然后执行 `npm run test:migration`。

Fixture 核对 `model-deployment-case-records`、`model-deployment-project-index`、模型允许清单、`model-deployment-evaluations` 与 `model-deployment/tasks`。旧包先创建一条项目范围人工记录和带方案/审批的 Mock 任务；拆分测试包重开同目录后比较项目覆盖摘要、记录数、评测运行数及任务 JSON/事件序列，另写入一条记录，再由旧模块确认可读。没有启动推理。

本轮 Windows/Node 26.13.1 的结果：迁移前后人工记录 `1 == 1`、覆盖摘要 SHA-256 相同、评测运行 `0 == 0`、部署任务事件 `3 == 3`；回滚读取新增记录为 2 条，实际推理调用 0 次。
