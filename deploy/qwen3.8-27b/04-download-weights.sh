#!/bin/bash
# 04 权重准备（宿主机执行）：从 ModelScope 补齐缺失文件到 /tmp/poc/model，并做三项真实验校验
#   1) 仓库 crc32.txt 的 CRC32；对不上时回源比对字节，区分“文件损坏”与“crc32.txt 条目过期”
#   2) 10 个 safetensors 分片的头部可解析
#   3) safetensors index 的 2427 个张量分片全部落盘
# 权重仓库：https://www.modelscope.cn/models/Eco-Tech/Qwen3.8-27B-w8a8
# 官方章节：https://docs.vllm.ai/projects/ascend/zh-cn/v0.30.0/tutorials/models/Qwen3.8-27B.html#31
set -euo pipefail

MODEL_ID=${MODEL_ID:-Eco-Tech/Qwen3.8-27B-w8a8}
MODEL_DIR=${MODEL_DIR:-/tmp/poc/model}
BASE="https://www.modelscope.cn/models/$MODEL_ID/resolve/master"
PARALLEL=${PARALLEL:-8}
WORK_DIR=$MODEL_DIR/.verify

mkdir -p "$MODEL_DIR" "$WORK_DIR"

FILES=(
  config.json configuration.json generation_config.json chat_template.jinja
  tokenizer.json tokenizer_config.json vocab.json merges.txt
  preprocessor_config.json video_preprocessor_config.json
  quant_model_description.json quant_model_weights.safetensors.index.json
  quant_model_weights-00001-of-00010.safetensors
  quant_model_weights-00002-of-00010.safetensors
  quant_model_weights-00003-of-00010.safetensors
  quant_model_weights-00004-of-00010.safetensors
  quant_model_weights-00005-of-00010.safetensors
  quant_model_weights-00006-of-00010.safetensors
  quant_model_weights-00007-of-00010.safetensors
  quant_model_weights-00008-of-00010.safetensors
  quant_model_weights-00009-of-00010.safetensors
  quant_model_weights-00010-of-00010.safetensors
  crc32.txt README.md
)

fetch_one() {
  local name="$1"
  local target="$MODEL_DIR/$name"
  [ -s "$target" ] && return 0
  echo "下载 $name"
  curl -fL --retry 5 --retry-delay 2 --connect-timeout 20 -C - \
    -o "$target.part" "$BASE/$name"
  mv "$target.part" "$target"
}
export -f fetch_one
export MODEL_DIR BASE

missing=0
for f in "${FILES[@]}"; do [ -s "$MODEL_DIR/$f" ] || missing=$((missing + 1)); done
echo "== 缺失文件数：$missing / ${#FILES[@]} =="
if [ "$missing" -gt 0 ]; then
  printf '%s\n' "${FILES[@]}" | xargs -P "$PARALLEL" -I{} bash -c 'fetch_one "$@"' _ {}
fi

echo "== 1) crc32.txt 校验 =="
python3 - "$MODEL_DIR" "$WORK_DIR" <<'PY'
import os, sys, zlib
root, work = sys.argv[1], sys.argv[2]
bad = []
n = 0
with open(os.path.join(root, 'crc32.txt')) as fh:
    for line in fh:
        parts = line.split()
        if len(parts) != 2:
            continue
        expect, name = parts[0].lower(), parts[1]
        path = os.path.join(root, name)
        if not os.path.exists(path):
            bad.append(name); continue
        crc = 0
        with open(path, 'rb') as f:
            for chunk in iter(lambda: f.read(1 << 20), b''):
                crc = zlib.crc32(chunk, crc)
        n += 1
        if f'{crc & 0xffffffff:08x}' != expect:
            bad.append(name)
print(f'checked={n} mismatched={bad or "none"}')
with open(os.path.join(work, 'mismatch.txt'), 'w') as out:
    out.write('\n'.join(bad) + ('\n' if bad else ''))
PY

if [ -s "$WORK_DIR/mismatch.txt" ]; then
  echo "-- 以下文件与 crc32.txt 不一致，回源比对字节 --"
  stale=0
  while read -r name; do
    [ -n "$name" ] || continue
    curl -fsSL --retry 3 --connect-timeout 20 -o "$WORK_DIR/$name" "$BASE/$name"
    if cmp -s "$WORK_DIR/$name" "$MODEL_DIR/$name"; then
      echo "   $name：与仓库当前文件逐字节一致（crc32.txt 条目已过期，非文件损坏）"
      stale=$((stale + 1))
    else
      echo "   $name：与仓库当前文件不一致，判定为损坏"
      exit 1
    fi
  done < "$WORK_DIR/mismatch.txt"
  echo "-- 过期条目 $stale 个，均已回源核实 --"
else
  echo "全部条目与 crc32.txt 一致"
fi

echo "== 2) safetensors 头部校验 =="
python3 - "$MODEL_DIR" <<'PY'
import glob, json, os, struct, sys
root = sys.argv[1]
files = sorted(glob.glob(os.path.join(root, '*.safetensors')))
bad = []
for p in files:
    with open(p, 'rb') as f:
        n = struct.unpack('<Q', f.read(8))[0]
        try:
            json.loads(f.read(n))
        except Exception as exc:
            bad.append(f'{os.path.basename(p)}: {exc}')
print(f'files={len(files)} bad={bad or "none"}')
sys.exit(1 if bad or len(files) != 10 else 0)
PY

echo "== 3) index 分片覆盖 =="
python3 - "$MODEL_DIR" <<'PY'
import json, os, sys
root = sys.argv[1]
idx = json.load(open(os.path.join(root, 'quant_model_weights.safetensors.index.json')))
shards = sorted(set(idx['weight_map'].values()))
missing = [s for s in shards if not os.path.exists(os.path.join(root, s))]
print(f'tensors={len(idx["weight_map"])} shards={len(shards)} missing={missing or "none"}')
sys.exit(1 if missing else 0)
PY

echo "== 总大小 =="
du -sh "$MODEL_DIR"
rm -rf "$WORK_DIR"
