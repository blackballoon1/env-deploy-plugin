#!/bin/bash
# 05 容器内启动 vLLM 服务：官方 5.1 的 w8a8 启动片段，并行度按整机 16 芯片放大为 DP=2 × TP=8
# 模型：Eco-Tech/Qwen3.8-27B-w8a8（本地目录 /tmp/poc/model，VLLM_USE_MODELSCOPE=False）
# 官方章节：https://docs.vllm.ai/projects/ascend/zh-cn/v0.30.0/tutorials/models/Qwen3.8-27B.html#51
set -euo pipefail

MODEL_PATH=${MODEL_PATH:-/tmp/poc/model}
LOG_DIR=${LOG_DIR:-/tmp/poc/logs}
LOG_FILE=$LOG_DIR/vllm.log
PORT=${PORT:-8000}
# 24 个注意力头 / 4 个 KV 头；16 芯片用 DP=2 × TP=8，芯片数 = DP × TP，需与 03 的 DEVICES 一致
TP=${TP:-8}
DP=${DP:-2}
DEVICE_COUNT=$((TP * DP))

export VLLM_USE_MODELSCOPE=False
export HCCL_BUFFSIZE=512
export PYTORCH_NPU_ALLOC_CONF=expandable_segments:True
export ASCEND_RT_VISIBLE_DEVICES=$(seq -s, 0 $((DEVICE_COUNT - 1)))

mkdir -p "$LOG_DIR"

if curl -sf "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then
  echo "服务已在运行（$PORT/health 可用）"
  exit 0
fi

[ -s "$MODEL_PATH/config.json" ] || { echo "缺少 $MODEL_PATH/config.json"; exit 1; }
[ "$(ls "$MODEL_PATH"/*.safetensors 2>/dev/null | wc -l)" -eq 10 ] || { echo "权重分片不是 10 个"; exit 1; }

pkill -f "vllm serve" >/dev/null 2>&1 || true
sleep 2

nohup vllm serve "$MODEL_PATH" \
    --host 0.0.0.0 \
    --port "$PORT" \
    --data-parallel-size "$DP" \
    --tensor-parallel-size "$TP" \
    --quantization ascend \
    --served-model-name qwen3.8 \
    --max-num-seqs 32 \
    --max-model-len 133120 \
    --max-num-batched-tokens 16384 \
    --trust-remote-code \
    --allowed-local-media-path / \
    --dtype bfloat16 \
    --reasoning-parser qwen3 \
    --mm-processor-cache-gb 0 \
    --mm-encoder-tp-mode data \
    --mm-processor-cache-type shm \
    --enable-prefix-caching \
    --gpu-memory-utilization 0.85 \
    --speculative-config '{"method": "qwen3_5_mtp", "num_speculative_tokens": 3}' \
    --compilation-config '{"cudagraph_capture_sizes": [1,4,8,12,16,20,24,28,32,36,40,44,48,52,56,60,64,68,72,76,80,84,88,92,96,100,104,108,112,116,120,124,128],"cudagraph_mode": "FULL_DECODE_ONLY"}' \
    --additional-config '{"enable_cpu_binding":true}' \
    > "$LOG_FILE" 2>&1 &

echo "vllm serve 已启动，PID $!，日志 $LOG_FILE"

for i in $(seq 1 180); do
  if curl -sf "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then
    echo "健康检查通过，用时约 $((i * 10)) 秒"
    exit 0
  fi
  if ! pgrep -f "vllm serve" >/dev/null 2>&1; then
    echo "vllm serve 进程已退出，最近日志："
    tail -40 "$LOG_FILE"
    exit 1
  fi
  sleep 10
done

echo "等待超时，最近日志："
tail -40 "$LOG_FILE"
exit 1
