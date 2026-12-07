#!/bin/bash
# 03 启动常驻容器（宿主机执行）
# 设备：整机 16 个 die（davinci0..15），与 05 的 DP×TP=16 一致
# 挂载：宿主 /tmp 整体挂进容器（用户要求），权重 /tmp/poc/model、脚本 /tmp/poc/script 均在此路径下可直接访问
# 官方章节：https://docs.vllm.ai/projects/ascend/zh-cn/v0.30.0/tutorials/models/Qwen3.8-27B.html#41-docker
set -euo pipefail

IMAGE=${IMAGE:-quay.io/ascend/vllm-ascend:v0.30.0-a3}
NAME=${NAME:-vllm-qwen38}
POC_ROOT=/tmp/poc
MODEL_DIR=$POC_ROOT/model
SCRIPT_DIR=$POC_ROOT/script
LOG_DIR=$POC_ROOT/logs
CONTAINER_SCRIPT_DIR=/opt/deploy/scripts
DEVICES=${DEVICES:-"0 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15"}

docker rm -f "$NAME" >/dev/null 2>&1 || true

device_args=()
for id in $DEVICES; do device_args+=(--device "/dev/davinci$id"); done

docker run -d \
  --name "$NAME" \
  --net=host \
  --shm-size=1g \
  "${device_args[@]}" \
  --device /dev/davinci_manager \
  --device /dev/devmm_svm \
  --device /dev/hisi_hdc \
  -v /usr/local/dcmi:/usr/local/dcmi \
  -v /usr/local/Ascend/driver/tools/hccn_tool:/usr/local/Ascend/driver/tools/hccn_tool \
  -v /usr/local/bin/npu-smi:/usr/local/bin/npu-smi \
  -v /usr/local/Ascend/driver/lib64/:/usr/local/Ascend/driver/lib64/ \
  -v /usr/local/Ascend/driver/version.info:/usr/local/Ascend/driver/version.info \
  -v /etc/ascend_install.info:/etc/ascend_install.info \
  -v /root/.cache:/root/.cache \
  --mount "type=bind,source=/tmp,target=/tmp" \
  --mount "type=bind,source=$SCRIPT_DIR,target=$CONTAINER_SCRIPT_DIR,readonly" \
  -w "$CONTAINER_SCRIPT_DIR" \
  "$IMAGE" bash -c "sleep infinity"

sleep 3
echo "== 容器 =="
docker ps --filter "name=$NAME" --format '{{.Names}} | {{.Status}} | {{.Image}}'
echo "== 容器内 vLLM 自检 =="
docker exec "$NAME" bash -lc 'python -c "import vllm, vllm_ascend; print(\"vllm and vllm_ascend are ready\")"'
echo "== 容器内可见 NPU =="
docker exec "$NAME" bash -lc 'npu-smi info -l | head -4'
echo "== 关键挂载 =="
docker inspect "$NAME" --format '{{range .Mounts}}{{.Source}} -> {{.Destination}} ({{if .RW}}rw{{else}}ro{{end}}){{println}}{{end}}'
echo "== 容器内权重与脚本可见性 =="
docker exec "$NAME" bash -lc "ls $MODEL_DIR/*.safetensors | wc -l; ls $CONTAINER_SCRIPT_DIR"
