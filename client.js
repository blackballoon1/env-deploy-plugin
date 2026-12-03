/**
 * Winch 的浏览器半：右侧栏「部署概览」面板 + 设置页「部署机器」。
 *
 * 视觉层是一张组件内样式表，颜色全走 `--dsw-alias-*`，跟随深浅色。
 * 数据来自 Host 同源路由 `/winch/api/machines`（含最近一次体检摘要）。
 */

window.__ModuleLoader__.load({
  id: '@local/winch',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React

    const API = '/winch/api/machines'
    const TAB_ID = '@local/winch/fleet'
    const TAB_KIND = 'winch'

    const CSS = `
.winch-root { display:flex; flex-direction:column; height:100%; min-height:0; font-size:13px; color:var(--dsw-alias-label-primary); }
.winch-hd { display:flex; align-items:center; gap:8px; padding:12px 14px 8px; }
.winch-hd-title { margin:0; font-size:13px; font-weight:600; }
.winch-badge { font-size:11px; line-height:1; padding:2px 7px; border-radius:999px; background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-secondary); }
.winch-tools { margin-left:auto; display:flex; gap:2px; }
.winch-btn { font:inherit; font-size:11.5px; line-height:1; padding:5px 8px; border:0; border-radius:6px; cursor:pointer; background:transparent; color:var(--dsw-alias-label-secondary); transition:background .12s,color .12s; }
.winch-btn:hover { background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-primary); }
.winch-btn:disabled { opacity:.45; cursor:default; }
.winch-body { flex:1; min-height:0; overflow-y:auto; padding:2px 14px 14px; display:flex; flex-direction:column; gap:8px; }
.winch-card { padding:11px 12px; border-radius:10px; background:var(--dsw-alias-bg-layer-1); display:flex; flex-direction:column; gap:5px; transition:background .12s; }
.winch-card:hover { background:var(--dsw-alias-bg-layer-2); }
.winch-card-top { display:flex; align-items:center; gap:7px; }
.winch-dot { width:7px; height:7px; border-radius:50%; flex:none; background:var(--dsw-alias-state-idle-primary); }
.winch-dot-ok { background:var(--dsw-alias-state-success-primary); }
.winch-dot-warn { background:var(--dsw-alias-state-warn-primary); }
.winch-dot-fail { background:var(--dsw-alias-state-error-primary); }
.winch-host { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12.5px; font-weight:500; }
.winch-del { margin-left:auto; opacity:0; transition:opacity .12s; }
.winch-card:hover .winch-del { opacity:1; }
.winch-meta { font-size:11px; color:var(--dsw-alias-label-secondary); display:flex; align-items:center; gap:5px; flex-wrap:wrap; }
.winch-sep { color:var(--dsw-alias-border-l2); }
.winch-chips { display:flex; flex-wrap:wrap; gap:4px; margin-top:1px; }
.winch-chip { font-size:10.5px; line-height:1.5; padding:1px 6px; border-radius:5px; background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-secondary); }
.winch-chip-fail { color:var(--dsw-alias-state-error-primary); }
.winch-when { font-size:10.5px; color:var(--dsw-alias-state-idle-primary); }
.winch-group { margin-top:6px; display:flex; flex-direction:column; gap:6px; }
.winch-group-title { font-size:11px; letter-spacing:.02em; color:var(--dsw-alias-label-secondary); padding:0 2px; }
.winch-dashed { padding:14px 12px; border-radius:10px; border:1px dashed var(--dsw-alias-border-l2); color:var(--dsw-alias-label-secondary); font-size:11.5px; line-height:1.6; text-align:center; }
.winch-form { margin:0 14px 10px; padding:12px; border-radius:10px; background:var(--dsw-alias-bg-layer-1); display:flex; flex-direction:column; gap:9px; }
.winch-field { display:flex; flex-direction:column; gap:4px; min-width:0; }
.winch-label { font-size:11px; color:var(--dsw-alias-label-secondary); }
.winch-input { font:inherit; font-size:12.5px; width:100%; box-sizing:border-box; padding:6px 8px; border-radius:6px; border:1px solid var(--dsw-alias-border-l1); background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); transition:border-color .12s; }
.winch-input:focus { outline:none; border-color:var(--dsw-alias-brand-primary); }
.winch-input::placeholder { color:var(--dsw-alias-state-idle-primary); }
.winch-row { display:flex; gap:8px; }
.winch-primary { font:inherit; font-size:12.5px; padding:7px 12px; border:0; border-radius:6px; cursor:pointer; background:var(--dsw-alias-brand-primary); color:#fff; transition:opacity .12s; }
.winch-primary:hover { opacity:.9; }
.winch-primary:disabled { opacity:.55; cursor:default; }
.winch-error { margin:0 14px 8px; padding:8px 10px; border-radius:8px; font-size:11.5px; line-height:1.5; color:var(--dsw-alias-state-error-primary); background:var(--dsw-alias-bg-layer-1); border-left:2px solid var(--dsw-alias-state-error-primary); }
.winch-oknote { margin:0 0 12px; padding:8px 10px; border-radius:8px; font-size:11.5px; line-height:1.5; color:var(--dsw-alias-state-success-primary); background:var(--dsw-alias-bg-layer-1); border-left:2px solid var(--dsw-alias-state-success-primary); }
.winch-hint-mono { display:block; margin-top:4px; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:11px; }
.winch-foot { padding:0 14px 10px; font-size:10.5px; line-height:1.5; color:var(--dsw-alias-state-idle-primary); }
.winch-page { padding:2px; max-width:840px; }
.winch-page-hd { display:flex; align-items:baseline; gap:10px; }
.winch-page-title { margin:0; font-size:15px; font-weight:600; }
.winch-page-hint { margin:4px 0 16px; font-size:12px; line-height:1.6; color:var(--dsw-alias-label-secondary); }
.winch-page-form { display:flex; flex-wrap:wrap; gap:10px; align-items:flex-end; padding:14px; margin-bottom:18px; border-radius:10px; background:var(--dsw-alias-bg-layer-1); }
.winch-table { width:100%; border-collapse:collapse; font-size:13px; }
.winch-table th { text-align:left; font-weight:500; font-size:11.5px; letter-spacing:.02em; padding:6px 10px; color:var(--dsw-alias-label-secondary); border-bottom:1px solid var(--dsw-alias-border-l1); }
.winch-table td { padding:10px; border-bottom:1px solid var(--dsw-alias-border-l1); }
.winch-table tr:hover td { background:var(--dsw-alias-bg-layer-1); }
.winch-mono { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12.5px; }

/* Deployment overview */
.winch-dash { height:100%; min-height:0; display:flex; flex-direction:column; color:var(--dsw-alias-label-primary); font-size:12px; }
.winch-dash-head { padding:14px 16px 11px; display:flex; align-items:center; gap:9px; }
.winch-dash-title { font-size:14px; font-weight:600; margin:0; }
.winch-status { border-radius:999px; padding:4px 9px; display:inline-flex; align-items:center; gap:6px; background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-secondary); font-size:11px; }
.winch-status-dot { width:7px; height:7px; border-radius:50%; background:var(--dsw-alias-state-warn-primary); }
.winch-status-running .winch-status-dot { background:var(--dsw-alias-state-success-primary); }
.winch-status-failed .winch-status-dot { background:var(--dsw-alias-state-error-primary); }
.winch-dash-scroll { overflow:auto; min-height:0; flex:1; padding:0 14px 14px; display:flex; flex-direction:column; gap:8px; }
.winch-deploy-id { flex:none; padding:11px 12px; border-radius:10px; background:var(--dsw-alias-bg-layer-1); display:flex; flex-direction:column; gap:3px; }
.winch-deploy-name { font-size:15px; font-weight:600; line-height:1.4; }
.winch-deploy-meta { margin-top:4px; color:var(--dsw-alias-label-secondary); font-size:11px; }
.winch-path { margin-top:7px; color:var(--dsw-alias-label-secondary); font:10.5px ui-monospace,SFMono-Regular,Menlo,monospace; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.winch-section { flex:none; padding:10px 12px; border-radius:10px; background:var(--dsw-alias-bg-layer-1); display:flex; flex-direction:column; gap:7px; }
.winch-section-title { margin:0; color:var(--dsw-alias-label-secondary); font-size:10px; font-weight:600; letter-spacing:.07em; text-transform:uppercase; }
.winch-phase-track { display:flex; gap:3px; }
.winch-phase-cell { flex:1; min-width:0; display:flex; flex-direction:column; gap:4px; }
.winch-phase-step { height:4px; border-radius:4px; background:var(--dsw-alias-bg-layer-2); }
.winch-phase-done { background:var(--dsw-alias-state-success-primary); }
.winch-phase-current { background:var(--dsw-alias-brand-primary); }
.winch-phase-failed { background:var(--dsw-alias-state-error-primary); }
.winch-phase-label { font-size:9px; line-height:1; text-align:center; color:var(--dsw-alias-label-secondary); }
.winch-phase-label-current { color:var(--dsw-alias-brand-primary); font-weight:600; }
.winch-phase-label-todo { color:var(--dsw-alias-state-idle-primary); }
.winch-phase-caption { display:flex; justify-content:space-between; color:var(--dsw-alias-label-secondary); font-size:10.5px; }
.winch-phase-caption strong { color:var(--dsw-alias-label-primary); font-weight:500; }
.winch-service { padding:8px 10px; border-radius:7px; background:var(--dsw-alias-bg-base); }
.winch-service-url { font:11.5px ui-monospace,SFMono-Regular,Menlo,monospace; overflow-wrap:anywhere; }
.winch-service-meta { margin-top:6px; display:flex; align-items:center; gap:6px; color:var(--dsw-alias-label-secondary); font-size:10.5px; }
.winch-node { display:flex; align-items:center; gap:8px; padding:8px 0; border-bottom:1px solid var(--dsw-alias-border-l1); }
.winch-node:last-child { border-bottom:0; }
.winch-node-dot { flex:none; width:7px; height:7px; border-radius:50%; background:var(--dsw-alias-state-warn-primary); }
.winch-node-ok { background:var(--dsw-alias-state-success-primary); }
.winch-node-failed { background:var(--dsw-alias-state-error-primary); }
.winch-node-role { min-width:22px; font-size:10px; font-weight:600; color:var(--dsw-alias-label-secondary); }
.winch-node-host { font:11px ui-monospace,SFMono-Regular,Menlo,monospace; }
.winch-node-state { margin-left:auto; color:var(--dsw-alias-label-secondary); font-size:10.5px; text-align:right; }
.winch-alert { flex:none; padding:10px 12px; border-left:2px solid var(--dsw-alias-state-error-primary); background:var(--dsw-alias-bg-layer-1); border-radius:10px; display:flex; flex-direction:column; gap:3px; }
.winch-alert-title { color:var(--dsw-alias-state-error-primary); font-weight:600; }
.winch-alert-line { color:var(--dsw-alias-label-secondary); font-size:10.5px; line-height:1.55; }
.winch-gateline { color:var(--dsw-alias-label-secondary); font-size:10.5px; line-height:1.6; }
.winch-gateline strong { color:var(--dsw-alias-state-success-primary); font-weight:500; margin-right:4px; }
.winch-activity { display:flex; gap:9px; padding:6px 0; color:var(--dsw-alias-label-secondary); font-size:10.5px; }
.winch-activity-time { flex:none; font:10px ui-monospace,SFMono-Regular,Menlo,monospace; color:var(--dsw-alias-state-idle-primary); }
.winch-next { flex:none; padding:10px 12px; background:var(--dsw-alias-bg-layer-1); border-radius:10px; line-height:1.55; }
.winch-next-label { display:block; color:var(--dsw-alias-label-secondary); font-size:10px; margin-bottom:3px; }
.winch-empty-fleet { flex:none; padding:10px 12px; border-radius:10px; background:var(--dsw-alias-bg-layer-1); display:flex; flex-direction:column; gap:2px; }
.winch-empty-machine { padding:9px 0; border-bottom:1px solid var(--dsw-alias-border-l1); }
.winch-empty-machine:last-child { border:0; }
.winch-empty-facts { margin-top:5px; color:var(--dsw-alias-label-secondary); font-size:10px; }
.winch-demo-note { margin-top:2px; color:var(--dsw-alias-state-idle-primary); font-size:10px; text-align:center; }
.winch-demo-bar { display:flex; align-items:center; gap:7px; padding:0 16px 10px; }
.winch-demo-tag { flex:none; font-size:10px; color:var(--dsw-alias-state-idle-primary); }
.winch-seg { display:flex; gap:2px; }
.winch-seg-btn { font:inherit; font-size:10.5px; line-height:1; padding:4px 8px; border:0; border-radius:6px; cursor:pointer; background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-secondary); transition:background .12s,color .12s; }
.winch-seg-btn:hover { background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); }
.winch-seg-btn-on { background:var(--dsw-alias-brand-primary); color:#fff; }
.winch-seg-btn-on:hover { background:var(--dsw-alias-brand-primary); color:#fff; }
`

    const EMPTY_FORM = { host: '', user: 'root', port: '22', password: '', label: '' }

    async function call(payload) {
      const response = await fetch(API, payload === undefined
        ? { headers: { accept: 'application/json' } }
        : {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify(payload),
          })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`)
      return data
    }

    /** 相对时间：面板只需要"多久以前"，不需要精确时间戳。 */
    function ago(at) {
      if (typeof at !== 'number') return '未体检'
      const seconds = Math.max(0, Math.round((Date.now() - at) / 1000))
      if (seconds < 60) return '刚刚体检'
      if (seconds < 3600) return `${Math.round(seconds / 60)} 分钟前体检`
      if (seconds < 86400) return `${Math.round(seconds / 3600)} 小时前体检`
      return `${Math.round(seconds / 86400)} 天前体检`
    }

    function useMachines() {
      const [machines, setMachines] = useState([])
      const [error, setError] = useState('')
      const [busy, setBusy] = useState(false)

      const reload = useCallback(async () => {
        try {
          const data = await call()
          setMachines(data.machines ?? [])
          setError('')
        } catch (failure) {
          setError(String(failure.message ?? failure))
        }
      }, [])

      useEffect(() => { void reload() }, [reload])

      const run = useCallback(async (payload) => {
        setBusy(true)
        try {
          const data = await call(payload)
          await reload()
          return data
        } catch (failure) {
          setError(String(failure.message ?? failure))
          return false
        } finally {
          setBusy(false)
        }
      }, [reload])

      return { machines, error, busy, reload, run }
    }

    const stylesheet = () => h('style', { key: 'winch-css' }, CSS)

    // ---------- 右侧栏：部署概览（mock 演示数据） ----------

    const DEMO = {
      deploying: {
        label: '进行中', kind: 'deploying', model: 'GLM-5.3', topology: '1P1D',
        machineCount: '2 台 A3', image: 'v0.30.0-a3', path: '/data/models/GLM-5.3-w8a8c8',
        phase: 5, elapsed: '启动中 · 6 分 20 秒',
        nodes: [
          { role: 'P0', host: '10.0.0.5', state: '引擎就绪 · 12 分钟', kind: 'ok' },
          { role: 'D0', host: '10.0.0.6', state: '加载权重 · 68%', kind: 'busy' },
        ],
        gates: ['镜像就绪', '权重 145 GB', '预检 5/5'],
        events: [['17:42', 'node0 引擎就绪'], ['17:31', '开始加载权重'], ['17:18', '预检通过，开始启动']],
        next: '等待 node1 就绪后自动验收。',
      },
      running: {
        label: '运行中', kind: 'running', model: 'GLM-5.3', topology: '1P1D',
        machineCount: '2 台 A3', image: 'v0.30.0-a3', path: '/data/models/GLM-5.3-w8a8c8',
        phase: 6, elapsed: '部署已完成', endpoint: 'http://10.0.0.5:8000',
        nodes: [
          { role: 'P0', host: '10.0.0.5', state: '服务健康 · 12 分钟', kind: 'ok' },
          { role: 'D0', host: '10.0.0.6', state: '已就绪 · 11 分钟', kind: 'ok' },
        ],
        gates: ['镜像就绪', '权重 145 GB', '预检 5/5'],
        events: [['17:54', '/v1/models 返回 200'], ['17:42', 'node1 引擎就绪'], ['17:31', '开始加载权重']],
        next: '服务可访问。可在对话里说「还活着吗」进行巡检。',
      },
      failed: {
        label: '失败', kind: 'failed', model: 'GLM-5.3', topology: '1P1D',
        machineCount: '2 台 A3', image: 'v0.30.0-a3', path: '/data/models/GLM-5.3-w8a8c8',
        phase: 5, elapsed: '启动 12 分钟后失败',
        nodes: [
          { role: 'P0', host: '10.0.0.5', state: '引擎就绪', kind: 'ok' },
          { role: 'D0', host: '10.0.0.6', state: '引擎未就绪 · 已退出', kind: 'failed' },
        ],
        gates: ['镜像就绪', '权重 145 GB', '预检 5/5'],
        events: [['17:52', 'node1 进程退出，退出码 1'], ['17:51', 'HCCL init timeout'], ['17:42', 'node0 引擎就绪']],
        failure: ['判断：两节点启动间隔过长，HCCL 建链超时（高置信度）', '证据：node1 比 node0 晚起 3 分 40 秒', '建议：同时重试两节点；若仍失败，检查数据网卡'],
        next: '建议在对话里说「重试」，确认后同时拉起两节点。',
      },
      empty: {
        label: '未部署', kind: 'empty', machines: [
          { host: '10.0.0.5', name: 'A3 节点 1', health: '正常', facts: 'openEuler 22.03 · 16 NPU · 剩余 2.7 TB' },
          { host: '10.0.0.6', name: 'A3 节点 2', health: '注意', facts: 'openEuler 22.03 · 16 NPU · 剩余 1.1 TB' },
        ],
      },
    }
    const DEMO_STATES = ['deploying', 'running', 'failed', 'empty']
    const PHASE_NAMES = ['登记', '体检', '资产', '方案', '预检', '启动', '就绪']

    function DeploymentPanel() {
      const [state, setState] = useState('deploying')
      const data = DEMO[state]
      const steps = PHASE_NAMES.map((name, index) => {
        const done = index < (data.phase ?? 0)
        const current = index === (data.phase ?? -1)
        const bar = done ? 'winch-phase-step winch-phase-done'
          : current ? `winch-phase-step ${state === 'failed' ? 'winch-phase-failed' : 'winch-phase-current'}`
            : 'winch-phase-step'
        const label = done ? 'winch-phase-label'
          : current ? 'winch-phase-label winch-phase-label-current'
            : 'winch-phase-label winch-phase-label-todo'
        return h('div', { key: name, className: 'winch-phase-cell' },
          h('span', { className: bar }),
          h('span', { className: label, 'aria-current': current ? 'step' : undefined }, name))
      })

      const statusCls = data.kind === 'running' ? ' winch-status-running' : data.kind === 'failed' ? ' winch-status-failed' : ''

      return h('div', { className: 'winch-dash' },
        stylesheet(),
        h('div', { className: 'winch-dash-head' },
          h('h3', { className: 'winch-dash-title' }, '部署概览'),
          h('span', { className: `winch-status${statusCls}` },
            h('i', { className: 'winch-status-dot', 'aria-hidden': 'true' }), data.label)),
        h('div', { className: 'winch-demo-bar' },
          h('span', { className: 'winch-demo-tag' }, '演示场景'),
          h('div', { className: 'winch-seg' },
            DEMO_STATES.map((id) => h('button', {
              key: id, type: 'button', 'aria-pressed': state === id,
              className: `winch-seg-btn${state === id ? ' winch-seg-btn-on' : ''}`,
              onClick: () => setState(id),
            }, DEMO[id].label)))),
        h('div', { className: 'winch-dash-scroll' },
          state === 'empty'
            ? h(React.Fragment, null,
                h('div', { className: 'winch-deploy-id' },
                  h('div', { className: 'winch-deploy-name' }, '还没有部署'),
                  h('div', { className: 'winch-deploy-meta' }, '在对话里说「部署 GLM-5.3，1P1D，两台 A3」')),
                h('div', { className: 'winch-empty-fleet' },
                  h('div', { className: 'winch-section-title' }, '已登记机器'),
                  data.machines.map((machine) => h('div', { key: machine.host, className: 'winch-empty-machine' },
                    h('div', { className: 'winch-node' },
                      h('i', { className: `winch-node-dot${machine.health === '正常' ? ' winch-node-ok' : ''}` }),
                      h('span', { className: 'winch-node-host' }, machine.host),
                      h('span', { className: 'winch-node-state' }, machine.name)),
                    h('div', { className: 'winch-empty-facts' }, machine.facts)))))
            : h(React.Fragment, null,
                h('div', { className: 'winch-deploy-id' },
                  h('div', { className: 'winch-deploy-name' }, `${data.model} · ${data.topology}`),
                  h('div', { className: 'winch-deploy-meta' }, `${data.machineCount} · ${data.image}`),
                  h('div', { className: 'winch-path', title: data.path }, data.path)),
                data.failure ? h('div', { className: 'winch-alert' },
                  h('div', { className: 'winch-alert-title' }, '启动失败 · 10.0.0.6'),
                  data.failure.map((line) => h('div', { key: line, className: 'winch-alert-line' }, line))) : null,
                h('div', { className: 'winch-section' },
                  h('div', { className: 'winch-phase-track' }, steps),
                  h('div', { className: 'winch-phase-caption' },
                    h('strong', null, `第 ${data.phase + 1}/${PHASE_NAMES.length} 步`),
                    h('span', null, data.elapsed))),
                data.endpoint ? h('div', { className: 'winch-section' },
                  h('div', { className: 'winch-section-title' }, '服务'),
                  h('div', { className: 'winch-service' },
                    h('div', { className: 'winch-service-url' }, data.endpoint),
                    h('div', { className: 'winch-service-meta' },
                      h('i', { className: 'winch-node-dot winch-node-ok' }), 'HTTP 200 · /v1/models')))
                  : null,
                h('div', { className: 'winch-section' },
                  h('div', { className: 'winch-section-title' }, '节点'),
                  data.nodes.map((node) => h('div', { key: node.host, className: 'winch-node' },
                    h('i', { className: `winch-node-dot${node.kind === 'ok' ? ' winch-node-ok' : node.kind === 'failed' ? ' winch-node-failed' : ''}` }),
                    h('span', { className: 'winch-node-role' }, node.role),
                    h('span', { className: 'winch-node-host' }, node.host),
                    h('span', { className: 'winch-node-state' }, node.state)))),
                h('div', { className: 'winch-section' },
                  h('div', { className: 'winch-section-title' }, '准备情况'),
                  h('div', { className: 'winch-gateline' },
                    h('strong', null, '✓'), data.gates.join(' · '))),
                h('div', { className: 'winch-section' },
                  h('div', { className: 'winch-section-title' }, '最近动态'),
                  data.events.map(([time, text]) => h('div', { key: `${time}-${text}`, className: 'winch-activity' },
                    h('span', { className: 'winch-activity-time' }, time), h('span', null, text)))),
                h('div', { className: 'winch-next' },
                  h('span', { className: 'winch-next-label' }, '下一步'), data.next)),
          h('div', { className: 'winch-demo-note' }, '演示数据 · 未连接真实部署')))
    }
    function PanelTitle() {
      return h('span', null, '部署概览')
    }
    // ---------- 设置页（备用入口） ----------

    function MachinesPage() {
      const { machines, error, busy, reload, run } = useMachines()
      const [form, setForm] = useState(EMPTY_FORM)
      const [note, setNote] = useState(null)
      const update = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value }))

      const submit = async (event) => {
        event.preventDefault()
        const data = await run({
          action: 'add',
          host: form.host.trim(),
          user: form.user.trim(),
          port: Number(form.port),
          password: form.password,
          label: form.label.trim() || undefined,
        })
        if (data) {
          setForm({ ...EMPTY_FORM, user: form.user })
          setNote(data.connect ?? null)
        }
      }

      const field = (key, label, options = {}) => h('label', {
        className: 'winch-field', style: { width: options.width ?? 140 },
      },
        h('span', { className: 'winch-label' }, label),
        h('input', {
          className: 'winch-input', type: options.type ?? 'text',
          value: form[key], placeholder: options.placeholder ?? '', onChange: update(key),
        }))

      return h('div', { className: 'winch-root', style: { height: 'auto' } },
        stylesheet(),
        h('div', { className: 'winch-page' },
          h('div', { className: 'winch-page-hd' },
            h('h2', { className: 'winch-page-title' }, '部署目标机器'),
            h('span', { className: 'winch-badge' }, `共 ${machines.length} 台`)),
          h('p', { className: 'winch-page-hint' },
            '机器清单与凭据保存在本机 profile，重启 DSH 不会丢失。密码与私钥只进凭据存储，不会显示在任何地方。'),
          error.length > 0 ? h('p', { className: 'winch-error', style: { margin: '0 0 12px' } }, error) : null,
          h('form', { className: 'winch-page-form', onSubmit: submit },
            field('host', '地址', { width: 170, placeholder: '10.0.0.5' }),
            field('user', '用户', { width: 110 }),
            field('port', '端口', { width: 80, type: 'number' }),
            field('password', '密码', { width: 160, type: 'password' }),
            field('label', '备注', { width: 160, placeholder: 'A3 节点1' }),
            h('button', { type: 'submit', className: 'winch-primary', disabled: busy }, busy ? '处理中…' : '登记'),
            h('button', { type: 'button', className: 'winch-btn', disabled: busy, onClick: () => { void reload() } }, '刷新')),

          note === null ? null : note.ok
            ? h('p', { className: 'winch-oknote' }, `✅ ${note.detail}`)
            : h('p', { className: 'winch-error', style: { margin: '0 0 12px' } },
                `已登记，但 SSH 验证没通过：${note.detail}`,
                note.hint.length > 0
                  ? h('span', { className: 'winch-hint-mono' }, `自己先验一次：${note.hint}`)
                  : null),

          machines.length === 0
            ? h('div', { className: 'winch-dashed' }, '还没有登记任何机器。')
            : h('table', { className: 'winch-table' },
                h('thead', null, h('tr', null,
                  h('th', null, 'id'), h('th', null, '地址'), h('th', null, '用户'),
                  h('th', null, '认证'), h('th', null, '备注'), h('th', null, '最近体检'), h('th', null, ''))),
                h('tbody', null, machines.map((machine) => h('tr', { key: machine.id },
                  h('td', { className: 'winch-mono' }, machine.id),
                  h('td', { className: 'winch-mono' }, `${machine.host}:${machine.port}`),
                  h('td', null, machine.user),
                  h('td', null, machine.authMethod === 'password' ? '密码' : '私钥'),
                  h('td', null, machine.label || '—'),
                  h('td', { style: { color: 'var(--dsw-alias-label-secondary)' } },
                    machine.health ? `${machine.health.summary}（${ago(machine.health.at)}）` : '未体检'),
                  h('td', { style: { textAlign: 'right' } },
                    h('button', {
                      type: 'button', className: 'winch-btn', disabled: busy,
                      onClick: () => { void run({ action: 'drop', id: machine.id }) },
                    }, '移除'))))))))
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'winch-machines',
          order: 100,
          label: '部署机器',
        }, MachinesPage))

        ctx.inject(['sidebarRightTabs'], (scope) => {
          const disposers = []
          const own = (disposer) => { if (typeof disposer === 'function') disposers.push(disposer) }
          try {
            const tabs = scope.sidebarRightTabs
            if (tabs === undefined || typeof tabs.register !== 'function') return

            own(tabs.register({
              id: TAB_ID,
              kind: TAB_KIND,
              title: () => '部署概览',
              keepMounted: true,
              guide: [{
                id: 'deployment-overview',
                order: 20,
                title: () => '部署状态',
                description: () => '查看当前部署进度、节点状态和服务健康',
              }],
            }))

            own(scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
              name: 'sidebar.right.pane.tab',
              key: TAB_ID,
            }, DeploymentPanel)))

            own(scope.slots.inject('sidebar.right.pane.tab.title', () => scope.slots.register({
              name: 'sidebar.right.pane.tab.title',
              key: TAB_ID,
            }, PanelTitle)))
          } catch (error) {
            for (const disposer of disposers) disposer()
            console.warn('[winch] 右侧栏注册失败，设置页仍然可用：', error)
            return
          }

          return () => { for (const disposer of disposers) disposer() }
        })
      },
    }
  },
})
