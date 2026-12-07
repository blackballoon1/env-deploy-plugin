#!/bin/bash
# Qwen3.8-27B W8A8 单机在线部署 —— 宿主机准备 + 容器启动
# 目标机器: 115.120.92.82 (liteserver-hps-agent-00002) Ascend910 x8 卡 / 16 芯片 / aarch64
# 依据: vLLM Ascend v0.30.0 中文文档 §5.1 单节点在线部署
#   https://docs.vllm.ai/projects/ascend/zh-cn/v0.30.0/tutorials/models/Qwen3.8-27B.html#51
# 执行位置: 宿主机 (root)，脚本参数已按本机实测值替换
set -uo pipefail

export IMAGE=quay.io/ascend/vllm-ascend:v0.30.0-a3
export NAME=vllm-qwen3.8
export POC_DIR=/tmp/poc
export MODEL_HOST_DIR=/tmp/poc/model/qwen3.8
export SCRIPT_HOST_DIR=/tmp/poc/script
export CONTAINER_SCRIPT_DIR=/tmp/poc/script

# 文档要求的宿主机内核参数。文档原样把它们放进容器内启动脚本，
# 但容器未授予 --privileged，sysctl 在容器内会失败，因此移到宿主机执行。
sysctl -w vm.swappiness=0 || true
sysctl -w kernel.numa_balancing=0 || true
sysctl kernel.sched_migration_cost_ns=50000 || true

# 前置核对：权重、镜像、同名容器
test -f "$MODEL_HOST_DIR/config.json" || { echo "ERROR: 缺少 $MODEL_HOST_DIR/config.json"; exit 1; }
docker image inspect "$IMAGE" >/dev/null 2>&1 || { echo "ERROR: 本机没有镜像 $IMAGE"; exit 1; }
if docker ps -a --format '{{.Names}}' | grep -qx "$NAME"; then
  echo "ERROR: 已存在同名容器 $NAME，请先确认其中服务与挂载，勿直接覆盖"
  docker ps -a --filter "name=^${NAME}$"
  exit 1
fi

# 设备参数：davinci0/1 为 TP=2 使用的卡，必须存在；
# ummu/uburma/devmm_svm 等随驱动版本不同，按本机实际存在追加。
DEVICE_ARGS=(--device /dev/davinci0 --device /dev/davinci1)
for d in /dev/davinci_manager /dev/devmm_svm /dev/hisi_hdc /dev/ummu /dev/uburma; do
  [ -e "$d" ] && DEVICE_ARGS+=(--device "$d")
done

# 驱动与工具挂载：沿用文档片段，只挂载本机确实存在的路径
MOUNT_ARGS=(
  -v /usr/local/Ascend/driver:/usr/local/Ascend/driver
  -v /usr/local/dcmi:/usr/local/dcmi
  -v /usr/local/bin/npu-smi:/usr/local/bin/npu-smi
)
for p in /etc/ascend_install.info /etc/hccl_rootinfo.json /etc/hixlep \
         /usr/local/Ascend/driver/lib64 /usr/local/Ascend/driver/version.info \
         /usr/local/Ascend/driver/tools/hccn_tool /usr/local/sbin/npu-smi /usr/local/sbin; do
  if [ -e "$p" ]; then
    MOUNT_ARGS+=(-v "$p":"$p")
  else
    echo "WARN: 宿主机不存在 $p，跳过该挂载"
  fi
done

# 业务目录：权重、脚本、容器挂载点统一在 /tmp/poc 下
MOUNT_ARGS+=(-v "$POC_DIR":"$POC_DIR")

echo "启动容器 $NAME ..."
docker run -d \
  --name "$NAME" \
  --net=host \
  --shm-size=1g \
  "${DEVICE_ARGS[@]}" \
  "${MOUNT_ARGS[@]}" \
  "$IMAGE" \
  sleep infinity

echo "容器内核对可见设备与挂载:"
docker exec "$NAME" bash -lc 'ls -d /dev/davinci* 2>/dev/null | head; ls /tmp/poc; ls /tmp/poc/model/qwen3.8/config.json'
echo
echo "下一步(容器内启动服务):"
echo "  docker exec -it $NAME bash $CONTAINER_SCRIPT_DIR/02_serve_qwen3.8.sh"
