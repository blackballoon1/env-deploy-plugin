# POC 双插件原型：单装验证报告

基线 `6573760`，分支 `refactor/plugin-split`。本报告记录 Windows、Node 26.13.1 下的开发验证，非发布签收。旧包保留 0.1.47。

| 原型包 | 路由 | 文件数 | 本地 tgz SHA-256 |
|---|---|---:|---|
| dsh-plugin-ascend-deploy@0.1.0 | /ascend-deploy/ | 86 | `23F1711A35863B3C842D70C884FBEE7091D1D1EF820184780E5483206BC48460` |
| dsh-plugin-ascend-test@0.1.0 | /model-testing/ | 46 | `452473D8F133DE23D6AD6CD49940652AE5E0937A1C9AC3A106EE1A2753E942E1` |

## 已验证

- 只导出 Git 暂存快照到空目录，执行 `npm ci --ignore-scripts`、`npm run build:packages`、`npx tsc -p tsconfig.split.json` 和 `npm run test:split`。拆分检查 9/9 通过。构建按真实入口解析 JS/CSS，检查模块图，不删除源码。
- 分别 `npm pack --workspace=<包名>`，用 `npm install --prefix <不同空目录> --ignore-scripts <tgz>` 安装到仓库外。将 `SPLIT_INSTALL` 设置为安装目录、`SPLIT_KIND` 设为 `deploy` 或 `test`，执行 `node --test scripts/split-runtime.test.mjs`。部署 1/1，测试 2/2。Host 使用模拟上下文，已检查静态页面、图标、样式、工具、Skill、受信模型与基线读取。测试包不带部署任务、SFTP 和部署 Skill，部署包不带测试 Skill、worker 和基线。
- 模拟 SSH 客户端握手，验证非默认端口、跨会话拒绝、非内置脚本拒绝、解除授权、重新登记及 SSH 预览零执行。凭据仅留内存，重启需重新登记，公开目标 ID 沿用旧算法。未读写现有 profile 的凭据或业务数据。
- 原套件默认并发运行有失败；`node --experimental-strip-types --test --test-concurrency=1 test/*.test.js` 结果 337 通过、2 跳过、0 失败。未定位默认并发失败的唯一原因。

## 双装生命周期补测（基于 7701d94）

在 Windows 上运行 `npm run verify:packages`，分别安装两个 tgz，再共同安装到第三个空目录。模拟 Host 中交叉验证两种加载顺序与两种优先卸载选择。首次检查发现部署插件卸载残留 `lookup_ascend_deployment`，已将其纳入 effect 清理。修复后 4 种组合全部通过：剩余插件仍能提供页面，测试插件独立保留时仍可预览，重载后注册表一致，全部停用后工具、Skill、路由为空。源码专项测试 13/13 通过。未模拟在途任务或桌面客户端插槽。

本轮部署包 SHA-256 更新为 `5dffcc75d073a0c28c96d158a509e688ab17624947d5253fe8991fab0c662cda`，测试包不变。上表保留首轮结果。`SPLIT_OUTPUT` 可指定全新空目录，验证程序写入两个归档及 SHA256SUMS。新增 Windows/Linux CI 仅上传验证制品，尚未在 GitHub runner 上执行。

## 历史数据兼容补测（基于 0755bd3）

原报告曾记录历史兼容 fixture 的一次通过结果。负责人现确认这是个人拆分试用、无其他用户，旧清单、评测记录及部署任务历史均不要求保留，因此该兼容能力不再是本次试用门槛。近期复跑 fixture 卡住且未完成；无需为当前试用投入修复，但发布给其他用户前若承诺历史保留，必须恢复该项并通过脱敏副本对账。

## 上线前仍需验证

本会话随后在真实 DSH profile 暂停旧版 `dsh-plugin-poctest@0.1.47` 与 `dsh-plugin-model-deployment@0.1.44`（只停用，未卸载/删除），两个拆分包均显示 active；页面路由与静态资源返回 200，未登录受保护 API 返回 401。尚未在真实页面手工检查侧栏、草稿桥、会话切换和热卸载。真实 SSH、Linux 本地评测、模型推理和部署任务未运行。旧数据兼容已按负责人决定不作为个人试用门槛。

试点前核对无在途任务，备份并验证原数据根，停用而不删除旧包；失败时停用新包、保留增量并恢复旧包，禁止用旧备份覆盖新记录。未创建标签或 Release。
