#!/bin/bash
# Qwen3.8-27B W8A8 服务启动（容器内执行）
# 依据: vLLM Ascend v0.30.0 中文文档 §5.1 单节点在线部署，TP=2 片段
#   https://docs.vllm.ai/projects/ascend/zh-cn/v0.30.0/tutorials/models/Qwen3.8-27B.html#51
# 执行位置: 容器 vllm-qwen3.8 内；权重经 /tmp/poc 挂载后路径不变
set -uo pipefail

export MODEL_PATH=/tmp/poc/model/qwen3.8
export HCCL_BUFFSIZE=512
export PYTORCH_NPU_ALLOC_CONF=expandable_segments:True

# Quantum 变体说明: 本脚本对应 w8a8 权重。若实际权重为 w8a8c8-mxfp8，
# 需追加 --kv-cache-dtype mxfp8 并把 gpu-memory-utilization 改为 0.85 以上串行核对。

vllm serve $MODEL_PATH \
    --host 0.0.0.0 \
    --port 8000 \
    --data-parallel-size 1 \
    --tensor-parallel-size 2 \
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
    --additional-config '{"enable_cpu_binding":true}'
