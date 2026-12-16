# vLLM Ascend 部署插件（拆分原型）

独立包：`dsh-plugin-ascend-deploy`。保留部署、脚本分发、监控、部署日志分析和推理验收；不创建评测服务、AISBench worker、POC 清单或测试工具。

Host 与 UI 分别由 `packages/deployment/dsh/host.js` 和 `packages/deployment/src/client/main.tsx` 提供。使用 `/ascend-deploy/` 服务路径，保持原部署数据目录，供历史部署任务兼容。本 package bundle 与运行时需要从 `.tgz` 安装，不能从源码相对路径加载。

构建：在 monorepo 根目录运行 `npm ci`，然后 `npm --prefix packages/deployment run build`。独立包正式发布前需在隔离 DSH profile 中确认 host loader、client context、任务续跑与卸载/重连行为。
