# POC 测试 · 已部署服务评测

`dsh-plugin-ascend-test` 独立提供「POC 测试」入口（`/model-testing/`），可管理用例、覆盖证据、精度与性能评测。只测已有服务无需安装部署包。长稳仅展示记录。

0.1.2 起，在「POC 测试」标题右侧点 **··· → 检查更新**，或发送「更新测试插件」。点「立即更新」只填入当前插件的更新草稿，核对后手动发送。

## 安装与首次验收

1. 从[最新正式版](https://github.com/blackballoon1/env-deploy-plugin/releases/latest)取得 `dsh-plugin-ascend-test.tgz` 和同批 `SHA256SUMS`，核对哈希。已安装可用[一句话更新](https://github.com/blackballoon1/env-deploy-plugin/blob/master/docs/插件使用指南.md)。
2. 确认无进行中的写入，备份 profile、清单、评测及人工记录，停用旧 `dsh-plugin-poctest`、`dsh-plugin-model-deployment`。完全退出 Desktop 后在制品目录执行（Web 请在 Host 上替换为实际 profile）：

```sh
dsh plugin --profile desktop add ./dsh-plugin-ascend-test.tgz --offline
```

3. 离线安装需预备依赖缓存。重启对应 Host，确认包为 `active`，打开「POC 测试」，不登记机器也可查看内置用例。插件不会自动安装 AISBench 或下载数据集。
4. 真实评测使用 Linux Host 本地环境或在「评测机」独立登记 Linux SSH 目标。评测端准备 Python、AISBench、服务配置及数据；Host 通过 `DSH_AISBENCH_MODEL_CONFIGS` 或允许清单授权配置短名，必要时用 `DSH_AISBENCH_CWD` 指定评测端工作目录。
5. 先要求「只预览 GSM8K 性能，并发 1、请求 2，不启动」。核对目标、配置、数据和清单后另行确认运行。按运行 ID 检查成功与失败数、指标及产物，不能把预览当作通过。

双装时可另外安装同版本 `dsh-plugin-ascend-deploy`。测试端仅允许内置 Worker，不提供通用 SSH 或 SFTP。SSH 授权按会话绑定，凭据只存内存，不继承部署授权，插件重载或 Host 重启后需重新登记。

## 源码开发

在仓库根目录用 Node.js 24 运行 `npm ci --ignore-scripts`、`npm run build:testing`。交付前指定新的空目录为 `SPLIT_OUTPUT` 并运行 `npm run verify:packages`。

仓库文档：[安装、离线与回退](../../docs/插件使用指南.md) · [测试实操](../../docs/user/测试插件使用指南.md) · [联动](../../docs/user/部署与测试联动指南.md) · [常见问题](../../docs/user/常见问题.md)。独立包内可查[评测 Skill](skills/vllm-ascend-test-execution/SKILL.md)。
