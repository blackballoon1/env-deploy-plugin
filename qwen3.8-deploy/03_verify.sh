#!/bin/bash
# Host step: acceptance check for the running service (health, model list, one real inference).
set -uo pipefail

SERVICE_URL="http://127.0.0.1:8000"
MODEL_NAME="qwen3.8"
CONTAINER_NAME="vllm-ascend-qwen38"
FAILED=0

echo "== 1. GET /health =="
if curl -fsS --max-time 10 "${SERVICE_URL}/health"; then echo; else echo "[FAIL] /health"; FAILED=1; fi

echo "== 2. GET /v1/models =="
if curl -fsS --max-time 10 "${SERVICE_URL}/v1/models"; then echo; else echo "[FAIL] /v1/models"; FAILED=1; fi

echo "== 3. POST /v1/chat/completions (text) =="
RESP="$(curl -fsS --max-time 180 "${SERVICE_URL}/v1/chat/completions" \
    -H 'Content-Type: application/json' \
    -d "{\"model\":\"${MODEL_NAME}\",\"messages\":[{\"role\":\"user\",\"content\":\"用一句话说明你已经成功启动。\"}],\"max_tokens\":64,\"temperature\":0}" 2>&1)" || true
if [ -z "${RESP}" ]; then
    echo "[FAIL] no response from chat completions"
    FAILED=1
else
    echo "${RESP}" | python3 -c 'import json,sys
d=json.load(sys.stdin)
print("content:", d["choices"][0]["message"]["content"])
print("usage:", d.get("usage"))' || { echo "${RESP}" | head -c 800; FAILED=1; }
fi

echo "== 4. NPU memory after load =="
npu-smi info 2>/dev/null | grep -E "^\| [0-9]+" | head -16 || true

echo "== 5. last log lines =="
docker exec "${CONTAINER_NAME}" bash -lc 'tail -n 8 /tmp/poc/logs/vllm-qwen38.log' 2>/dev/null || tail -n 8 /tmp/poc/logs/vllm-qwen38.log 2>/dev/null || true

if [ "${FAILED}" -ne 0 ]; then
    echo "[RESULT] FAILED"
    exit 1
fi
echo "[RESULT] PASSED: health OK, model listed, inference returned content"
