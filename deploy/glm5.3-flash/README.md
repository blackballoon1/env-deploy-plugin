# GLM-5.3-Flash-w8a8 权重下载记录

## 结论

| 项 | 结果 |
|---|---|
| 目标机器 | `115.120.92.82`（liteserver-hps-agent-00002，root） |
| 落盘目录 | `/tmp/poc/model/glm5.3`（用户指定） |
| 仓库 | [Eco-Tech/GLM-5.3-Flash-w8a8](https://www.modelscope.cn/models/Eco-Tech/GLM-5.3-Flash-w8a8) |
| 文件数 | 98 / 98（84 分片 + index + description + rot + optional/quarot + tokenizer/config/README 等） |
| 总大小 | 331,764,803,315 字节 = 308.98 GiB（`du -sh` 显示 309G） |
| SHA256 | 98/98 与仓库清单逐文件一致，无缺失、无大小不符 |
| 校验时间 | 2026-12-05 20:02 前后，结果 `RESULT: PASS` |

## 执行方式

宿主机原本没有 modelscope，按用户确认装到独立 venv，未改动系统 Python 3.9.9：

```bash
python3 -m venv /tmp/poc/venv-ms
/tmp/poc/venv-ms/bin/pip install -U pip -i https://pypi.tuna.tsinghua.edu.cn/simple
/tmp/poc/venv-ms/bin/pip install modelscope -i https://pypi.tuna.tsinghua.edu.cn/simple   # 1.37.1
```

下载命令（`--local_dir` 是必须的；参考命令不带它时会落到 `~/.cache/modelscope`）：

```bash
setsid nohup /tmp/poc/venv-ms/bin/modelscope download \
  --model Eco-Tech/GLM-5.3-Flash-w8a8 \
  --local_dir /tmp/poc/model/glm5.3 \
  --max-workers 64 > /tmp/poc/logs/glm53-download.log 2>&1 &
```

## 过程与实测

- 17:14 启动（16 并发），约 40 MB/s；改 64 并发后仍是 38–41 MB/s —— 瓶颈是本机到 ModelScope 的链路/服务端，不是本端并发，**加并发无收益**。
- 全程约 2 小时 15 分（19:28 结束），峰值单文件 157 MB/s，多数分片 20–40 MB/s。
- 首轮结束时报错退出：`2 file(s) failed to download`，`quant_model_description.json` 与 `quant_model_weights-00060-of-00084.safetensors` 的残件留在 `._____temp/`（4 MB / 3.5 GB）。用同样的 CLI 指定这两个文件重下，31 秒补齐，`._____temp` 自动清空。
- 装 modelscope 之前的第一次尝试已落 4.5 GB，重启后 modelscope 复用了一部分，未重复下载已完整的分片。

## 校验方法

`glm53-verify.sh`：拉取仓库文件清单 API（`/repo/files?Revision=master&Recursive=True`），对 98 个 blob 逐一比对 **相对路径 / 字节数 / SHA256**，并列出多余文件；全部一致才返回 `RESULT: PASS`。

```bash
bash /tmp/poc/script/glm53-verify.sh     # 输出到 stdout 与 /tmp/poc/logs/glm53-verify-run.log
```

注意：`glm53-watch-verify.sh`（等下载进程退出后自动校验）在本次实测中记录了进程退出时间后异常退出、未继续执行校验，因此最终校验是手动执行的；脚本本身保留，但不要依赖它无人值守运行。

## 落盘性质与后续

- `/tmp` 是 **tmpfs（内存盘）**：总 1006G，当前已用 345G、可用 662G。这 309 GiB 实占内存，**机器重启即丢失**；长期保留需迁到磁盘。
- 目录内 `.msc`、`.mv` 是 modelscope 的元数据文件，非权重，可保留（便于后续增量校验）也可删除。
- venv 在 `/tmp/poc/venv-ms`（同样在内存盘），可复用于后续下载。
