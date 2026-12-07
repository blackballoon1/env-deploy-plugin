#!/bin/bash
# 等待下载进程结束，然后自动做一次全量 sha256 校验，结果写入 glm53-verify.log
PIDF=/tmp/poc/logs/glm53-download.pid
LOG=/tmp/poc/logs/glm53-verify.log
: > "$LOG"
echo "watch started $(date -Is)" >> "$LOG"
for i in $(seq 1 1440); do
  if [ ! -f "$PIDF" ] || ! kill -0 "$(cat "$PIDF" 2>/dev/null)" 2>/dev/null; then
    echo "download process gone at $(date -Is)" >> "$LOG"
    break
  fi
  sleep 30
done
echo "== 下载日志尾部 ==" >> "$LOG"
tail -c 2000 /tmp/poc/logs/glm53-download.log >> "$LOG" 2>&1
echo >> "$LOG"
bash /tmp/poc/script/glm53-verify.sh >> "$LOG" 2>&1
echo "watch finished $(date -Is)" >> "$LOG"
