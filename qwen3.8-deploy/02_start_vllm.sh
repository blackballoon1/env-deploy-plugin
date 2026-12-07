#!/bin/bash
# Host step: apply the host sysctls from the official section, then launch vLLM inside the container.
# The vLLM command itself is run_vllm_qwen38.sh (verbatim official block 51:3 with pinned parameters).
set -uo pipefail

CONTAINER_NAME="vllm-ascend-qwen38"
LOG="/tmp/poc/logs/vllm-qwen38.log"
SERVICE_URL="http://127.0.0.1:8000"
WAIT_ROUNDS=180   # 180 x 10s = 30 min

if ! docker container inspect "${CONTAINER_NAME}" >/dev/null 2>&1; then
    echo "[ERROR] container ${CONTAINER_NAME} not found; run 01_create_container.sh first"
    exit 1
fi
if [ "$(docker inspect -f '{{.State.Running}}' "${CONTAINER_NAME}")" != "true" ]; then
    echo "[ERROR] container ${CONTAINER_NAME} is not running"
    exit 1
fi

echo "[INFO] host sysctls required by the official section (applied on the host, not in the container)"
for item in "vm.swappiness=0" "kernel.numa_balancing=0"; do
    key="${item%%=*}"
    echo "       ${key}: $(sysctl -n "${key}" 2>/dev/null) -> ${item#*=}"
    sysctl -w "${item}" >/dev/null || echo "[WARN] sysctl -w ${item} failed (continuing)"
done
echo "       kernel.sched_migration_cost_ns: $(sysctl -n kernel.sched_migration_cost_ns 2>/dev/null) -> 50000"
sysctl kernel.sched_migration_cost_ns=50000 >/dev/null || echo "[WARN] sysctl kernel.sched_migration_cost_ns=50000 failed (continuing)"

echo "[INFO] stopping a vllm serve process left inside the container, if any"
docker exec "${CONTAINER_NAME}" bash -lc 'pkill -f "vllm serve" >/dev/null 2>&1 || true'
sleep 3

mkdir -p "$(dirname "${LOG}")"
: > "${LOG}"

echo "[INFO] launching: docker exec -d ${CONTAINER_NAME} sh /tmp/poc/script/run_vllm_qwen38.sh"
echo "[INFO] log: ${LOG}"
docker exec -d "${CONTAINER_NAME}" bash -lc "cd /tmp/poc/script && sh ./run_vllm_qwen38.sh >> '${LOG}' 2>&1"

sleep 20
echo "[INFO] first log lines:"
tail -n 15 "${LOG}" 2>/dev/null || true

echo "[INFO] waiting for ${SERVICE_URL}/health (weight loading + graph capture can take a while)"
for i in $(seq 1 "${WAIT_ROUNDS}"); do
    if curl -fsS --max-time 5 "${SERVICE_URL}/health" >/dev/null 2>&1; then
        echo "[OK] service healthy after ~$((i * 10))s"
        echo "     ${SERVICE_URL}/v1/models: $(curl -fsS "${SERVICE_URL}/v1/models")"
        exit 0
    fi
    if ! docker exec "${CONTAINER_NAME}" bash -lc 'pgrep -f "vllm serve" >/dev/null 2>&1'; then
        echo "[ERROR] vllm serve exited before becoming healthy; last log lines:"
        tail -n 60 "${LOG}" 2>/dev/null
        exit 1
    fi
    sleep 10
done

echo "[TIMEOUT] service did not become healthy in $((WAIT_ROUNDS * 10 / 60)) min; process still running. Last log lines:"
tail -n 60 "${LOG}" 2>/dev/null
exit 1
