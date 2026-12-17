# POC 历史数据兼容验证

在根目录安装依赖后执行 `npm run verify:compat`。它通过[双包验证脚本](../scripts/verify-split-packages.mjs)构建并隔离安装两个插件，再用[兼容测试](../scripts/compat-fixture.mjs)验证历史数据。安装依赖可能需要访问软件源。无须手工设置安装路径，也不需要实际 DSH profile、SSH 或模型服务。

- 若只跑工作区源码对照，执行 `npm run test:migration`，不代表已验证安装包。
- 若同时需要类型检查和全套拆分回归，按[构建与发布](development/构建与发布.md)设置 `SPLIT_COMPAT=1` 后执行 `npm run verify:packages`。

测试在临时目录中用旧版模块导入清单、写入一条项目范围人工记录并创建已启动的模拟部署任务。新插件读取同一份数据，检查记录、覆盖摘要及任务状态，再新增一条人工记录和一个任务阶段事件。关闭新版存储后重开旧版存储，验证新写入可读。所有推理均由拒绝执行的替身拦截。

通过条件：人工记录数量为 `1 → 1 → 2`，迁移前后覆盖结果相同，任务事件增加一条，`rollbackReadable` 为 `true`，`inferenceCalls` 为 `0`。这只覆盖上述样例，不保证任意版本和真实数据均可无损回退。生产切换仍应按[安装指南](插件使用指南.md)停写和备份。
