#!/bin/bash
# Host step: create (or reuse) the vLLM Ascend container for Qwen3.8-27B-w8a8.
# Derived from vLLM Ascend v0.30.0 zh docs, Qwen3.8-27B #41-docker block 2 (16-device layout),
# with the image switched to the local tag and the user-requested /tmp/poc bind mount added.
set -euo pipefail

CONTAINER_NAME="vllm-ascend-qwen38"
IMAGE="quay.io/ascend/vllm-ascend:v0.30.0-a3"
POC_DIR="/tmp/poc"

echo "[INFO] target host : $(hostname) ($(hostname -I | awk '{print $1}'))"
echo "[INFO] image       : ${IMAGE}"
echo "[INFO] container   : ${CONTAINER_NAME}"

if docker container inspect "${CONTAINER_NAME}" >/dev/null 2>&1; then
    echo "[INFO] container already exists, reusing it (nothing is removed):"
    docker ps -a --filter "name=^${CONTAINER_NAME}$" --format '       {{.Names}} | {{.Image}} | {{.Status}}'
    docker inspect -f '       mounts: {{range .Mounts}}{{.Source}}=>{{.Destination}} {{end}}' "${CONTAINER_NAME}" || true
    if [ "$(docker inspect -f '{{.State.Running}}' "${CONTAINER_NAME}")" != "true" ]; then
        echo "[INFO] container is stopped, starting it"
        docker start "${CONTAINER_NAME}" >/dev/null
    fi
    exit 0
fi

mkdir -p "${POC_DIR}/script" "${POC_DIR}/logs"

# /dev/ummu and /dev/uburma do not exist on this host (checked), so they are not passed.
docker run -d \
    --name "${CONTAINER_NAME}" \
    --net=host \
    --shm-size=1g \
    --device /dev/davinci0 \
    --device /dev/davinci1 \
    --device /dev/davinci2 \
    --device /dev/davinci3 \
    --device /dev/davinci4 \
    --device /dev/davinci5 \
    --device /dev/davinci6 \
    --device /dev/davinci7 \
    --device /dev/davinci8 \
    --device /dev/davinci9 \
    --device /dev/davinci10 \
    --device /dev/davinci11 \
    --device /dev/davinci12 \
    --device /dev/davinci13 \
    --device /dev/davinci14 \
    --device /dev/davinci15 \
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
    -v "${POC_DIR}:${POC_DIR}" \
    "${IMAGE}" \
    bash -c 'sleep infinity'

echo "[INFO] container created:"
docker ps --filter "name=^${CONTAINER_NAME}$" --format '       {{.Names}} | {{.Image}} | {{.Status}}'

echo "[INFO] verifying NPU visibility and mounts inside the container"
docker exec "${CONTAINER_NAME}" bash -lc 'npu-smi info -l | head -4; ls /dev/davinci* | wc -l; ls -d /tmp/poc /tmp/poc/model/qwen3.8 /tmp/poc/script'
docker exec "${CONTAINER_NAME}" bash -lc 'python3 -c "import vllm, vllm_ascend; print(\"import ok\", vllm.__version__)"' 2>&1 | tail -2
