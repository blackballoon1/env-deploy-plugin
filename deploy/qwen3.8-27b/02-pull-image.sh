#!/bin/bash
# 02 镜像准备：优先复用本机已有镜像，缺失才从 quay.io 拉取。
# 本机为 Ascend910 A3（8 卡 × 2 die = 16 芯片），对应 -a3 tag。
# 官方章节：https://docs.vllm.ai/projects/ascend/zh-cn/v0.30.0/tutorials/models/Qwen3.8-27B.html#41-docker
set -euo pipefail

IMAGE=${IMAGE:-quay.io/ascend/vllm-ascend:v0.30.0-a3}

if docker image inspect "$IMAGE" >/dev/null 2>&1; then
  echo "复用本机已有镜像：$IMAGE（不重新拉取 24GB）"
else
  echo "本机无 $IMAGE，开始拉取"
  docker pull "$IMAGE"
fi

echo "== 镜像 =="
docker image inspect "$IMAGE" --format 'id={{.Id}}'
docker image inspect "$IMAGE" --format 'created={{.Created}} size={{.Size}}'
docker images --format '{{.Repository}}:{{.Tag}} {{.Size}}' | grep -E 'vllm-ascend' || true
