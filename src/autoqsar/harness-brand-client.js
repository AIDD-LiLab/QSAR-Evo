// QSAR-Evo application branding using the public Harness UI slots.
// Installed into the pinned brand package by scripts/prepare-branding.mjs.
window.__ModuleLoader__.load({
  id: '@deepseek-ai/dsh-client-ui-brand-official',
  factory(require) {
    const { jsx } = require('react/jsx-runtime')
    // The pinned native SettingsRoot owns its viewing state in React. Its
    // adapter binds these real callbacks, without selectors or synthetic clicks.
    function createSettingsBridge(host) {
      const channel = 'autoqsar.settings.v1'
      const origin = host.location.origin
      const embedded = host.parent !== host && origin !== 'null'
      let connected = false
      let binding
      let pending
      let active
      let language
      let disposed = false
      const send = (type, values = {}) => {
        if (embedded && !disposed) host.parent.postMessage({ channel, type, ...values }, origin)
      }
      const ready = () => {
        if (binding) send('ready', { sections: ['models', 'general'] })
        if (language) send('locale', { language })
      }
      const closed = () => {
        const requestId = active?.requestId ?? pending?.requestId
        active = undefined
        pending = undefined
        send('closed', requestId === undefined ? {} : { requestId })
      }
      const open = request => {
        if (!binding) { pending = request; return }
        pending = undefined
        active = request
        binding.openSection(request.section)
        send('opened', { section: request.section, ...(request.requestId === undefined ? {} : { requestId: request.requestId }) })
      }
      const receive = event => {
        if (disposed || !embedded || event.source !== host.parent || event.origin !== origin) return
        const message = event.data
        if (!message || typeof message !== 'object' || Array.isArray(message) || message.channel !== channel) return
        if (message.requestId !== undefined && (typeof message.requestId !== 'string' || message.requestId.length > 128)) return
        if (message.type === 'hello') { connected = true; ready() }
        else if (message.type === 'open' && ['models', 'general'].includes(message.section)) {
          connected = true
          open({ section: message.section, requestId: message.requestId })
        } else if (message.type === 'close') {
          connected = true
          const target = active ?? pending
          if (message.requestId !== undefined && message.requestId !== target?.requestId) return
          if (binding) binding.close()
          else closed()
        }
      }
      host.addEventListener('message', receive)
      return {
        bind(callbacks) {
          if (disposed) return () => {}
          if (typeof callbacks?.openSection !== 'function' || typeof callbacks?.close !== 'function') throw new TypeError('Invalid application settings binding')
          binding = callbacks
          ready()
          if (pending) open(pending)
          return () => { if (binding === callbacks) binding = undefined }
        },
        requestNavigation() {
          // Keep a standalone native page usable, including before a parent
          // completes the handshake. The desktop shell always sends hello.
          if (!embedded || !connected || disposed) return false
          send('navigate', { section: 'models' })
          return true
        },
        closed,
        setLanguage(value) {
          if (!['zh', 'en'].includes(value) || value === language) return
          language = value
          send('locale', { language })
        },
        dispose() {
          disposed = true
          binding = undefined
          pending = undefined
          active = undefined
          host.removeEventListener('message', receive)
        },
      }
    }
    function isApplicationShell(host) {
      try { return host.parent !== host && host.location.origin !== 'null' && host.parent.location.origin === host.location.origin && ['/autoqsar', '/autoqsar/'].includes(host.parent.location.pathname) }
      catch { return false }
    }
    function createProjectBridge(host, sessions, workspaces) {
      const channel = 'autoqsar.project.v1'
      const origin = host.location.origin
      const bridgeId = host.crypto.randomUUID()
      const pathKey = path => {
        if (typeof path !== 'string' || !path) return null
        const windows = /^[a-z]:[\\/]/i.test(path) || path.startsWith('\\\\') || path.startsWith('//')
        const key = windows ? path.replace(/\\/g, '/').toLowerCase() : path
        return key.length > 1 ? key.replace(/\/+$/, '') : key
      }
      const absolutePath = value => typeof value === 'string' && value.length > 0 && value.length <= 32768 && !/[\0\r\n]/.test(value) && /^(?:[a-z]:[\\/]|\\\\[^\\]+\\|\/)/i.test(value)
      let disposed = false, ready = false, revision = 0, generation = 0, committing = false
      let observed, pending
      const remembered = new Map()
      const send = (type, values = {}) => {
        if (!disposed) host.parent.postMessage({ channel, type, bridgeId, ...values }, origin)
      }
      const currentState = () => {
        const list = sessions.list.getSnapshot()
        const sessionId = list.current ?? null
        let id = sessionId, workspace = null, rootId = null
        const seen = new Set()
        while (id && !seen.has(id)) {
          seen.add(id)
          const item = list.byId[id]
          const parent = item?.parentId ?? (list.currentAddress?.childSessionId === id ? list.currentAddress.parentSessionId : sessions.subagentAddress(id)?.parentSessionId)
          if (!parent) {
            if (item && item.origin !== 'subagent') {
              rootId = id
              workspace = typeof item.cwd === 'string' && item.cwd ? item.cwd : workspaces.list.getSnapshot().items.find(entry => entry.sessionIds.includes(id))?.path ?? null
            }
            break
          }
          id = parent
        }
        // A temporarily unavailable addressed child is not an explicit clear.
        return { workspace, sessionId, rootId }
      }
      const identity = state => JSON.stringify([state.sessionId, pathKey(state.workspace)])
      const publish = requestId => {
        if (!ready || disposed) return
        const state = currentState()
        if (state.sessionId && !state.workspace) return
        observed = identity(state)
        if (state.workspace && state.rootId) {
          remembered.set(pathKey(state.workspace), state.rootId)
          for (const item of workspaces.list.getSnapshot().items) if (item.sessionIds.includes(state.rootId)) remembered.set(pathKey(item.path), state.rootId)
        }
        send('state', { revision: ++revision, workspace: state.workspace, sessionId: state.sessionId, rootId: state.rootId, ...(requestId === undefined ? {} : { requestId }) })
      }
      const cancel = message => {
        if (!pending) return
        const old = pending
        pending = undefined
        generation++
        old.cancelWait?.()
        if (old.requestId !== undefined) send('error', { requestId: old.requestId, code: 'superseded', message })
        old.resolve(false)
      }
      const candidates = workspace => {
        const list = sessions.list.getSnapshot()
        const registry = workspaces.list.getSnapshot()
        const archived = new Set(registry.archivedSessionIds)
        // Official workspace membership is validated against header realpath,
        // so it also covers historical sessions whose cwd used a junction.
        const members = new Set(registry.items.find(item => pathKey(item.path) === pathKey(workspace))?.sessionIds || [])
        return list.ids.map(id => list.byId[id]).filter(item => item && !item.parentId && item.origin !== 'subagent' && !archived.has(item.id) && (pathKey(item.cwd) === pathKey(workspace) || members.has(item.id)))
          .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      }
      const existing = workspace => {
        const options = candidates(workspace)
        const current = currentState()
        return options.find(item => item.id === current.rootId)?.id ?? options.find(item => item.id === remembered.get(pathKey(workspace)))?.id ?? options[0]?.id
      }
      const waitForMembership = (id, workspace, operation) => new Promise((resolve, reject) => {
        let finished = false, timer
        const unsubscribers = []
        const finish = error => {
          if (finished) return
          finished = true
          host.clearTimeout(timer)
          unsubscribers.forEach(unsubscribe => unsubscribe())
          operation.cancelWait = undefined
          if (error) reject(error); else resolve()
        }
        const check = () => {
          if (disposed || pending !== operation || generation !== operation.generation || candidates(workspace).some(item => item.id === id)) finish()
        }
        operation.cancelWait = () => finish()
        unsubscribers.push(sessions.list.subscribe(check), workspaces.list.subscribe(check))
        timer = host.setTimeout(() => finish(new Error('The new research session has not received its workspace metadata. Try selecting the project again.')), 10_000)
        check()
      })
      const perform = async operation => {
        const valid = () => !disposed && pending === operation && generation === operation.generation
        try {
          let id
          if (operation.workspace !== null) {
            id = existing(operation.workspace)
            if (!id) {
              let workspace = workspaces.list.getSnapshot().items.find(item => pathKey(item.path) === pathKey(operation.workspace))
              if (!workspace) workspace = await workspaces.create({ path: operation.workspace })
              if (!valid()) return
              id = existing(workspace.path) ?? await workspaces.connectWorkspace(workspace.workspaceId)
              if (!valid()) return
              if (!candidates(workspace.path).some(item => item.id === id)) await waitForMembership(id, workspace.path, operation)
              if (!valid()) return
              if (!candidates(workspace.path).some(item => item.id === id)) throw new Error('The selected workspace no longer has an available research session.')
            }
          }
          if (!valid()) return
          // Only navigation changes. Input drafts, attachments and session cwd
          // remain owned by their original sessions, including running work.
          committing = true
          try { if (id === undefined) sessions.clear(); else sessions.open(id) }
          finally { committing = false }
          pending = undefined
          publish(operation.requestId)
          operation.resolve(true)
        } catch (error) {
          if (!valid()) return
          pending = undefined
          send('error', { ...(operation.requestId === undefined ? {} : { requestId: operation.requestId }), message: String(error?.message || 'Could not select the research workspace.') })
          publish()
          operation.resolve(false)
        }
      }
      const select = (workspace, requestId) => {
        if (disposed) return Promise.resolve(false)
        if (pending?.requestId === requestId && requestId !== undefined && pathKey(pending.workspace) === pathKey(workspace)) return pending.promise
        cancel('A newer workspace selection replaced this request.')
        const operation = { workspace, requestId, generation: ++generation }
        operation.promise = new Promise(resolve => { operation.resolve = resolve })
        pending = operation
        if (ready) { operation.started = true; void perform(operation) }
        return operation.promise
      }
      const reconcile = () => {
        if (disposed) return
        if (!ready) {
          if (!workspaces.autoqsarInitialSelection.getSnapshot().ready || !workspaces.list.getSnapshot().baselinesReady || sessions.list.getSnapshot().phase !== 'ready') return
          const state = currentState()
          if (state.sessionId && !state.workspace) return
          ready = true
          send('ready')
          const restoreError = workspaces.autoqsarInitialSelection.getSnapshot().error
          if (restoreError) send('error', { message: restoreError })
          publish()
          if (pending && !pending.started) { pending.started = true; void perform(pending) }
          return
        }
        const state = currentState()
        if (identity(state) === observed) return
        observed = identity(state)
        if (committing) return
        cancel('The conversation selection changed before this workspace request completed.')
        publish()
      }
      const receive = event => {
        if (disposed || event.source !== host.parent || event.origin !== origin) return
        const message = event.data
        if (!message || typeof message !== 'object' || Array.isArray(message) || message.channel !== channel) return
        if (message.type === 'hello') {
          if (ready) { send('ready'); publish() }
        } else if (message.type === 'select' && typeof message.requestId === 'string' && message.requestId.length > 0 && message.requestId.length <= 128) {
          if (message.workspace === null || absolutePath(message.workspace)) void select(message.workspace, message.requestId)
          else {
            cancel('A newer workspace selection replaced this request.')
            send('error', { requestId: message.requestId, message: 'Select an absolute research workspace path.' })
            publish()
          }
        }
      }
      const disposers = [sessions.list.subscribe(reconcile), workspaces.list.subscribe(reconcile), workspaces.autoqsarInitialSelection.subscribe(reconcile)]
      host.addEventListener('message', receive)
      reconcile()
      return {
        get bridgeId() { return bridgeId },
        async selectWorkspace(workspaceId) {
          const workspace = workspaces.list.getSnapshot().items.find(item => item.workspaceId === workspaceId)
          if (!workspace) throw new Error('The selected research workspace is unavailable.')
          return select(workspace.path)
        },
        dispose() {
          cancel('The research conversation was closed.')
          disposed = true
          disposers.forEach(dispose => dispose())
          host.removeEventListener('message', receive)
        },
      }
    }
    function ConversationMark({ size, className }) {
      return jsx('svg', { viewBox: '0 0 24 24', width: size, height: size, className, fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, children: jsx('path', { d: 'M5 4.5h14a1.5 1.5 0 0 1 1.5 1.5v9a1.5 1.5 0 0 1-1.5 1.5H9l-5.5 4V6A1.5 1.5 0 0 1 5 4.5Z' }) })
    }
    function ConversationName({ t }) { return jsx('span', { children: t('conversations'), style: { fontSize: 14, fontWeight: 600, letterSpacing: 'normal' } }) }
    const qsarTasks = ['inspect', 'design', 'compare', 'transfer']
    function QsarTasks({ session, input, disabled, prefill, t }) {
      const hasDraft = input !== undefined && (input.draft !== '' || input.imageIds.length > 0)
      const busy = input !== undefined && input.phase !== 'plain' || session !== undefined && (session.openState !== 'open' || session.composerPhase !== 'blank' || session.running === true || session.removed === true)
      const locked = disabled || hasDraft || busy
      return jsx('section', {
        className: 'aq-qsar-starters', 'aria-label': t('tasks.label'),
        children: [
          jsx('div', { className: 'aq-qsar-grid', children: qsarTasks.map(id => jsx('button', {
            type: 'button', className: 'aq-qsar-task', disabled: locked,
            onClick: () => { if (!locked) prefill(t(`tasks.${id}.prompt`)) },
            children: [jsx('span', { className: 'aq-qsar-task-title', children: t(`tasks.${id}.title`) }), jsx('span', { className: 'aq-qsar-task-detail', children: t(`tasks.${id}.detail`) })],
          }, id)) }),
          jsx('p', { className: 'aq-qsar-task-hint', role: 'status', children: t(disabled ? 'tasks.chooseWorkspace' : hasDraft ? 'tasks.keepDraft' : busy ? 'tasks.busy' : 'tasks.hint') }),
        ],
      })
    }
    return {
      inject: ['slots', 'locale', 'sessions', 'workspaces', 'conversation'],
      apply(ctx) {
        document.title = 'QSAR-Evo'
        ctx.effect(() => {
          if (!isApplicationShell(window)) return
          const bridge = createProjectBridge(window, ctx.sessions, ctx.workspaces)
          window.__AUTOQSAR_PROJECT_BRIDGE__ = bridge
          return () => {
            bridge.dispose()
            if (window.__AUTOQSAR_PROJECT_BRIDGE__ === bridge) delete window.__AUTOQSAR_PROJECT_BRIDGE__
          }
        })
        ctx.effect(() => ctx.locale.register('autoqsar.navigation', {
          zh: { conversations: '会话' },
          en: { conversations: 'Conversations' },
        }))
        // The draft a starter fills in is a prompt: it is English in either interface language.
        const starterPrompts = {
          'tasks.inspect.prompt': 'Help me inspect molecular data for QSAR. First identify the file, SMILES or structure column, target endpoint and units. Check missing values, duplicate molecules, conflicting labels and possible data leakage, then list issues and suggested actions. Preserve the original data without overwriting files.\n\nData file:\nTarget endpoint and units:',
          'tasks.design.prompt': 'Design a QSAR modeling plan for my molecular data and prediction objective. Specify the endpoint, regression or classification task, suitable molecular representations, simple baselines, data splits and evaluation metrics. Separate development data from the final test set, and address applicability domain and uncertainty. Begin with an experiment plan and resource budget.\n\nData file:\nPrediction objective:\nAvailable compute and time:',
          'tasks.compare.prompt': 'Compare my QSAR model results. First verify matching data versions, sample IDs, test splits and endpoint units. Then compare observed prediction metrics, error distributions and applicability domains. Separate observations from interpretation and avoid conclusions based only on one best run. Link actual evaluation metrics to the corresponding research nodes.\n\nResult files:\nReference model:\nRelated research nodes:',
          'tasks.transfer.prompt': 'Find research experience that can transfer to this QSAR task. Read existing research memory and the knowledge library, giving priority to human confirmations, corrections and closed directions. List relevant evidence, applicability conditions and limitations, then propose a small testable experiment. Do not treat findings from another project as validation for the current task.\n\nCurrent research question:\nData and endpoint:',
        }
        ctx.effect(() => ctx.locale.register('autoqsar.qsar', {
          zh: {
            'tasks.label': 'QSAR 研究起点',
            'tasks.chooseWorkspace': '先在上方选择数据工作目录，再填入任务草稿。',
            'tasks.keepDraft': '已保留当前草稿。清空文字和附件后可选择新的任务起点。',
            'tasks.busy': '当前会话正在处理任务，稍后可选择新的研究起点。',
            'tasks.hint': '点击填入可编辑草稿；由你决定何时发送。',
            'tasks.inspect.title': '检查分子数据',
            'tasks.inspect.detail': 'SMILES、端点、重复与缺失值',
            ...starterPrompts,
            'tasks.design.title': '设计建模方案',
            'tasks.design.detail': '分子表征、基线与验证切分',
            'tasks.compare.title': '比较模型结果',
            'tasks.compare.detail': '相同验证方案、指标与误差分析',
            'tasks.transfer.title': '迁移研究经验',
            'tasks.transfer.detail': '查找证据、边界与可用配方',
          },
          en: {
            'tasks.label': 'QSAR research starters',
            'tasks.chooseWorkspace': 'Choose the data working folder above before adding a task draft.',
            'tasks.keepDraft': 'Your draft is preserved. Clear its text and attachments to choose another starter.',
            'tasks.busy': 'This session is working. Research starters will be available when it is ready.',
            'tasks.hint': 'Adds an editable draft; you choose when to send it.',
            'tasks.inspect.title': 'Inspect molecular data',
            'tasks.inspect.detail': 'SMILES, endpoints, duplicates and missing values',
            ...starterPrompts,
            'tasks.design.title': 'Design a modeling plan',
            'tasks.design.detail': 'Molecular representations, baselines and splits',
            'tasks.compare.title': 'Compare model results',
            'tasks.compare.detail': 'Matched validation protocol, metrics and error analysis',
            'tasks.transfer.title': 'Transfer research experience',
            'tasks.transfer.detail': 'Evidence, limits and reusable recipes',
          },
        }))
        ctx.effect(() => {
          const bridge = createSettingsBridge(window)
          window.__AUTOQSAR_SETTINGS_BRIDGE__ = bridge
          const syncLanguage = () => bridge.setLanguage(ctx.locale.getLocale().active)
          const unsubscribeLocale = ctx.locale.subscribe(syncLanguage)
          syncLanguage()
          // A component can mount before this plugin activates or after it.
          window.dispatchEvent(new Event('autoqsar:settings-bridge'))
          return () => {
            unsubscribeLocale()
            bridge.dispose()
            if (window.__AUTOQSAR_SETTINGS_BRIDGE__ === bridge) delete window.__AUTOQSAR_SETTINGS_BRIDGE__
          }
        })
        ctx.slots.inject('sidebar.brand.mark', () => ctx.slots.inject('sidebar.brand.name', function* () {
          yield ctx.slots.register({ name: 'sidebar.brand.mark' }, ConversationMark)
          yield ctx.slots.register({ name: 'sidebar.brand.name', locale: 'autoqsar.navigation' }, ConversationName)
        }))
        ctx.slots.inject('conversation.hero.tasks', () => ctx.slots.register({
          name: 'conversation.hero.tasks', locale: 'autoqsar.qsar',
          inject: sessionId => ({
            prefill(text) {
              // Re-read the real session and input stores at click time, not
              // the possibly stale render props. This method never submits.
              if (typeof text !== 'string' || text.length === 0 || !sessionId || ctx.sessions.list.getSnapshot().current !== sessionId) return false
              const actx = ctx.sessions.scope(sessionId)
              const session = actx && ctx.sessions.sessionOf(actx)?.getSnapshot()
              if (!session || session.composerPhase !== 'blank' || session.openState !== 'open' || session.running || session.removed) return false
              const input = ctx.conversation.input.for(actx)
              const state = input.state.getSnapshot()
              if (state.draft !== '' || state.imageIds.length > 0 || state.phase !== 'plain') return false
              input.setDraft(text)
              return input.state.getSnapshot().draft === text
            },
          }),
        }, QsarTasks))
      },
    }
  },
})
