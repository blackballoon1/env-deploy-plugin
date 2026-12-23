# 模型部署 · vLLM Ascend

`dsh-plugin-ascend-deploy` 独立提供「模型部署」入口（`/ascend-deploy/`），包括官方教程、SSH 机器、脚本、部署任务、监控、日志与推理验收。只部署不必安装测试包。

0.1.2 起，在「模型部署」标题右侧点 **··· → 检查更新**，或发送「更新部署插件」。点「立即更新」只填入当前插件的更新草稿，核对后手动发送。

## ModelArts 在线服务

在 DSH 会话说「在华为云 ModelArts 上用 vLLM-Ascend 部署 Qwen，先给控制台操作方案」，即可使用[云上部署 Skill](skills/huawei-cloud-modelarts-vllm-ascend-model-deploy/SKILL.md)。控制台流程可独立使用。API 创建服务需要另行接入 `huawei-cloud-modelarts-infer2-management`，可选的自动预热还需要 `huawei-cloud-modelarts-resource-pool-management`。

## 安装与首次验收

1. 从[最新正式版](https://github.com/blackballoon1/env-deploy-plugin/releases/latest)取得 `dsh-plugin-ascend-deploy.tgz` 和同批 `SHA256SUMS`，核对哈希。已安装可用[一句话更新](https://github.com/blackballoon1/env-deploy-plugin/blob/master/docs/插件使用指南.md)。
2. 确认无进行中的写入，备份配置、任务与 SSH 数据，停用旧 `dsh-plugin-poctest`、`dsh-plugin-model-deployment`。完全退出 Desktop 后在制品目录执行（Web 请在 Host 上替换为实际 profile）：

```sh
dsh plugin --profile desktop add ./dsh-plugin-ascend-deploy.tgz --offline
```

3. 离线安装需预备依赖缓存。重启对应 Host，确认包为 `active`，打开「模型部署」查看总览、机器、脚本、监控和日志。可先要求「仅演练，不接入真实机器」。在线官方文档查询需要网络。
4. 真实操作按只读探测、方案审阅、脚本分发、资源准备、启动、推理验收分步确认。对外入口健康、模型 ID 匹配且真实推理成功才算验收通过。

默认使用内置任务服务，`DSH_DEPLOY_DATA_DIR` 可覆盖任务目录；设置 `DSH_DEPLOY_SERVICE_URL` 或 `DSH_DEPLOY_PORT` 会切换至外部任务服务。双装时可另外安装同版本 `dsh-plugin-ascend-test`，评测机须独立授权。

## 源码开发

在仓库根目录用 Node.js 24 运行 `npm ci --ignore-scripts`、`npm run build:deployment`。交付前指定新的空目录为 `SPLIT_OUTPUT` 并运行 `npm run verify:packages`。安装校验过的压缩包，不从源码相对路径加载。

仓库文档：[安装、离线与回退](../../docs/插件使用指南.md) · [部署实操](../../docs/user/部署插件使用指南.md) · [联动](../../docs/user/部署与测试联动指南.md) · [常见问题](../../docs/user/常见问题.md)。独立包内可查[部署 Skill](skills/vllm-ascend-deployment/SKILL.md)和[日志诊断 Skill](skills/vllm-ascend-log-diagnosis/SKILL.md)。
