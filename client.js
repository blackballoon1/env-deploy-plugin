/**
 * Winch 的浏览器半：右侧栏「部署概览」面板 + 设置页「部署机器」。
 *
 * 视觉层是一张组件内样式表，颜色全走 `--dsw-alias-*`，跟随深浅色。
 * 部署按当前页签所属会话读取；机器清单包含最近一次体检摘要。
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
.winch-primary { font:inherit; font-size:12.5px; padding:7px 12px; border:0; border-radius:6px; cursor:pointer; background:var(--dsw-alias-brand-primary); color:var(--dsw-alias-bg-base); transition:opacity .12s; }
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
.winch-dash-scroll { overflow:auto; min-height:0; flex:1; padding:0 14px 14px; display:flex; flex-direction:column; gap:8px; }
.winch-section { flex:none; padding:10px 12px; border-radius:10px; background:var(--dsw-alias-bg-layer-1); display:flex; flex-direction:column; gap:7px; }
.winch-section-title { margin:0; color:var(--dsw-alias-label-secondary); font-size:10px; font-weight:600; letter-spacing:.07em; text-transform:uppercase; }
.winch-summary { white-space:pre-wrap; overflow-wrap:anywhere; margin:0; line-height:1.5; }
.winch-json { overflow:auto; margin:0; padding:8px; background:var(--dsw-alias-bg-base); border-radius:6px; font-size:11px; }
`

    const EMPTY_FORM = { host: '', user: 'root', port: '22', password: '', label: '' }

    async function call(payload, url = API, signal) {
      const response = await fetch(url, payload === undefined
        ? { signal, cache: 'no-store', headers: { accept: 'application/json' } }
        : {
            method: 'POST', signal,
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
      const [machines, setMachines] = useState(null)
      const [error, setError] = useState('')
      const [busy, setBusy] = useState(false)

      const reload = useCallback(async () => {
        try {
          const data = await call()
          setMachines(parseMachines(data))
          setError('')
        } catch (failure) {
          setMachines(null)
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

    const phaseLabels = {
      awaiting_confirmation: '待确认方案', confirmed: '方案已确认', cancelled: '方案已放弃',
      assets_waiting: '等待下一项资产任务', assets_running: '正在准备资产', assets_failed: '资产准备失败', assets_ready: '资产已就绪',
      preflight_running: '正在预检', preflight_failed: '预检未通过', preflight_passed: '预检已通过',
    }
    const taskLabels = { image: '镜像', weights: '权重' }
    const statusLabels = { pending: '未开始', running: '进行中', completed: '已完成', failed: '失败', killed: '已终止' }
    const findingLabels = { ok: '通过', warn: '注意', fail: '未通过' }
    const timestamp = (at) => at != null && Number.isFinite(new Date(at).getTime()) ? new Date(at).toLocaleString() : '时间未知'
    function parseDeployment(data) {
      const plan = data?.deployment
      if (plan === null) return null
      if (!plan || typeof plan.id !== 'string' || !plan.id || typeof plan.phase !== 'string' ||
          typeof plan.summary !== 'string' || !Array.isArray(plan.assets) || !Array.isArray(plan.changes) ||
          !plan.changes.every(text => typeof text === 'string') || !Array.isArray(plan.events)) throw new Error('部署接口返回了不完整的方案')
      return plan
    }
    function parseMachines(data) {
      if (!Array.isArray(data?.machines)) throw new Error('机器接口返回的数据无效')
      return data.machines
    }

    // The same scoped URL and decision payload are used by reads and user actions.
    function deploymentUrl(id) {
      return typeof id === 'string' && id.trim() ? '/winch/api/deployment?sessionId=' + encodeURIComponent(id) : null
    }
    function decisionRequest(sessionId, plan, action) {
      const url = deploymentUrl(sessionId)
      if (!url || !plan?.id || plan.phase !== 'awaiting_confirmation' || !['confirm', 'cancel'].includes(action)) return null
      return { url, payload: { action, id: plan.id, sessionId } }
    }
    // Panel instances are keyed by session; closing/hiding a tab aborts reads and stops polling.
    function useSnapshot(url, parse, revision) {
      const [state, setState] = useState({ loading: true })
      const generation = useRef(0)
      useEffect(() => {
        const controller = new AbortController()
        let timer
        async function poll() {
          const start = generation.current
          try {
            const value = parse(await call(undefined, url, controller.signal))
            if (!controller.signal.aborted && start === generation.current) setState({ value })
          } catch (error) {
            if (!controller.signal.aborted && start === generation.current) setState({ error: String(error.message ?? error) })
          } finally {
            if (!controller.signal.aborted) timer = setTimeout(poll, 4000)
          }
        }
        void poll()
        return () => { controller.abort(); clearTimeout(timer) }
      }, [url, parse, revision])
      return { ...state, accept(value) { generation.current++; setState({ value }) } }
    }

    function DeploymentPanel({ sessionId, useTabInfo }) {
      const info = useTabInfo?.()
      // sidebar.right.pane.tab is session-scoped: sessionId is a standard slot prop,
      // not a tab navigation parameter or the currently selected global Session.
      if (!info?.tab || !deploymentUrl(sessionId)) {
        return h('p', { role: 'status' }, '无法识别此页签所属会话，未读取部署或发送操作。')
      }
      if (!info.tab.visible) return null
      return h(SessionOverview, { key: sessionId, sessionId })
    }

    function SessionOverview({ sessionId }) {
      const url = deploymentUrl(sessionId)
      const [revision, refresh] = useState(0)
      const deployment = useSnapshot(url, parseDeployment, revision)
      const machines = useSnapshot(API, parseMachines, revision)
      const plan = deployment.value
      const [actionError, setActionError] = useState('')
      const [busy, setBusy] = useState(false)
      const [decidedId, setDecidedId] = useState(null)
      const active = useRef(null)
      useEffect(() => () => active.current?.abort(), [])
      async function decide(action) {
        const request = decisionRequest(sessionId, plan, action)
        if (!request || active.current || decidedId === plan.id) return
        const controller = new AbortController()
        active.current = controller
        setBusy(true)
        setActionError('')
        try {
          const result = parseDeployment(await call(request.payload, request.url, controller.signal))
          if (result?.id !== plan.id) throw new Error('返回的方案与当前方案不一致，请刷新')
          if (!controller.signal.aborted) { deployment.accept(result); setDecidedId(plan.id) }
        } catch (error) {
          if (!controller.signal.aborted) setActionError(String(error.message ?? error))
        } finally {
          if (!controller.signal.aborted) { setBusy(false); refresh(n => n + 1) }
          active.current = null
        }
      }
      const section = (title, ...children) => h('section', { className: 'winch-section' }, h('h4', { className: 'winch-section-title' }, title), ...children)
      const errorNote = (message) => h('div', { className: 'winch-error', role: 'alert' }, message)
      return h('div', { className: 'winch-dash' }, stylesheet(),
        h('header', { className: 'winch-dash-head' }, h('h3', { className: 'winch-dash-title' }, '部署概览'),
          h('button', { type: 'button', className: 'winch-btn winch-tools', disabled: busy, onClick: () => refresh(n => n + 1) }, '刷新')),
        h('div', { className: 'winch-dash-scroll' },
          deployment.loading ? section('本次部署', '正在读取本会话部署…') : deployment.error ? errorNote(`部署读取失败：${deployment.error}`) : !plan ? section('本次部署', '本会话尚未生成部署方案。请在当前对话中说明要部署的模型和机器。') : h(React.Fragment, null,
            section('当前阶段', h('strong', null, phaseLabels[plan.phase] ?? plan.phase), `更新于 ${timestamp(plan.updatedAt)}`,
              plan.phase === 'confirmed' ? '请回到当前对话，发送「继续部署」以开始准备资产。' : null),
            section('部署方案', h('div', { className: 'winch-meta' }, `方案 ${plan.id}`, plan.model && ` · ${plan.model}`),
              plan.source && h('div', { className: 'winch-meta' }, `方案来源：${plan.source}`),
              plan.blockIds?.length > 0 && h('div', { className: 'winch-meta' }, `文档块：${plan.blockIds.join('、')}`),
              h('p', { className: 'winch-summary' }, plan.summary),
              h('strong', null, '改动清单'), plan.changes.length ? h('ul', null, plan.changes.map((text, i) => h('li', { key: i }, text))) : '没有列出的改动',
              h('strong', null, '资产准备参数'), plan.assets.length ? h('pre', { className: 'winch-json' }, JSON.stringify(plan.assets, null, 2)) : '无需准备资产',
              plan.phase === 'awaiting_confirmation' && decidedId !== plan.id ? h('div', { className: 'winch-row' },
                h('button', { className: 'winch-primary', disabled: busy, onClick: () => decide('confirm') }, '确认此方案'),
                h('button', { className: 'winch-btn', disabled: busy, onClick: () => decide('cancel') }, '放弃此方案')) : null),
            plan.tasks?.length ? section('资产任务', plan.tasks.map((task, i) => h('div', { key: i },
              h('strong', null, `${taskLabels[task.action] ?? task.action}：${statusLabels[task.status] ?? task.status}`),
              task.results?.map((result, j) => h('div', { key: j }, `${result.machine} · ${result.ok ? '成功' : '失败'} · ${result.note}`))))) : null,
            plan.preflight ? section('预检结果', h('strong', null, plan.preflight.verdict),
              plan.preflight.findings?.map((finding, i) => h('div', { key: i },
                `${finding.label} · ${findingLabels[finding.status] ?? finding.status}：${finding.detail}`))) : null,
            section('最近动态', plan.events.length ? [...plan.events].reverse().map((event, i) => h('div', { key: i }, `${timestamp(event.at)} · ${event.text}`)) : '尚无阶段事件。')),
          actionError && errorNote(`方案操作失败：${actionError}`),
          section('已登记机器 · 最近体检', machines.loading ? '正在读取体检记录…' : machines.error ? errorNote(`体检读取失败：${machines.error}`) :
            !machines.value.length ? '尚未登记机器。请先在设置的「部署机器」中登记目标机器。' : machines.value.map(machine => h('div', { key: machine.id },
              h('strong', null, machine.label ? `${machine.label} · ${machine.host}` : machine.host),
              h('div', null, machine.health ? `${timestamp(machine.health.at)} · ${machine.health.summary}` : '尚未体检，请在会话中执行机器体检。'))))))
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
            machines && !error ? h('span', { className: 'winch-badge' }, `共 ${machines.length} 台`) : null),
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

          machines === null ? (error ? null : h('div', { role: 'status' }, '正在读取机器清单…')) : machines.length === 0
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
      deploymentContracts: { deploymentUrl, decisionRequest, parseDeployment, parseMachines, statusLabels },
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
                description: () => '查看本会话的方案、部署阶段和机器最近体检',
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
