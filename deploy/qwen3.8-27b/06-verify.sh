#!/bin/bash
# 06 宿主机验收：健康检查、模型列表、一次真实 chat 请求（宿主机执行，走 --net=host）
# 官方章节：https://docs.vllm.ai/projects/ascend/zh-cn/v0.30.0/tutorials/models/Qwen3.8-27B.html#51
set -euo pipefail

PORT=${PORT:-8000}
BASE="http://127.0.0.1:$PORT"
MODEL=${MODEL:-qwen3.8}

echo "== /health =="
curl -s --max-time 10 -o /dev/null -w 'HTTP %{http_code}\n' "$BASE/health"

echo "== /v1/models =="
curl -s --max-time 10 "$BASE/v1/models" | head -c 400
echo

echo "== /v1/chat/completions =="
curl -s --max-time 120 "$BASE/v1/chat/completions" \
  -H 'Content-Type: application/json' \
  -d "{\"model\":\"$MODEL\",\"messages\":[{\"role\":\"user\",\"content\":\"用一句话介绍你自己\"}],\"max_tokens\":64,\"temperature\":0}" \
  | head -c 1500
echo
