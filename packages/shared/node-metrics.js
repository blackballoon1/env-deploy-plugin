/**
 * 解析 `npu-smi info` 的表格。
 *
 * 真机输出形态（Ascend910，2 芯片/卡）：
 *   | 0     Ascend910           | OK            | 215.9     54     0 / 0      |   ← 卡头：NPU ID、型号、健康、功耗、温度
 *   | 0     0                   | 0000:9D:00.0  | 100      0 / 0    61673/ 65536 |  ← 芯片行：Chip、Phy-ID、Bus-Id、AICore%、Memory、HBM
 * 第二张表是进程表（含 "Process id"），必须在它之前停止解析。
 * Phy-ID 即 /dev/davinciN 的编号，故直接用作设备 id。
 */
export function parseNpuSmi(text) {
  const found = []
  const names = new Set()
  let card = null
  let chipCount = 0
  let inProcessTable = false

  for (const line of String(text).split('\n')) {
    if (/process\s+(?:id|name)/i.test(line)) { inProcessTable = true; continue }
    if (inProcessTable || !line.startsWith('|')) continue
    const parts = line.split('|')
    if (parts.length !== 5) continue
    const head = parts[1].trim().split(/\s+/)
    const health = parts[2].trim()
    const tail = parts[3].trim()

    // 卡头：第一列是 NPU ID，第二列是型号名（非数字）；列标题行（Chip/Phy-ID）在这里被排除。
    if (/^\d+$/.test(head[0]) && head.length >= 2 && !/^\d+$/.test(head[1])) {
      const reading = /^(-|\d+(?:\.\d+)?)\s+(\d+)/.exec(tail)
      card = {
        npu: Number(head[0]),
        name: head[1],
        health,
        power: reading && reading[1] !== '-' ? Number(reading[1]) : null,
        temperature: reading ? Number(reading[2]) : null,
      }
      names.add(head[1])
      continue
    }

    // 芯片行：两列都是数字；没有对应卡头就丢弃，避免误吃进程表残留。
    if (!card || head.length !== 2 || !/^\d+$/.test(head[0]) || !/^\d+$/.test(head[1])) continue
    const usage = /^(\d+(?:\.\d+)?)\s+(\d+)\s*\/\s*(\d+)\s+(\d+)\s*\/\s*(\d+)$/.exec(tail)
    if (!usage) continue
    const chip = Number(head[0])
    chipCount = Math.max(chipCount, chip + 1)
    found.push({
      id: Number(head[1]),
      npu: card.npu,
      chip,
      name: card.name,
      health: /^ok$/i.test(card.health) ? 'healthy'
        : /warn|alarm|critical|fault/i.test(card.health) ? 'warning' : 'unknown',
      utilization: Math.round(Number(usage[1])),
      hbm: Number(usage[5]) ? Number(usage[4]) * 100 / Number(usage[5]) : null,
      // HBM 以 MiB 上报，面板按 GiB 显示。
      memoryUsed: Math.round(Number(usage[4]) / 1024 * 10) / 10,
      memoryTotal: Math.round(Number(usage[5]) / 1024 * 10) / 10,
      temperature: card.temperature,
      power: card.power,
    })
  }

  // Phy-ID 若重复或缺失，退回按输出顺序编号，保证 id 唯一且与 davinci 顺序一致。
  const ids = new Set(found.map(({ id }) => id))
  const devices = found.map((device, index) => ({
    ...device, id: ids.size === found.length ? device.id : index,
  })).sort((left, right) => left.id - right.id)

  return { devices, npuCount: new Set(devices.map(({ npu }) => npu)).size, chipCount, names: [...names] }
}

// Keep counter state local to the owner of a sampling session.
export function nodePoint(raw, previous, at=Date.now(), parsed=parseNpuSmi(raw)) {
  const ticks=raw.split('\n').find(line=>line.startsWith('cpu '))?.trim().split(/\s+/).slice(1,9).map(Number)??[]
  const total=ticks.reduce((a,b)=>a+b,0), idle=ticks[3]+ticks[4]
  const elapsed=total-previous?.total, rest=idle-previous?.idle
  const cpu=elapsed>0&&rest>=0&&rest<=elapsed?100*(1-rest/elapsed):null
  const mem=Number(/^MemTotal:\s+(\d+)/m.exec(raw)?.[1])
  const available=Number(/^MemAvailable:\s+(\d+)/m.exec(raw)?.[1])
  const ram=mem>0&&available<=mem?100*(1-available/mem):null
  const devices=parsed.devices.map(({id,hbm,utilization,health})=>({id,hbm,utilization,health}))
  const alerts=devices.filter(d=>d.health!=='healthy').map(d=>'卡 '+d.id+' 健康状态异常或未知')
  return {counter:{total,idle}, point:{at,cpu,ram,devices,alerts}}
}

export function checkTrend(point, baseline, rise=10) {
  if(!baseline)return
  if(point.ram!=null&&baseline.ram!=null&&point.ram-baseline.ram>=rise)point.alerts.push('内存占用上升 ≥ '+rise+' 个百分点')
  for(const old of baseline.devices??[]){
    const next=point.devices.find(d=>d.id===old.id)
    if(!next)point.alerts.push('卡 '+old.id+' 缺采')
    else if(next.hbm!=null&&old.hbm!=null&&next.hbm-old.hbm>=rise)point.alerts.push('卡 '+old.id+' 显存上升 ≥ '+rise+' 个百分点')
  }
}
