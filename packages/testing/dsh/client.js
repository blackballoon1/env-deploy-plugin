window.__ModuleLoader__.load({
  id: 'dsh-plugin-ascend-test',
  factory(require) {
    const { createElement, useEffect, useRef, useState, useSyncExternalStore } = require('react')
    const namespace = 'ascendTest', kind = 'model-testing', id = 'dsh-plugin-ascend-test'
    const labels = {
      zh: { title: 'POC 测试', description: '管理 POC 用例并评测已部署服务' },
      en: { title: 'POC Testing', description: 'Manage POC cases and evaluate existing services' },
    }
    const performancePrompt = [
      '服务URL：http://ip/xxx/，',
      '帮我做以下两个性能测试场景',
      '1、输入512，输出20，缓存命中0，并发64、128、256、384、512、768，请求数=并发数*3',
      '2、输入128K，输出1K，缓存命中90%，并发32、48、64、128，请求数固定960，前缀数1',
    ].join('\n')
    return {
      inject: ['locale','slots','sidebarRightTabs','sidebarRight','uiSession'],
      apply(ctx) {
        const current = ctx.uiSession.adapter.current
        const currentSessionId = () => current.getSnapshot().key
        const subscribeCurrent = (notify) => current.subscribe(notify)
        const listeners = new Set()
        const subscribe = (notify) => {
          listeners.add(notify)
          return () => listeners.delete(notify)
        }

        const visiblePanels = new Map()
        const visibleFor = sessionId => [...visiblePanels.values()].includes(sessionId)
        const notifyTemplates = () => { for (const notify of listeners) notify() }
        const validDraft = (text) => typeof text === 'string' && text.trim() && text.length <= 8192 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufffc]/u.test(text)
        function appendToComposer(sessionId, text) {
          const binding = current.getSnapshot()
          if (!sessionId || binding.key !== sessionId) return '当前会话已切换，请重新打开模板。'
          if (!validDraft(text)) return '模板文本为空、过长或包含无效字符。'
          try {
            const conversation = binding.ctx?.get('conversation')
            const shell = conversation?.input.for(binding.ctx), actions = binding.props?.inputActions
            // Detect coordinates count reference/quote chips as one character.
            const draft = shell?.projection?.detectText
            if (typeof draft !== 'string' || !shell.editor?.getRootElement()?.isContentEditable || shell.snapshot.phase !== 'plain' || conversation.blocks?.storeFor(sessionId).getSnapshot() !== undefined || !actions) return '当前对话输入框不可编辑。'
            const span = actions.captureInsertion()
            if (!actions.insertText((draft && !draft.endsWith('\n') ? '\n' : '') + text, {...span,start:draft.length,end:draft.length})) return '草稿已变化，请重试。'
            try { shell.focus?.() } catch { /* Insertion already succeeded; do not invite a duplicate. */ }
          } catch { return '当前 DSH 无法填入草稿，请检查输入框。' }
        }

        function ComposerTemplates({ sessionId }) {
          const activeId = useSyncExternalStore(subscribeCurrent, currentSessionId)
          const visible = useSyncExternalStore(subscribe, () => visibleFor(activeId))
          if (!visible || !activeId || (sessionId && sessionId !== activeId)) return null
          return createElement(ComposerTemplatePicker, { key: activeId, sessionId: activeId })
        }

        const glyphs = {
          library: 'M4 6h12v14H4z M8 3h12v13 M7 10h6 M7 14h4',
          performance: 'M4 18a9 9 0 1 1 16 0 M12 14l4-5 M7 18h10',
          arrow: 'm6 9 6 6 6-6',
        }
        function icon(name, flipped) {
          return createElement('svg', { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false, style: flipped ? { transform: 'rotate(180deg)' } : undefined }, createElement('path', { d: glyphs[name] }))
        }
        const pickerCss = `
          .poc-picker { box-sizing:border-box; width:calc(100% - 2 * var(--dsh-composer-side-clearance,16px)); max-width:var(--dsh-composer-card-max-width,952px); margin:4px auto; text-align:start; color:inherit; font:inherit; font-size:13px; }
          .poc-picker summary,.poc-picker button { box-sizing:border-box; display:inline-flex; align-items:center; gap:6px; border:1px solid transparent; border-radius:7px; cursor:pointer; font:inherit; line-height:1.35; color:inherit; background:transparent; padding:6px 9px; }
          .poc-picker summary { list-style:none; width:max-content; color:var(--dsw-alias-label-secondary,inherit); }
          .poc-picker summary::-webkit-details-marker { display:none; }
          .poc-picker summary svg:last-child { width:12px; }
          .poc-picker summary:hover,.poc-picker[open] summary,.poc-picker button:hover { background:color-mix(in srgb,currentColor 7%,transparent); }
          .poc-picker-body { box-sizing:border-box; width:min(100%,520px); margin:6px 0 8px; padding:8px; background:color-mix(in srgb,currentColor 3%,transparent); border-radius:14px; }
          .poc-picker-choices { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,190px),1fr)); gap:3px; }
          .poc-picker-choices button { display:grid; grid-template-columns:32px 1fr; column-gap:10px; row-gap:2px; text-align:start; padding:8px; border:0; border-radius:9px; font-weight:600; }
          .poc-picker-choices button svg { grid-row:span 2; align-self:center; box-sizing:content-box; padding:8px; border-radius:9px; color:var(--dsw-alias-label-secondary,inherit); background:color-mix(in srgb,currentColor 6%,transparent); }
          .poc-picker-choices small { grid-column:2; font-size:11px; font-weight:400; color:var(--dsw-alias-label-secondary,inherit); }
          .poc-picker-choices button[aria-pressed=true] { background:color-mix(in srgb,#6582dc 15%,transparent); box-shadow:inset 3px 0 #7893e0; }
          .poc-picker-preview { margin:8px 4px 2px; padding-top:10px; border-top:1px solid color-mix(in srgb,currentColor 12%,transparent); }
          .poc-picker-preview strong { display:block; padding-inline:3px; font-size:12px; }
          .poc-picker textarea { display:block; box-sizing:border-box; width:100%; margin:6px 0 8px; padding:9px 10px; resize:vertical; background:transparent; color:inherit; border:1px solid color-mix(in srgb,currentColor 16%,transparent); border-radius:8px; font:inherit; line-height:1.6; }
          .poc-picker-actions { display:flex; align-items:center; flex-wrap:wrap; justify-content:space-between; gap:6px; } .poc-picker-actions small { font-size:11px; color:var(--dsw-alias-label-secondary,inherit); }
          .poc-picker-actions button { color:white; background:#405bb3; padding:7px 12px; } .poc-picker-actions button:hover { background:#354d99; }
          .poc-picker button:disabled { opacity:.5; cursor:not-allowed; } .poc-picker :focus-visible { outline:2px solid currentColor; outline-offset:2px; }
          .poc-picker [role=status] { margin-top:8px; }
        `

        function ComposerTemplatePicker({ sessionId }) {
          const [draft, setDraft] = useState(null)
          const [status, setStatus] = useState('')
          const [open, setOpen] = useState(false)
          const insert = () => {
            if (!visibleFor(sessionId)) return setStatus('请先打开当前会话的 POC 测试工作台。')
            const error = appendToComposer(sessionId, draft)
            if (error) return setStatus(error)
            setDraft(null)
            setStatus('已追加到草稿末尾，尚未发送。')
          }
          return createElement('details', {
            'data-poc-composer-templates': '', className: 'poc-picker',
            onToggle: event => {
              setOpen(event.currentTarget.open)
              if (!event.currentTarget.open) { setDraft(null); setStatus('') }
            },
          },
            createElement('summary', { title: '选择并预览提示词模板' }, icon('library'), '提示词模板', icon('arrow', open)),
            createElement('style', null, pickerCss),
            createElement('div', { className: 'poc-picker-body' },
              createElement('div', { role: 'group', 'aria-label': '选择提示词模板', className: 'poc-picker-choices' },
                createElement('button', { type: 'button', 'aria-pressed': draft !== null, onClick: () => {
                  setDraft(performancePrompt); setStatus('')
                } }, icon('performance'), '性能测试', createElement('small', null, '512 → 20 和 128K → 1K 多档并发'))),
              draft !== null && createElement('div', { className: 'poc-picker-preview' },
                createElement('strong', null, '性能测试 · 草稿预览'),
                createElement('textarea', { 'aria-label': '模板预览', value: draft, rows: 7, maxLength: 8192, onChange: event => setDraft(event.target.value) }),
                createElement('div', { className: 'poc-picker-actions' }, createElement('small', null, '请替换服务 URL。填入后不会自动发送。'),
                  createElement('button', { type: 'button', disabled: !validDraft(draft), onClick: insert }, '填入对话框'))),
              status && createElement('div', { role: 'status' }, status)))
        }

        function Panel({ t, useTabInfo, sessionId: tabSessionId }) {
          const tabInfo = useTabInfo?.()
          const sessionId = useSyncExternalStore(subscribeCurrent, currentSessionId)
          const visible = (!tabSessionId || tabSessionId === sessionId) && tabInfo?.tab?.visible === true
          const frame = useRef(null)
          const [build, setBuild] = useState('')
          useEffect(() => {
            if (!sessionId || !visible) return
            visiblePanels.set(frame, sessionId)
            notifyTemplates()
            return () => { visiblePanels.delete(frame); notifyTemplates() }
          }, [sessionId, visible])
          useEffect(() => {
            let done = false
            fetch(new URL('model-testing/version', document.baseURI)).then(r => r.ok ? r.json() : null)
              .then(v => { if (!done && v?.build) setBuild(v.build) }).catch(() => {})
            return () => { done = true }
          }, [])
          useEffect(() => {
            const target = frame.current?.contentWindow, origin = window.location.origin
            if (!target || !sessionId) return
            const ready = event => {
              if (event.origin !== origin || event.source !== target) return
              const data = event.data
              if (data?.type === 'model-testing:ready') target.postMessage({ type: 'model-testing:session', sessionId }, origin)
              if (data?.type === 'model-testing:append-draft') {
                const { requestId } = data
                const ok = data.sessionId === sessionId && typeof requestId === 'string' && !appendToComposer(sessionId, data.text)
                target.postMessage({ type: 'model-testing:append-draft-result', requestId, ok }, origin)
              }
            }
            window.addEventListener('message', ready)
            target.postMessage({ type: 'model-testing:session', sessionId }, origin)
            return () => window.removeEventListener('message', ready)
          }, [sessionId, build])
          return createElement('iframe', {
            key: sessionId + ':' + build, ref: frame, title: t('title'), src: './model-testing/?embedded=1&v=' + build,
            style: { display: 'block', width: '100%', height: '100%', minHeight: 0, border: 0 },
          })
        }

        ctx.effect(() => ctx.locale.register(namespace, labels))
        const t = ctx.locale.bind(namespace)
        const title = () => t('title')
        ctx.effect(() => ctx.sidebarRightTabs.register({
          id,
          kind,
          title,
          keepMounted: true,
          guide: [{ id: kind, order: 46, title, description: () => t('description') }],
        }))
        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab',
          key: id,
          locale: namespace,
        }, Panel)))
        ctx.effect(() => ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock', id: `${id}.templates`, order: 31,
        }, ComposerTemplates)))
      },
    }
  },
})
