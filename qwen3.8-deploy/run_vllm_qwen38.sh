#!/bin/sh
# Launch vLLM Ascend serving for Qwen3.8-27B-w8a8 using local Ascend W8A8 weights
export MODEL_PATH=/tmp/poc/model/qwen3.8
export VLLM_USE_MODELSCOPE=False  # weights already on disk, no ModelScope download
export HCCL_BUFFSIZE=512
export PYTORCH_NPU_ALLOC_CONF=expandable_segments:True
# sysctl -w vm.swappiness=0                     # applied on host by 02_start_vllm.sh
# sysctl -w kernel.numa_balancing=0             # applied on host by 02_start_vllm.sh
# sysctl kernel.sched_migration_cost_ns=50000   # applied on host by 02_start_vllm.sh
# Size of the shared buffer (in MB) used by HCCL for NPU-to-NPU collective communication
# To reduce memory fragmentation and avoid out of memory

# Model weight path; can be a ModelScope model id (e.g., Eco-Tech/Qwen3.8-27B-w8a8) or a local directory path
# Ensure the model path matches the directory recorded during download

vllm serve $MODEL_PATH \
    --host 0.0.0.0 \
    --port 8000 \
    --data-parallel-size 2 \
    --tensor-parallel-size 8 \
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
