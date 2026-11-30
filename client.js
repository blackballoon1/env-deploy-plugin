/**
 * Winch 的浏览器半 —— 设置页里的「机器管理」。
 *
 * 为什么是设置页而不是右侧栏：右侧栏按会话存布局，没有会话就不存在；
 * 而管理机器清单是随时要做的操作，放在设置里更自然。
 *
 * 数据来自 Host 的同源路由 `/winch/api/machines`（见 host/api.js）：
 * 设置页没有会话，`ctx.remote.commands` 那条路走不通；手写 bundle 也没有
 * Typert 生成的 Remote 描述符。
 */

window.__ModuleLoader__.load({
  id: '@local/winch',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useState } = React

    const API = '/winch/api/machines'

    /** 只用主题 token，不自带调色板，这样跟随界面深浅色。 */
    const style = {
      header: { display: 'flex', alignItems: 'baseline', gap: 12, marginBottom: 4 },
      title: { fontSize: 15, fontWeight: 600, margin: 0, color: 'var(--dsw-alias-label-primary)' },
      count: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)' },
      hint: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)', margin: '0 0 16px' },
      form: {
        display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'flex-end',
        padding: 12, marginBottom: 16, borderRadius: 8,
        background: 'var(--dsw-alias-bg-layer-1)',
        border: '1px solid var(--dsw-alias-border-l1)',
      },
      field: { display: 'flex', flexDirection: 'column', gap: 4 },
      label: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)' },
      input: {
        fontSize: 13, padding: '5px 8px', borderRadius: 6,
        color: 'var(--dsw-alias-label-primary)',
        background: 'var(--dsw-alias-bg-base)',
        border: '1px solid var(--dsw-alias-border-l1)',
        fontFamily: 'inherit',
      },
      primary: {
        fontSize: 13, padding: '6px 14px', borderRadius: 6, cursor: 'pointer',
        color: '#fff', background: 'var(--dsw-alias-brand-primary)',
        border: '1px solid var(--dsw-alias-brand-primary)',
      },
      ghost: {
        fontSize: 12, padding: '3px 8px', borderRadius: 6, cursor: 'pointer',
        color: 'var(--dsw-alias-label-secondary)',
        background: 'transparent',
        border: '1px solid var(--dsw-alias-border-l1)',
      },
      danger: {
        fontSize: 12, padding: '3px 8px', borderRadius: 6, cursor: 'pointer',
        color: 'var(--dsw-alias-state-error-primary)',
        background: 'transparent',
        border: '1px solid var(--dsw-alias-border-l1)',
      },
      error: {
        fontSize: 12, margin: '0 0 12px', padding: '8px 10px', borderRadius: 6,
        color: 'var(--dsw-alias-state-error-primary)',
        background: 'var(--dsw-alias-bg-layer-1)',
        border: '1px solid var(--dsw-alias-state-error-primary)',
      },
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
      mono: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12 },
      empty: { fontSize: 13, color: 'var(--dsw-alias-label-secondary)', padding: '20px 0' },
    }

    const EMPTY_FORM = { host: '', user: 'root', port: '22', password: '', label: '' }

    /** 发一个请求，失败时把后端的 error 文本抛出来。 */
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

    function MachinesPage() {
      const [machines, setMachines] = useState([])
      const [form, setForm] = useState(EMPTY_FORM)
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

      const update = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value }))

      const submit = async (event) => {
        event.preventDefault()
        setBusy(true)
        try {
          await call({
            action: 'add',
            host: form.host.trim(),
            user: form.user.trim(),
            port: Number(form.port),
            password: form.password,
            label: form.label.trim() || undefined,
          })
          setForm({ ...EMPTY_FORM, user: form.user })
          await reload()
        } catch (failure) {
          setError(String(failure.message ?? failure))
        } finally {
          setBusy(false)
        }
      }

      const remove = async (id) => {
        setBusy(true)
        try {
          await call({ action: 'drop', id })
          await reload()
        } catch (failure) {
          setError(String(failure.message ?? failure))
        } finally {
          setBusy(false)
        }
      }

      const field = (key, label, options = {}) => h('label', { style: style.field },
        h('span', { style: style.label }, label),
        h('input', {
          style: { ...style.input, width: options.width ?? 140 },
          type: options.type ?? 'text',
          value: form[key],
          placeholder: options.placeholder ?? '',
          onChange: update(key),
        }))

      return h('div', null,
        h('div', { style: style.header },
          h('h2', { style: style.title }, '部署目标机器'),
          h('span', { style: style.count }, `共 ${machines.length} 台`)),
        h('p', { style: style.hint },
          '机器清单与凭据保存在本机 profile，重启 DSH 不会丢失。密码与私钥只进凭据存储，不会显示在任何地方。'),

        error ? h('p', { style: style.error }, error) : null,

        h('form', { style: style.form, onSubmit: submit },
          field('host', '地址', { width: 160, placeholder: '10.0.0.5' }),
          field('user', '用户', { width: 100 }),
          field('port', '端口', { width: 70, type: 'number' }),
          field('password', '密码', { width: 150, type: 'password' }),
          field('label', '备注', { width: 150, placeholder: 'A3 节点1' }),
          h('button', { type: 'submit', style: style.primary, disabled: busy }, busy ? '处理中…' : '登记'),
          h('button', {
            type: 'button', style: style.ghost, onClick: () => { void reload() }, disabled: busy,
          }, '刷新')),

        machines.length === 0
          ? h('p', { style: style.empty }, '还没有登记任何机器。填上面的表单登记第一台。')
          : h('table', { style: style.table },
              h('thead', null, h('tr', null,
                h('th', { style: style.th }, 'id'),
                h('th', { style: style.th }, '地址'),
                h('th', { style: style.th }, '用户'),
                h('th', { style: style.th }, '认证'),
                h('th', { style: style.th }, '备注'),
                h('th', { style: style.th }, ''))),
              h('tbody', null, machines.map((machine) => h('tr', { key: machine.id },
                h('td', { style: { ...style.td, ...style.mono } }, machine.id),
                h('td', { style: { ...style.td, ...style.mono } }, `${machine.host}:${machine.port}`),
                h('td', { style: style.td }, machine.user),
                h('td', { style: style.td }, machine.authMethod === 'password' ? '密码' : '私钥'),
                h('td', { style: style.td }, machine.label || '—'),
                h('td', { style: { ...style.td, textAlign: 'right' } },
                  h('button', {
                    type: 'button', style: style.danger, disabled: busy,
                    onClick: () => { void remove(machine.id) },
                  }, '移除')))))),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        // `settings.section` = 设置面板左侧导航里的一整页，属于功能插件自己的页面；
        // `settings.plugins.tab` 是「内置插件」分区的页签，那个位置是给发行版自带插件用的。
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'winch-machines',
          order: 100,
          label: '部署机器',
        }, MachinesPage))
      },
    }
  },
})
