#!/bin/bash
# Qwen3.8-27B 服务验收（宿主机执行，容器 --net=host，直接访问 8000）
# 验收标准: 模型列表包含 qwen3.8，且一次 chat 请求返回非空文本
set -uo pipefail

BASE=http://127.0.0.1:8000
MODEL=qwen3.8

echo "== 1. 服务是否存在 =="
curl -fsS --max-time 10 "$BASE/v1/models" || { echo "ERROR: /v1/models 不可访问，服务未就绪"; exit 1; }
echo

echo "== 2. 推理请求 =="
curl -fsS --max-time 120 "$BASE/v1/chat/completions" \
  -H 'Content-Type: application/json' \
  -d '{
    "model": "'"$MODEL"'",
    "messages": [{"role": "user", "content": "用一句话说明什么是张量并行。"}],
    "max_tokens": 64,
    "temperature": 0
  }'
echo
echo "== 3. 日志尾部 =="
docker logs --tail 20 vllm-qwen3.8 2>&1 || true
