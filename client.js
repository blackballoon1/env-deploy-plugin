/**
 * Winch 的浏览器半。
 *
 * 视觉层用**组件内样式表**（一张 <style>），而不是满地内联 style：
 * 内联样式没有 :hover / :focus / 过渡，做不出宿主的质感。
 * 所有颜色走 `--dsw-alias-*` 主题 token，跟随深浅色。
 *
 * 两个面：
 *   1. 右侧栏「机队」面板（主界面）
 *   2. 设置 → 部署机器（备用入口）
 * 数据都来自 Host 同源路由 `/winch/api/machines`。
 */

window.__ModuleLoader__.load({
  id: '@local/winch',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useState } = React

    const API = '/winch/api/machines'
    const TAB_ID = '@local/winch/fleet'
    const TAB_KIND = 'winch'

    const CSS = `
.winch-root { display:flex; flex-direction:column; height:100%; min-height:0; font-size:13px; color:var(--dsw-alias-label-primary); }
.winch-hd { display:flex; align-items:center; gap:8px; padding:12px 12px 6px; }
.winch-hd-title { margin:0; font-size:13px; font-weight:600; }
.winch-badge { font-size:11px; line-height:1; padding:2px 7px; border-radius:999px; background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-secondary); }
.winch-tools { margin-left:auto; display:flex; gap:2px; }
.winch-btn { font:inherit; font-size:12px; line-height:1; padding:5px 8px; border:0; border-radius:6px; cursor:pointer; background:transparent; color:var(--dsw-alias-label-secondary); transition:background .12s, color .12s; }
.winch-btn:hover { background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-primary); }
.winch-btn:disabled { opacity:.45; cursor:default; }
.winch-body { flex:1; min-height:0; overflow-y:auto; padding:2px 12px 12px; display:flex; flex-direction:column; gap:6px; }
.winch-card { padding:9px 11px; border-radius:8px; background:var(--dsw-alias-bg-layer-1); transition:background .12s; }
.winch-card:hover { background:var(--dsw-alias-bg-layer-2); }
.winch-line { display:flex; align-items:center; gap:7px; }
.winch-dot { width:6px; height:6px; border-radius:50%; flex:none; background:var(--dsw-alias-state-success-primary); }
.winch-host { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12.5px; }
.winch-del { margin-left:auto; opacity:0; transition:opacity .12s; }
.winch-card:hover .winch-del, .winch-del:focus-visible { opacity:1; }
.winch-meta { margin-top:3px; display:flex; align-items:center; gap:6px; font-size:11px; color:var(--dsw-alias-label-secondary); }
.winch-sep { color:var(--dsw-alias-border-l2); }
.winch-form { margin:2px 12px 10px; padding:12px; border-radius:10px; background:var(--dsw-alias-bg-layer-1); display:flex; flex-direction:column; gap:9px; }
.winch-field { display:flex; flex-direction:column; gap:4px; min-width:0; }
.winch-label { font-size:11px; color:var(--dsw-alias-label-secondary); }
.winch-input { font:inherit; font-size:12.5px; width:100%; box-sizing:border-box; padding:6px 8px; border-radius:6px; border:1px solid var(--dsw-alias-border-l1); background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); transition:border-color .12s; }
.winch-input:focus { outline:none; border-color:var(--dsw-alias-brand-primary); }
.winch-input::placeholder { color:var(--dsw-alias-state-idle-primary); }
.winch-row { display:flex; gap:8px; }
.winch-primary { font:inherit; font-size:12.5px; padding:7px 12px; border:0; border-radius:6px; cursor:pointer; background:var(--dsw-alias-brand-primary); color:#fff; transition:opacity .12s; }
.winch-primary:hover { opacity:.9; }
.winch-primary:disabled { opacity:.55; cursor:default; }
.winch-empty { padding:22px 12px; text-align:center; font-size:12px; line-height:1.6; color:var(--dsw-alias-label-secondary); }
.winch-error { margin:0 12px 8px; padding:8px 10px; border-radius:8px; font-size:11.5px; line-height:1.5; color:var(--dsw-alias-state-error-primary); background:var(--dsw-alias-bg-layer-1); border-left:2px solid var(--dsw-alias-state-error-primary); }
.winch-page { padding:2px; max-width:820px; }
.winch-page-hd { display:flex; align-items:baseline; gap:10px; margin-bottom:2px; }
.winch-page-title { margin:0; font-size:15px; font-weight:600; }
.winch-page-hint { margin:4px 0 16px; font-size:12px; line-height:1.6; color:var(--dsw-alias-label-secondary); }
.winch-page-form { display:flex; flex-wrap:wrap; gap:10px; align-items:flex-end; padding:14px; margin-bottom:18px; border-radius:10px; background:var(--dsw-alias-bg-layer-1); }
.winch-table { width:100%; border-collapse:collapse; font-size:13px; }
.winch-table th { text-align:left; font-weight:500; font-size:11.5px; letter-spacing:.02em; padding:6px 10px; color:var(--dsw-alias-label-secondary); border-bottom:1px solid var(--dsw-alias-border-l1); }
.winch-table td { padding:10px; border-bottom:1px solid var(--dsw-alias-border-l1); }
.winch-table tr:hover td { background:var(--dsw-alias-bg-layer-1); }
.winch-mono { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12.5px; }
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

    /** 机器清单的共享状态：两个面各渲染一份，数据同一来源。 */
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
          await call(payload)
          await reload()
          return true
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

    // ---------- 右侧栏面板 ----------

    function FleetPanel() {
      const { machines, error, busy, reload, run } = useMachines()
      const [form, setForm] = useState(EMPTY_FORM)
      const [open, setOpen] = useState(false)

      const update = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value }))

      const submit = async (event) => {
        event.preventDefault()
        const ok = await run({
          action: 'add',
          host: form.host.trim(),
          user: form.user.trim(),
          port: Number(form.port),
          password: form.password,
          label: form.label.trim() || undefined,
        })
        if (ok) {
          setForm({ ...EMPTY_FORM, user: form.user })
          setOpen(false)
        }
      }

      return h('div', { className: 'winch-root' },
        stylesheet(),

        h('div', { className: 'winch-hd' },
          h('h3', { className: 'winch-hd-title' }, '机队'),
          h('span', { className: 'winch-badge' }, `${machines.length} 台`),
          h('div', { className: 'winch-tools' },
            h('button', {
              type: 'button', className: 'winch-btn', disabled: busy,
              onClick: () => setOpen((value) => !value),
            }, open ? '取消' : '登记'),
            h('button', {
              type: 'button', className: 'winch-btn', disabled: busy,
              onClick: () => { void reload() },
            }, '刷新'))),

        error.length > 0 ? h('p', { className: 'winch-error' }, error) : null,

        open
          ? h('form', { className: 'winch-form', onSubmit: submit },
              h('label', { className: 'winch-field' },
                h('span', { className: 'winch-label' }, '地址'),
                h('input', {
                  className: 'winch-input', value: form.host, placeholder: '10.0.0.5',
                  autoFocus: true, onChange: update('host'),
                })),
              h('div', { className: 'winch-row' },
                h('label', { className: 'winch-field', style: { flex: 2 } },
                  h('span', { className: 'winch-label' }, '用户'),
                  h('input', { className: 'winch-input', value: form.user, onChange: update('user') })),
                h('label', { className: 'winch-field', style: { flex: 1 } },
                  h('span', { className: 'winch-label' }, '端口'),
                  h('input', { className: 'winch-input', type: 'number', value: form.port, onChange: update('port') }))),
              h('label', { className: 'winch-field' },
                h('span', { className: 'winch-label' }, '密码'),
                h('input', { className: 'winch-input', type: 'password', value: form.password, onChange: update('password') })),
              h('label', { className: 'winch-field' },
                h('span', { className: 'winch-label' }, '备注'),
                h('input', { className: 'winch-input', value: form.label, placeholder: 'A3 节点1', onChange: update('label') })),
              h('button', { type: 'submit', className: 'winch-primary', disabled: busy },
                busy ? '处理中…' : '登记'))
          : null,

        h('div', { className: 'winch-body' },
          machines.length === 0
            ? h('div', { className: 'winch-empty' },
                '还没有机器。', h('br'), '点右上「登记」，或在对话里说「登记 10.0.0.5，root，密码 …」。')
            : machines.map((machine) => h('div', { key: machine.id, className: 'winch-card' },
                h('div', { className: 'winch-line' },
                  h('span', { className: 'winch-dot' }),
                  h('span', { className: 'winch-host' }, `${machine.host}:${machine.port}`),
                  h('button', {
                    type: 'button', className: 'winch-btn winch-del', disabled: busy, title: '移除',
                    onClick: () => { void run({ action: 'drop', id: machine.id }) },
                  }, '移除')),
                h('div', { className: 'winch-meta' },
                  h('span', null, machine.user),
                  h('span', { className: 'winch-sep' }, '·'),
                  h('span', null, machine.authMethod === 'password' ? '密码' : '私钥'),
                  machine.label ? h('span', { className: 'winch-sep' }, '·') : null,
                  machine.label ? h('span', null, machine.label) : null)))),
      )
    }

    /** tab 胶囊上的标题。 */
    function FleetTitle() {
      return h('span', null, '机队')
    }

    // ---------- 设置页（备用入口） ----------

    function MachinesPage() {
      const { machines, error, busy, reload, run } = useMachines()
      const [form, setForm] = useState(EMPTY_FORM)
      const update = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value }))

      const submit = async (event) => {
        event.preventDefault()
        const ok = await run({
          action: 'add',
          host: form.host.trim(),
          user: form.user.trim(),
          port: Number(form.port),
          password: form.password,
          label: form.label.trim() || undefined,
        })
        if (ok) setForm({ ...EMPTY_FORM, user: form.user })
      }

      const field = (key, label, options = {}) => h('label', {
        className: 'winch-field',
        style: { width: options.width ?? 140 },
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

          machines.length === 0
            ? h('div', { className: 'winch-empty' }, '还没有登记任何机器。')
            : h('table', { className: 'winch-table' },
                h('thead', null, h('tr', null,
                  h('th', null, 'id'), h('th', null, '地址'), h('th', null, '用户'),
                  h('th', null, '认证'), h('th', null, '备注'), h('th', null, ''))),
                h('tbody', null, machines.map((machine) => h('tr', { key: machine.id },
                  h('td', { className: 'winch-mono' }, machine.id),
                  h('td', { className: 'winch-mono' }, `${machine.host}:${machine.port}`),
                  h('td', null, machine.user),
                  h('td', null, machine.authMethod === 'password' ? '密码' : '私钥'),
                  h('td', null, machine.label || '—'),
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
              title: () => '机队',
              keepMounted: true,
              guide: [{
                id: 'fleet',
                order: 20,
                title: () => '机队状态',
                description: () => '已登记的目标机器，与对话共享同一份清单',
              }],
            }))

            own(scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
              name: 'sidebar.right.pane.tab',
              key: TAB_ID,
            }, FleetPanel)))

            own(scope.slots.inject('sidebar.right.pane.tab.title', () => scope.slots.register({
              name: 'sidebar.right.pane.tab.title',
              key: TAB_ID,
            }, FleetTitle)))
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
