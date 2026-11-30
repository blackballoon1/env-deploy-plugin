/**
 * Winch 的浏览器半。
 *
 * 两个面：
 *   1. **右侧栏面板**（主界面）：`sidebarRightTabs` 注册一个 tab 类型 + guide 卡片，
 *      内容在 `sidebar.right.pane.tab` 里渲染。写法照抄已验证的形态
 *      （`ctx.inject(['sidebarRightTabs'], …)` + guide 条目）。
 *   2. **设置页**（备用入口）：`settings.section` 下的一页，右侧栏不可用时仍能管理机器。
 *
 * 数据都来自 Host 的同源路由 `/winch/api/machines`：浏览器半拿不到 `ctx.storageDomain`，
 * 而设置页/面板都没有会话可用来走命令通道。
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

    /** 只用主题 token，跟随界面深浅色。 */
    const style = {
      root: { display: 'flex', flexDirection: 'column', gap: 10, padding: 12, height: '100%', boxSizing: 'border-box' },
      header: { display: 'flex', alignItems: 'baseline', gap: 8 },
      title: { fontSize: 13, fontWeight: 600, margin: 0, color: 'var(--dsw-alias-label-primary)' },
      count: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)' },
      hint: { fontSize: 11, lineHeight: 1.5, margin: 0, color: 'var(--dsw-alias-label-secondary)' },
      list: { display: 'flex', flexDirection: 'column', gap: 6, overflowY: 'auto' },
      card: {
        padding: '8px 10px', borderRadius: 8, display: 'flex', flexDirection: 'column', gap: 2,
        background: 'var(--dsw-alias-bg-layer-1)', border: '1px solid var(--dsw-alias-border-l1)',
      },
      row: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
      host: { fontSize: 12, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', color: 'var(--dsw-alias-label-primary)' },
      meta: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)' },
      form: { display: 'flex', flexDirection: 'column', gap: 6 },
      field: { display: 'flex', flexDirection: 'column', gap: 2 },
      input: {
        fontSize: 12, padding: '4px 7px', borderRadius: 6, fontFamily: 'inherit', width: '100%', boxSizing: 'border-box',
        color: 'var(--dsw-alias-label-primary)',
        background: 'var(--dsw-alias-bg-base)',
        border: '1px solid var(--dsw-alias-border-l1)',
      },
      primary: {
        fontSize: 12, padding: '5px 10px', borderRadius: 6, cursor: 'pointer',
        color: '#fff', background: 'var(--dsw-alias-brand-primary)',
        border: '1px solid var(--dsw-alias-brand-primary)',
      },
      ghost: {
        fontSize: 11, padding: '3px 8px', borderRadius: 6, cursor: 'pointer',
        color: 'var(--dsw-alias-label-secondary)', background: 'transparent',
        border: '1px solid var(--dsw-alias-border-l1)',
      },
      danger: {
        fontSize: 11, padding: '2px 6px', borderRadius: 6, cursor: 'pointer',
        color: 'var(--dsw-alias-state-error-primary)', background: 'transparent',
        border: '1px solid var(--dsw-alias-border-l1)',
      },
      error: {
        fontSize: 11, margin: 0, padding: '6px 8px', borderRadius: 6,
        color: 'var(--dsw-alias-state-error-primary)',
        background: 'var(--dsw-alias-bg-layer-1)',
        border: '1px solid var(--dsw-alias-state-error-primary)',
      },
      empty: { fontSize: 12, padding: '12px 0', color: 'var(--dsw-alias-label-secondary)' },
      table: { width: '100%', borderCollapse: 'collapse', fontSize: 13 },
      th: {
        textAlign: 'left', fontWeight: 500, fontSize: 12, padding: '6px 8px',
        color: 'var(--dsw-alias-label-secondary)',
        borderBottom: '1px solid var(--dsw-alias-border-l1)',
      },
      td: {
        padding: '8px', color: 'var(--dsw-alias-label-primary)',
        borderBottom: '1px solid var(--dsw-alias-border-l1)',
      },
      page: { padding: '4px 2px' },
    }

    const EMPTY_FORM = { host: '', user: 'root', port: '22', password: '', label: '' }

    /** 一次请求；失败时把后端给的 error 文本抛出来。 */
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

    /** 机器清单的共享逻辑：面板与设置页各渲染一份，数据同一来源。 */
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

    // ---------- 右侧栏面板 ----------

    function FleetPanel() {
      const { machines, error, busy, reload, run } = useMachines()
      const [form, setForm] = useState(EMPTY_FORM)
      const [expanded, setExpanded] = useState(false)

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
          setExpanded(false)
        }
      }

      return h('div', { style: style.root },
        h('div', { style: style.header },
          h('h3', { style: style.title }, '机队'),
          h('span', { style: style.count }, `${machines.length} 台`),
          h('span', { style: { flex: 1 } }),
          h('button', { type: 'button', style: style.ghost, onClick: () => { void reload() }, disabled: busy }, '刷新'),
          h('button', {
            type: 'button', style: style.ghost,
            onClick: () => setExpanded((value) => !value),
          }, expanded ? '收起' : '登记')),

        error.length > 0 ? h('p', { style: style.error }, error) : null,

        expanded
          ? h('form', { style: style.form, onSubmit: submit },
              h('label', { style: style.field }, h('span', { style: style.meta }, '地址'),
                h('input', { style: style.input, value: form.host, placeholder: '10.0.0.5', onChange: update('host') })),
              h('div', { style: { display: 'flex', gap: 6 } },
                h('label', { style: { ...style.field, flex: 2 } }, h('span', { style: style.meta }, '用户'),
                  h('input', { style: style.input, value: form.user, onChange: update('user') })),
                h('label', { style: { ...style.field, flex: 1 } }, h('span', { style: style.meta }, '端口'),
                  h('input', { style: style.input, type: 'number', value: form.port, onChange: update('port') }))),
              h('label', { style: style.field }, h('span', { style: style.meta }, '密码'),
                h('input', { style: style.input, type: 'password', value: form.password, onChange: update('password') })),
              h('label', { style: style.field }, h('span', { style: style.meta }, '备注'),
                h('input', { style: style.input, value: form.label, placeholder: 'A3 节点1', onChange: update('label') })),
              h('button', { type: 'submit', style: style.primary, disabled: busy }, busy ? '处理中…' : '登记'))
          : null,

        machines.length === 0
          ? h('p', { style: style.empty }, '还没有登记机器。点「登记」加一台，或在对话里让 agent 加。')
          : h('div', { style: style.list }, machines.map((machine) => h('div', { key: machine.id, style: style.card },
              h('div', { style: style.row },
                h('span', { style: style.host }, `${machine.host}:${machine.port}`),
                h('button', {
                  type: 'button', style: style.danger, disabled: busy,
                  onClick: () => { void run({ action: 'drop', id: machine.id }) },
                }, '移除')),
              h('span', { style: style.meta },
                `${machine.user} · ${machine.authMethod === 'password' ? '密码' : '私钥'} · ${machine.label || '无备注'}`)))),

        h('p', { style: style.hint },
          '这里只登记与查看；体检、拉镜像、预检都在对话里进行，与这里共享同一份数据。'),
      )
    }

    /** tab 标题槽：与 tab 类型同 key，显示在胶囊上。 */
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

      const field = (key, label, options = {}) => h('label', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
        h('span', { style: style.meta }, label),
        h('input', {
          style: { ...style.input, width: options.width ?? 140, fontFamily: 'inherit' },
          type: options.type ?? 'text', value: form[key],
          placeholder: options.placeholder ?? '', onChange: update(key),
        }))

      return h('div', { style: style.page },
        h('div', { style: style.header },
          h('h2', { style: { ...style.title, fontSize: 15 } }, '部署目标机器'),
          h('span', { style: style.count }, `共 ${machines.length} 台`)),
        h('p', { style: { ...style.hint, margin: '4px 0 12px' } },
          '机器清单与凭据保存在本机 profile，重启 DSH 不会丢失。密码与私钥只进凭据存储，不会显示在任何地方。'),
        error.length > 0 ? h('p', { style: style.error }, error) : null,
        h('form', {
          style: { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'flex-end', padding: 12, marginBottom: 16, borderRadius: 8, background: 'var(--dsw-alias-bg-layer-1)', border: '1px solid var(--dsw-alias-border-l1)' },
          onSubmit: submit,
        },
          field('host', '地址', { width: 160, placeholder: '10.0.0.5' }),
          field('user', '用户', { width: 100 }),
          field('port', '端口', { width: 70, type: 'number' }),
          field('password', '密码', { width: 150, type: 'password' }),
          field('label', '备注', { width: 150, placeholder: 'A3 节点1' }),
          h('button', { type: 'submit', style: style.primary, disabled: busy }, busy ? '处理中…' : '登记'),
          h('button', { type: 'button', style: style.ghost, onClick: () => { void reload() }, disabled: busy }, '刷新')),
        machines.length === 0
          ? h('p', { style: style.empty }, '还没有登记任何机器。')
          : h('table', { style: style.table },
              h('thead', null, h('tr', null,
                h('th', { style: style.th }, 'id'),
                h('th', { style: style.th }, '地址'),
                h('th', { style: style.th }, '用户'),
                h('th', { style: style.th }, '认证'),
                h('th', { style: style.th }, '备注'),
                h('th', { style: style.th }, ''))),
              h('tbody', null, machines.map((machine) => h('tr', { key: machine.id },
                h('td', { style: { ...style.td, ...style.host } }, machine.id),
                h('td', { style: { ...style.td, ...style.host } }, `${machine.host}:${machine.port}`),
                h('td', { style: style.td }, machine.user),
                h('td', { style: style.td }, machine.authMethod === 'password' ? '密码' : '私钥'),
                h('td', { style: style.td }, machine.label || '—'),
                h('td', { style: { ...style.td, textAlign: 'right' } },
                  h('button', { type: 'button', style: style.danger, disabled: busy, onClick: () => { void run({ action: 'drop', id: machine.id }) } }, '移除')))))),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        // 设置页：右侧栏不可用时的备用入口。
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'winch-machines',
          order: 100,
          label: '部署机器',
        }, MachinesPage))

        // 右侧栏：主界面。inject 拿到 tab 注册表，guide 出卡片，本体注册到
        // sidebar.right.pane.tab。任何一步失败都不影响上面那一页。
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
