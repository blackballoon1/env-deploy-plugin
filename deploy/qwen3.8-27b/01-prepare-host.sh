#!/bin/bash
# 01 宿主机准备：建目录、内核参数、环境自检（只读检查，不改动既有服务）
# 官方章节：https://docs.vllm.ai/projects/ascend/zh-cn/v0.30.0/tutorials/models/Qwen3.8-27B.html#51
# 目标机器：liteserver-hps-agent-00002 (115.120.92.82 / 192.168.2.203)
set -euo pipefail

POC_ROOT=/tmp/poc
MODEL_DIR=$POC_ROOT/model      # 权重目录（用户指定）
SCRIPT_DIR=$POC_ROOT/script    # 脚本目录（用户指定）
LOG_DIR=$POC_ROOT/logs

mkdir -p "$MODEL_DIR" "$SCRIPT_DIR" "$LOG_DIR"

# 官方 5.1 启动片段中的内核参数
sysctl -w vm.swappiness=0
sysctl -w kernel.numa_balancing=0
sysctl kernel.sched_migration_cost_ns=50000

echo "== 目录 =="
ls -ld "$MODEL_DIR" "$SCRIPT_DIR" "$LOG_DIR"
echo "== /tmp 容量（tmpfs）=="
df -h /tmp | tail -1
echo "== NPU =="
npu-smi info -l | head -4
echo "== Docker =="
docker --version
docker info --format 'server={{.ServerVersion}} driver={{.Driver}} root={{.DockerRootDir}}'
echo "== 驱动 =="
grep -E '^(Version|package_version)=' /usr/local/Ascend/driver/version.info || true
echo "== 设备节点 =="
ls /dev/davinci0 /dev/davinci15 /dev/davinci_manager /dev/devmm_svm /dev/hisi_hdc >/dev/null && echo "16 die + manager/devmm_svm/hisi_hdc 齐全"
