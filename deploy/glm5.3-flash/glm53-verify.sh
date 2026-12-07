#!/bin/bash
# GLM-5.3-Flash-w8a8 权重校验：对照 ModelScope 仓库文件清单校验 路径 / 大小 / SHA256
# 清单来源：https://www.modelscope.cn/api/v1/models/Eco-Tech/GLM-5.3-Flash-w8a8/repo/files?Revision=master&Recursive=True
set -uo pipefail
MODEL_ID=${MODEL_ID:-Eco-Tech/GLM-5.3-Flash-w8a8}
DIR=${MODEL_DIR:-/tmp/poc/model/glm5.3}
OUT=${OUT_DIR:-/tmp/poc/logs}
mkdir -p "$OUT"
API="https://www.modelscope.cn/api/v1/models/$MODEL_ID/repo/files?Revision=master&Recursive=True"

echo "== 拉取仓库清单 =="
curl -fsSL --retry 5 --retry-delay 3 --max-time 120 "$API" -o "$OUT/glm53-files.json" || { echo "LIST_FAIL"; exit 2; }

echo "== 逐文件校验（sha256 需要完整读盘）=="
python3 - "$OUT/glm53-files.json" "$DIR" <<'PY'
import hashlib, json, os, sys
api, root = sys.argv[1], sys.argv[2]
files = {f['Path']: (f['Size'], (f['Sha256'] or '').lower())
         for f in json.load(open(api))['Data']['Files'] if f['Type'] == 'blob'}
print(f'expected_files={len(files)} expected_bytes={sum(s for s, _ in files.values())}')

missing, size_bad, sha_bad, ok = [], [], [], 0
for path, (size, sha) in sorted(files.items()):
    p = os.path.join(root, path)
    if not os.path.isfile(p):
        missing.append(path); continue
    actual = os.path.getsize(p)
    if actual != size:
        size_bad.append(f'{path}: local={actual} repo={size}'); continue
    if sha:
        h = hashlib.sha256()
        with open(p, 'rb') as fh:
            for chunk in iter(lambda: fh.read(1 << 20), b''):
                h.update(chunk)
        if h.hexdigest() != sha:
            sha_bad.append(path); continue
    ok += 1

extra = []
for dirpath, _, names in os.walk(root):
    for n in names:
        rel = os.path.relpath(os.path.join(dirpath, n), root)
        if rel not in files:
            extra.append(rel)

print(f'sha256_ok={ok} missing={len(missing)} size_mismatch={len(size_bad)} sha_mismatch={len(sha_bad)} extra={len(extra)}')
for label, items in (('MISSING', missing), ('SIZE', size_bad), ('SHA', sha_bad), ('EXTRA', extra)):
    for i in items:
        print(f'  {label}: {i}')
sys.exit(0 if not (missing or size_bad or sha_bad) else 1)
PY
rc=$?
echo "verify_rc=$rc"
if [ "$rc" -eq 0 ]; then echo "RESULT: PASS"; else echo "RESULT: FAIL"; fi
du -sh "$DIR" 2>/dev/null
ls "$DIR" | wc -l
