window.__ModuleLoader__.load({
  id: 'dsh-model-router',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef, useSyncExternalStore } = React

    const NS = 'model.router'
    /** Settings namespace == the Host entry id the bundle patch inserts. */
    const NAMESPACE = 'model-router'

    /**
     * Hand-written Client Remote descriptors for the Host status service.
     * Zero-argument methods: Client $mount requires every input codec to be
     * `strict`, while Host SRC parameters always carry `src-json` codecs.
     */
    const statusMethod = method => ({
      id: 'dsh-model-router#modelRouter/' + method,
      namespace: 'modelRouter',
      method,
      service: 'modelRouterStatus',
      invocation: { kind: 'direct' },
      parameters: [],
      result: {
        mode: 'strict',
        typeSymbol: 'dsh-model-router#modelRouter/' + method + ':result',
        create: () => ({ parse: value => value }),
        jsonSchema: { type: 'array', items: { type: 'object' } },
      },
    })
    const statusRemote = {
      package: 'dsh-model-router',
      descriptors: [
        statusMethod('conversationRecent'),
        statusMethod('compactionRecent'),
      ],
      methods: {},
      events: [],
      objects: [],
    }
    const zh = {
      title: '模型与上下文',
      navSummary: '摘要模型',
      navQueue: '对话模型',
      navLimits: '压缩阈值',
      navActivity: '活动记录',
      recent: '最近压缩活动',
      recentHint: '每次压缩实际使用的模型，最新的在最上面；失败会单独标出。最多 20 条，仅保存在内存，重启后清空。',
      noActivity: '还没有压缩活动。触发一次压缩后这里会显示去向。',
      activityLoading: '读取压缩活动…',
      activityFailed: '压缩活动读取失败。',
      modelActivityLoading: '读取模型切换…',
      modelActivityFailed: '模型切换读取失败。',
      statusOk: '成功',
      statusError: '失败',
      statusDirect: '未改派',
      statusFollow: '回退对话模型',
      statusPending: '进行中',
      models: '摘要模型（按顺序备用）',
      modelsHint: '压缩时从上次成功的模型开始；失败（报错、空摘要、截断）立即在同一次压缩里改用下一个，全部失败才回退对话模型。',
      auto: '跟随当前对话',
      autoHint: '未配置任何模型时，摘要使用对话正在运行的模型。',
      chooseModel: '选择模型…',
      add: '添加备用模型',
      remove: '移除',
      moveUp: '上移',
      moveDown: '下移',
      search: '搜索模型…',
      empty: '没有匹配的模型',
      loading: '加载模型…',
      loadFailed: '模型列表加载失败',
      retry: '重试',
      saved: '已保存，下次压缩时生效。',
      failed: '保存失败，请重试。',
      unavailable: '压缩路由尚未加载，暂时无法修改。',
      readOnly: '当前部署的设置为只读。',
      account: 'DeepSeek 账号',
      clear: '清除搜索',
      note: '只改派摘要那一次调用；压缩阈值的设置在下面。',
      priority: '优先级',
      queueTitle: '对话模型（按顺序自动切换）',
      queueHint: '对话用的模型额度用完或出错停下时，如果在队列里就换成它的下一个（到末尾绕回第一个）；不在队列里才从第一个开始。续跑像你按了「继续」一样；用户自己发消息或换模型就重新从第一个开始。全部试过仍失败就停下，不会无限重试。',
      queueEmpty: '未配置时，对话模型失败就按 DSH 原样停下。',
      queueAdd: '添加对话模型',
      recentModels: '最近对话模型切换',
      recentModelsHint: '每次自动换模型的去向和原因，最新的在最上面。最多 20 条，仅保存在内存。',
      noModelActivity: '还没有自动换过模型。',
      thresholdTitle: '压缩阈值',
      thresholdHint: '达到上下文窗口的这个比例就开始压缩旧对话。留空表示使用 DSH 默认值（0.8）。改动会在下一条请求、下一次压力检查时生效。',
      thresholdRatio: '触发比例（0–1）',
      thresholdRatioHint: '默认 0.8：用到窗口的 80% 开始压缩。',
      headroom: '预留余量（token）',
      headroomHint: '默认 65536：除模型输出预留外，再留这么多 token 才触发。',
      retain: '保留最近内容（0–1）',
      retainHint: '默认 0.16：压缩后原样保留最近 16% 的上下文，必须小于触发比例。',
      thresholdSave: '保存阈值',
      thresholdReset: '恢复默认',
      thresholdSaved: '已保存，下一次请求起生效。',
      thresholdInvalidRatio: '触发比例必须是 0–1 之间的数字。',
      thresholdInvalidHeadroom: '预留余量必须是非负整数。',
      thresholdInvalidRetain: '保留比例必须是 0–1 之间的数字。',
      thresholdInvalidPair: '保留比例必须小于触发比例。',
    }

    const en = {
      title: 'Models & context',
      navSummary: 'Model routing',
      navQueue: 'Conversation failover',
      navLimits: 'Compaction thresholds',
      navActivity: 'Activity',
      recent: 'Recent compaction activity',
      recentHint: 'The model each compaction actually used, newest first; failed attempts are marked. Up to 20, in memory only, cleared on restart.',
      noActivity: 'No compaction yet. Trigger one and its route will appear here.',
      activityLoading: 'Loading compaction activity…',
      activityFailed: 'Could not load compaction activity.',
      modelActivityLoading: 'Loading model switches…',
      modelActivityFailed: 'Could not load model switches.',
      statusOk: 'ok',
      statusError: 'failed',
      statusDirect: 'unchanged',
      statusFollow: 'conversation',
      statusPending: 'running',
      models: 'Summarization models (ordered fallbacks)',
      modelsHint: 'Compaction starts at the last model that worked; a failure (error, empty summary, truncation) immediately retries the next one in the same compaction. When all fail, it follows the conversation model.',
      auto: 'Follow the conversation',
      autoHint: 'With no models configured, summaries use the conversation model.',
      chooseModel: 'Choose a model…',
      add: 'Add fallback model',
      remove: 'Remove',
      moveUp: 'Move up',
      moveDown: 'Move down',
      search: 'Search models…',
      empty: 'No matching models',
      loading: 'Loading models…',
      loadFailed: 'Could not load models',
      retry: 'Retry',
      saved: 'Saved. Applies to the next compaction.',
      failed: 'Save failed. Please retry.',
      unavailable: 'The router is not loaded, so this cannot be changed right now.',
      readOnly: 'This deployment stores settings read-only.',
      account: 'DeepSeek account',
      clear: 'Clear search',
      note: 'Only the summarization call is rerouted; the compaction threshold is configured below.',
      priority: 'Priority',
      queueTitle: 'Conversation models (automatic switch)',
      queueHint: 'When the model you are talking to runs out of quota or stops with an error, this switches to the next model after it here (wrapping to the first), or to the first model when the failed one is outside the queue. It then carries on as if you had pressed Continue. Sending a message yourself or picking a model restarts the queue at its head. If every model has been tried the turn stops instead of retrying forever.',
      queueEmpty: 'With nothing configured, a failed conversation model stops the turn, as stock DSH does.',
      queueAdd: 'Add conversation model',
      recentModels: 'Recent model switches',
      recentModelsHint: 'Where each automatic switch went and why, newest first. Up to 20, in memory only.',
      noModelActivity: 'No automatic switch yet.',
      thresholdTitle: 'Compaction threshold',
      thresholdHint: 'Compaction starts once the conversation reaches this fraction of the context window. Leave a field empty to keep the DSH default (0.8). A change applies from the next request, at its next pressure check.',
      thresholdRatio: 'Trigger ratio (0–1)',
      thresholdRatioHint: 'Default 0.8: compact at 80% of the window.',
      headroom: 'Headroom (tokens)',
      headroomHint: 'Default 65536: keep this many extra tokens below the window, on top of the model output reservation.',
      retain: 'Keep recent context (0–1)',
      retainHint: 'Default 0.16: keep the newest 16% of context verbatim. Must stay below the trigger ratio.',
      thresholdSave: 'Save thresholds',
      thresholdReset: 'Restore defaults',
      thresholdSaved: 'Saved. Applies from the next request.',
      thresholdInvalidRatio: 'The trigger ratio must be a number between 0 and 1.',
      thresholdInvalidHeadroom: 'Headroom must be a non-negative whole number of tokens.',
      thresholdInvalidRetain: 'The retained ratio must be a number between 0 and 1.',
      thresholdInvalidPair: 'The retained ratio must be below the trigger ratio.',
    }

    // Host theme tokens and the content-font axis (--dsh-content-font-size / delta)
    // only; literal colours are reserved for artwork.
    const css = `
.dcmr-page{display:flex;flex-direction:column;gap:16px;max-width:720px;color:var(--dsw-alias-label-primary);font-family:var(--dsw-font-family);font-size:var(--dsh-content-font-size,14px);line-height:calc(22px + var(--dsh-content-font-delta,0px))}
.dcmr-page h2{font-size:calc(18px + var(--dsh-content-font-delta,0px));line-height:calc(26px + var(--dsh-content-font-delta,0px));font-weight:500;margin:0;color:var(--dsw-alias-label-primary)}
.dcmr-help{font-size:var(--dsh-content-font-size-secondary,13px);line-height:calc(20px + var(--dsh-content-font-delta-secondary,0px));color:var(--dsw-alias-label-tertiary);margin:0;overflow-wrap:anywhere}
.dcmr-row{display:flex;align-items:center;gap:10px;padding:8px 0}
.dcmr-idx{font-size:var(--dsh-content-font-size-secondary,13px);color:var(--dsw-alias-label-tertiary);width:5.5em;flex:none;font-variant-numeric:tabular-nums}
.dcmr-grow{flex:1;min-width:0}
.dcmr-picker{position:relative}
.dcmr-trigger{box-sizing:border-box;font:inherit;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-3,var(--dsw-alias-bg-module-platform));border:0.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md,8px);cursor:pointer;width:100%;max-width:360px;padding:6px 12px;display:flex;gap:8px;align-items:center;justify-content:space-between;text-align:left}
.dcmr-trigger:hover,.dcmr-option:hover,.dcmr-option[data-active=true]{background:var(--dsw-alias-interactive-bg-hover)}
.dcmr-trigger:focus-visible,.dcmr-option:focus-visible,.dcmr-icon:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary)}
.dcmr-trigger:disabled,.dcmr-icon:disabled{opacity:.55;cursor:default}
.dcmr-trigger span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcmr-menu{position:absolute;left:0;top:calc(100% + 6px);z-index:1100;width:100%;min-width:280px;max-width:calc(100vw - 64px);max-height:340px;display:flex;flex-direction:column;padding:4px;border:0.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-lg,12px);background:var(--dsw-alias-bg-layer-2);box-shadow:var(--dsw-elevation-prominent);color:var(--dsw-alias-label-primary);font-size:var(--dsh-content-font-size-secondary,13px)}
.dcmr-searchrow{display:flex;align-items:center;padding:4px}
.dcmr-search{min-width:0;width:100%;font:inherit;color:inherit;background:transparent;border:0;outline:0;padding:6px 8px}
.dcmr-search::placeholder{color:var(--dsw-alias-label-caption)}
.dcmr-clear{border:0;background:transparent;color:var(--dsw-alias-label-caption);cursor:pointer;padding:4px 8px;font:inherit}
.dcmr-groups{overflow:auto;min-height:0}
.dcmr-provider{position:sticky;top:0;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-tertiary);font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px);padding:8px 8px 4px;z-index:1}
.dcmr-option{width:100%;display:flex;align-items:center;gap:10px;justify-content:space-between;font:inherit;color:inherit;background:transparent;border:0;border-radius:var(--dsw-radius-sm,6px);cursor:pointer;padding:7px 8px;text-align:left}
.dcmr-option:disabled{opacity:.55;cursor:default}
.dcmr-copy{min-width:0;display:flex;flex-direction:column;gap:2px}
.dcmr-copy span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcmr-status{font-size:var(--dsh-content-font-size-secondary,13px);color:var(--dsw-alias-label-tertiary);margin:0}
.dcmr-menu .dcmr-status{padding:12px 8px}
.dcmr-error{color:var(--dsw-alias-state-error-primary);overflow-wrap:anywhere}
.dcmr-icon{border:0.5px solid var(--dsw-alias-border-l3);background:transparent;color:var(--dsw-alias-label-primary);border-radius:var(--dsw-radius-sm,6px);cursor:pointer;padding:4px 9px;font:inherit;line-height:1.4;flex:none}
.dcmr-icon:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.dcmr-add{align-self:flex-start;margin-top:8px}
.dcmr-note{font-size:var(--dsh-content-font-size-secondary,13px);color:var(--dsw-alias-label-tertiary);margin:0;overflow-wrap:anywhere}
.dcmr-block{display:flex;flex-direction:column;gap:8px;min-width:0;padding-top:16px;border-top:0.5px solid var(--dsw-alias-border-l2)}
.dcmr-page>.dcmr-block:first-of-type{border-top:0;padding-top:0}
.dcmr-launcher{display:flex;flex-direction:column;gap:2px;width:100%;border-radius:var(--dsw-radius-sm,6px)}
.dcmr-launcher-row{box-sizing:border-box;width:100%;min-width:0;display:flex;align-items:center;gap:8px;padding:6px 8px;font:inherit;text-align:left;color:var(--dsw-alias-label-primary);background:transparent;border:0;border-radius:var(--dsw-radius-sm,6px);cursor:pointer}
.dcmr-launcher-row:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dcmr-launcher-row:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary)}
.dcmr-launcher-sub{padding-left:28px;font-size:var(--dsh-content-font-size-secondary,13px);line-height:calc(20px + var(--dsh-content-font-delta-secondary,0px));color:var(--dsw-alias-label-tertiary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dcmr-launcher-icon{width:16px;flex:none;display:inline-flex;align-items:center;justify-content:center}
.dcmr-block h3{font-size:calc(15px + var(--dsh-content-font-delta,0px));line-height:calc(22px + var(--dsh-content-font-delta,0px));font-weight:500;margin:0;color:var(--dsw-alias-label-primary)}
.dcmr-activity{font-size:var(--dsh-content-font-size-secondary,13px);line-height:calc(20px + var(--dsh-content-font-delta-secondary,0px));color:var(--dsw-alias-label-tertiary);margin:0;overflow-wrap:anywhere}
.dcmr-events{display:flex;flex-direction:column}
.dcmr-event{display:flex;gap:10px;align-items:baseline;padding:6px 0;border-bottom:0.5px solid var(--dsw-alias-border-l3)}
.dcmr-event:last-child{border-bottom:0}
.dcmr-event-time{color:var(--dsw-alias-label-caption);flex:none;font-size:var(--dsh-content-font-size-secondary,13px);font-variant-numeric:tabular-nums;white-space:nowrap}
.dcmr-event-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.dcmr-event-route{min-width:0;overflow-wrap:anywhere;font-size:var(--dsh-content-font-size,14px)}
.dcmr-event-detail{font-size:var(--dsh-content-font-size-secondary,13px);color:var(--dsw-alias-label-caption);overflow-wrap:anywhere}
.dcmr-badge[data-status=pending]{color:var(--dsw-alias-label-tertiary)}
.dcmr-badge{font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px);border-radius:var(--dsw-radius-sm,6px);padding:1px 6px;flex:none;white-space:nowrap}
.dcmr-badge[data-status=ok]{color:var(--dsw-alias-state-success-primary)}
.dcmr-badge[data-status=error]{color:var(--dsw-alias-state-error-primary)}
.dcmr-badge[data-status=direct],.dcmr-badge[data-status=follow]{color:var(--dsw-alias-label-tertiary)}
.dcmr-field{display:flex;flex-direction:column;align-items:flex-start;gap:4px;min-width:0}
.dcmr-field-label{font-size:var(--dsh-content-font-size,14px);color:var(--dsw-alias-label-primary)}
.dcmr-input{box-sizing:border-box;font:inherit;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-3,var(--dsw-alias-bg-module-platform));border:0.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-sm,6px);padding:6px 10px;width:100%;max-width:280px}
.dcmr-input:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary)}
.dcmr-input:disabled{opacity:.55}
.dcmr-field-hint{font-size:var(--dsh-content-font-size-secondary,13px);color:var(--dsw-alias-label-tertiary);margin:0}
.dcmr-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:4px}
`

    /** Rank a model name against a query: prefix hits first, then subsequence. */
    function score(name, query) {
      const s = String(name ?? '').toLowerCase()
      const q = query.trim().toLowerCase()
      if (!q) return 0
      if (s.startsWith(q)) return -1000 + s.length
      let pos = -1
      let total = 0
      for (const c of q) {
        pos = s.indexOf(c, pos + 1)
        if (pos < 0) return Infinity
        total += pos
      }
      return total
    }

    /**
     * One model picker. `openId` is owned by the page so only one menu is open
     * at a time; `onPick(selection)` bubbles the chosen provider/model up.
     */
    function Picker(props) {
      const { value, groups, loadState, t, onPick, busy, writable, openId, setOpenId } = props
      const open = openId === props.id
      const [query, setQuery] = useState('')
      const [active, setActive] = useState(0)
      const root = useRef(null)
      const search = useRef(null)
      const trigger = useRef(null)
      const items = useRef([])

      useEffect(() => {
        if (!open) return
        search.current?.focus()
        const outside = e => {
          if (!root.current?.contains(e.target)) setOpenId(null)
        }
        document.addEventListener('pointerdown', outside)
        return () => document.removeEventListener('pointerdown', outside)
      }, [open])

      const visible = groups
        .map(g => ({
          ...g,
          models: (Array.isArray(g.models) ? g.models : [])
            .map(m => ({ m, rank: score(m.name, query) }))
            .filter(x => Number.isFinite(x.rank))
            .sort((a, b) => a.rank - b.rank)
            .map(x => x.m),
        }))
        .filter(g => g.models.length)

      const selected = groups
        .flatMap(g => (Array.isArray(g.models) ? g.models : []).map(m => ({ ...m, provider: g.id })))
        .find(m => m.provider === value.provider && m.id === value.model)
      // An unsaved, freshly appended row is NOT "follow the conversation" —
      // that would make an empty slot look active. Say "choose a model".
      const label = !value.provider ? (props.placeholder ?? t('auto')) : (selected && selected.name) || value.model

      function key(e) {
        const choices = [EMPTY, ...visible.flatMap(g => g.models.map(m => ({ provider: g.id, model: m.id })))]
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation()
          setOpenId(null)
          trigger.current?.focus()
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault()
          const i = (active + (e.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length
          setActive(i)
          items.current[i]?.scrollIntoView({ block: 'nearest' })
        } else if (e.key === 'Enter' || (e.key === 'Tab' && !e.shiftKey)) {
          e.preventDefault()
          onPick(choices[active] || choices[0])
          setOpenId(null)
          trigger.current?.focus()
        } else if (e.key === 'Tab' && e.shiftKey) {
          setOpenId(null)
        }
      }

      let optionIndex = 1
      function option(selection, name, sub, i) {
        const chosen = selection.provider === value.provider && selection.model === value.model
        return h(
          'button',
          {
            key: selection.provider + '|' + selection.model,
            ref: el => { items.current[i] = el },
            type: 'button',
            className: 'dcmr-option',
            role: 'option',
            'aria-selected': chosen,
            'data-active': active === i,
            tabIndex: -1,
            disabled: busy || !writable,
            onMouseMove: () => setActive(i),
            onClick: () => { onPick(selection); setOpenId(null); trigger.current?.focus() },
          },
          h('span', { className: 'dcmr-copy' },
            h('span', null, name),
            sub && h('small', { className: 'dcmr-sub' }, sub),
          ),
          chosen && h('span', { 'aria-hidden': true }, '✓'),
        )
      }

      return h(
        'div',
        { className: 'dcmr-picker', ref: root },
        h(
          'button',
          {
            className: 'dcmr-trigger',
            ref: trigger,
            type: 'button',
            'aria-label': t('priority') + ' ' + (props.id + 1) + ': ' + label,
            'aria-haspopup': 'listbox',
            'aria-expanded': open,
            disabled: !writable || busy,
            onClick: () => {
              setQuery('')
              setActive(0)
              setOpenId(open ? null : props.id)
              props.onOpen?.()
            },
          },
          h('span', null, label),
          h('span', { 'aria-hidden': true }, '⌄'),
        ),
        open && h(
          'div',
          { className: 'dcmr-menu', onKeyDown: key },
          h('div', { className: 'dcmr-searchrow' },
            h('input', {
              ref: search,
              className: 'dcmr-search',
              placeholder: t('search'),
              'aria-label': t('search'),
              value: query,
              onChange: e => { setQuery(e.target.value); setActive(0) },
            }),
            query && h('button', {
              className: 'dcmr-clear', 'aria-label': t('clear'), type: 'button',
              onClick: () => { setQuery(''); setActive(0); search.current?.focus() },
            }, '×'),
          ),
          h('div', { className: 'dcmr-groups', role: 'listbox', 'aria-label': t('models') },
            ...visible.map(g => h('div', {
              key: g.id, role: 'group',
              'aria-label': g.id === 'deepseek-account' ? t('account') : g.name,
            },
              h('div', { className: 'dcmr-provider' }, g.id === 'deepseek-account' ? t('account') : g.name),
              ...g.models.map(m => option({ provider: g.id, model: m.id }, m.name, null, optionIndex++)),
            )),
            loadState === 'loading' && h('div', { role: 'status', className: 'dcmr-status' }, t('loading')),
            loadState === 'error' &&
              h('button', { className: 'dcmr-option', type: 'button', onClick: props.onOpen }, t('loadFailed') + ' · ' + t('retry')),
            loadState === 'ready' && !visible.length &&
              h('div', { role: 'status', className: 'dcmr-status' }, t('empty')),
          ),
        ),
      )
    }


    // Two picker families share one page, so each menu id is namespaced by its
    // list; `openId` stays a single value so only one menu is ever open.
    const EMPTY = { provider: '', model: '' }
    /** Ordered settings subpages, shared by the sidebar launcher and nav. */
    const parts = [
      ['summary', 'navSummary', 46],
      ['queue', 'navQueue', 47],
      ['limits', 'navLimits', 48],
      ['activity', 'navActivity', 49],
    ]
    /** Render every visible part of the large settings form, one page at a time. */
    const labelKey = id => 'nav' + id[0].toUpperCase() + id.slice(1)

    /** Format an epoch ms as a short local clock time. */
    function clock(at) {
      try { return new Date(at).toLocaleTimeString() } catch { return '' }
    }

    /**
     * One activity log from the Host status Remote.
     * @param props.scope - `conversation` for the model queue, otherwise compaction.
     */
    function Activity(props) {
      const { ctx, remote, t, mountError, scope, heading, hint, empty, loadingText, failedText } = props
      const method = scope === 'conversation' ? 'conversationRecent' : 'compactionRecent'
      const [entries, setEntries] = useState([])
      const [state, setState] = useState('loading')
      const [failure, setFailure] = useState('')
      useEffect(() => {
        let live = true
        let timer = null
        const load = async () => {
          try {
            // Client Remote namespaces are registered as Cordis services under
            // "remote.<namespace>". Reading ctx.remote.modelRouter directly is
            // rejected by Cordis inject checks (the plugin declares only
            // "remote.models"); ctx.get() looks up the mounted service without
            // requiring it in inject. Keep the direct read as a test fallback.
            const owner = typeof ctx?.get === 'function'
              ? ctx.get('remote.modelRouter')
              : remote?.modelRouter
            const call = owner?.[method]
            if (typeof call !== 'function') {
              if (live) {
                setFailure(mountError || 'remote.modelRouter is not mounted')
                setState('error')
              }
              return
            }
            const result = await call.call(owner)
            if (!live) return
            if (!result || !result.ok) {
              setFailure(result?.error?.message || result?.error?.code || 'unknown Remote failure')
              setState('error')
              return
            }
            setEntries(Array.isArray(result.value) ? result.value : [])
            setFailure('')
            setState('ready')
          } catch (error) {
            if (live) {
              setFailure(error instanceof Error ? error.message : String(error))
              setState('error')
            }
          }
        }
        void load()
        timer = setInterval(load, 2000)
        return () => { live = false; if (timer) clearInterval(timer) }
      }, [remote, scope])
      const label = { ok: t('statusOk'), error: t('statusError'), direct: t('statusDirect'), follow: t('statusFollow'), pending: t('statusPending') }
      const failed = mountError || state === 'error'
      return h(
        'div',
        { className: 'dcmr-block' },
        h('h3', null, heading),
        h('p', { className: 'dcmr-activity' }, hint),
        !failed && state === 'loading' && h('div', { className: 'dcmr-status', role: 'status' }, loadingText),
        failed && h('div', { className: 'dcmr-status dcmr-error', role: 'alert' }, failedText + (failure ? ' · ' + failure : '')),
        !failed && state === 'ready' && entries.length === 0 && h('div', { className: 'dcmr-status' }, empty),
        state === 'ready' && entries.length > 0 && h(
          'div',
          { className: 'dcmr-events', role: 'list', 'aria-live': 'polite', 'aria-label': heading },
          ...[...entries].reverse().map(entry => h(
            'div',
            { className: 'dcmr-event', role: 'listitem', key: entry.seq },
            h('span', { className: 'dcmr-event-time' }, clock(entry.at)),
            h('div', { className: 'dcmr-event-main' },
              h('span', { className: 'dcmr-event-route', title: entry.to }, entry.to),
              entry.detail && h('span', { className: 'dcmr-event-detail' }, entry.detail),
            ),
            h('span', { className: 'dcmr-badge', 'data-status': entry.status, title: entry.detail || '' }, label[entry.status] || entry.status)
          )),
        ),
      )
    }

    /**
     * One ordered, editable model list.
     *
     * Both lists on the page are the same widget: the summarization chain and
     * the conversation queue differ only in which config field they write and
     * in what they say around it.
     * @param props.field - config field name the list writes.
     */
    function ModelList(props) {
      const { field, routes, t, groups, loadState, busy, writable, openId, setOpenId, onOpen, save } = props
      const pick = (index, selection) => void save(routes.map((r, i) => (i === index ? selection : r)))
      const remove = index => void save(routes.filter((_, i) => i !== index))
      const move = (index, delta) => {
        const j = index + delta
        if (j < 0 || j >= routes.length) return
        const next = [...routes]
        const tmp = next[index]
        next[index] = next[j]
        next[j] = tmp
        void save(next)
      }
      return h(
        'div',
        null,
        ...routes.map((route, i) => h(
          'div',
          { className: 'dcmr-row', key: field + '-' + i },
          h('span', { className: 'dcmr-idx' }, t('priority') + ' ' + (i + 1)),
          h('div', { className: 'dcmr-grow' },
            h(Picker, {
              id: field + ':' + i,
              value: route,
              placeholder: t('chooseModel'),
              groups,
              loadState,
              t,
              busy,
              writable,
              openId,
              setOpenId,
              onPick: selection => pick(i, selection),
              onOpen,
            }),
          ),
          h('button', {
            className: 'dcmr-icon', type: 'button',
            'aria-label': t('moveUp') + ' ' + field + ' ' + (i + 1), title: t('moveUp'),
            disabled: i === 0 || busy || !writable,
            onClick: () => move(i, -1),
          }, '↑'),
          h('button', {
            className: 'dcmr-icon', type: 'button',
            'aria-label': t('moveDown') + ' ' + field + ' ' + (i + 1), title: t('moveDown'),
            disabled: i === routes.length - 1 || busy || !writable,
            onClick: () => move(i, 1),
          }, '↓'),
          h('button', {
            className: 'dcmr-icon', type: 'button',
            'aria-label': t('remove') + ' ' + field + ' ' + (i + 1), title: t('remove'),
            disabled: busy || !writable,
            onClick: () => remove(i),
          }, '×'),
        )),
        h('button', {
          className: 'dcmr-icon dcmr-add', type: 'button',
          disabled: busy || !writable,
          onClick: () => void save([...routes, { ...EMPTY }]),
        }, '+ ' + (field === 'modelQueue' ? t('queueAdd') : t('add'))),
      )
    }

    /** Read one numeric config field as the text shown in its input. */
    const fieldText = raw => (typeof raw === 'number' ? String(raw) : '')

    /**
     * The compaction threshold form.
     *
     * Numbers are validated here as well as on the Host: the settings page is
     * where a bad value is cheap to correct, and compaction-basic rejects an
     * inconsistent pair at load, which would take the whole engine down.
     */
    function Thresholds(props) {
      const { value, t, writable, busy, save, reset } = props
      const [ratio, setRatio] = useState(fieldText(value?.thresholdRatio))
      const [headroom, setHeadroom] = useState(fieldText(value?.headroomTokens))
      const [retain, setRetain] = useState(fieldText(value?.retainRatio))
      const [message, setMessage] = useState('')
      const [error, setError] = useState(false)

      // A save elsewhere (or another window) replaces the stored numbers; the
      // form follows them instead of holding a stale draft.
      useEffect(() => {
        setRatio(fieldText(value?.thresholdRatio))
        setHeadroom(fieldText(value?.headroomTokens))
        setRetain(fieldText(value?.retainRatio))
      }, [value?.thresholdRatio, value?.headroomTokens, value?.retainRatio])

      const numberOr = text => {
        const trimmed = String(text).trim()
        if (trimmed === '') return undefined
        const parsed = Number(trimmed)
        return Number.isFinite(parsed) ? parsed : Number.NaN
      }

      async function commit() {
        const nextRatio = numberOr(ratio)
        const nextHeadroom = numberOr(headroom)
        const nextRetain = numberOr(retain)
        if (nextRatio !== undefined && !(nextRatio > 0 && nextRatio <= 1)) return fail('thresholdInvalidRatio')
        if (nextHeadroom !== undefined && (!Number.isSafeInteger(nextHeadroom) || nextHeadroom < 0)) {
          return fail('thresholdInvalidHeadroom')
        }
        if (nextRetain !== undefined && !(nextRetain > 0 && nextRetain <= 1)) return fail('thresholdInvalidRetain')
        const effective = nextRatio ?? 0.8
        if (nextRetain !== undefined && nextRetain >= effective) return fail('thresholdInvalidPair')
        setError(false)
        setMessage('')
        const ok = await save({
          ...nextRatio === undefined ? {} : { thresholdRatio: nextRatio },
          ...nextHeadroom === undefined ? {} : { headroomTokens: nextHeadroom },
          ...nextRetain === undefined ? {} : { retainRatio: nextRetain },
        })
        setError(!ok)
        setMessage(ok ? 'thresholdSaved' : 'failed')
      }

      function fail(key) {
        setError(true)
        setMessage(key)
      }

      const row = (id, label, hint, text, setText) => h(
        'div',
        { className: 'dcmr-field' },
        h('label', { className: 'dcmr-field-label', htmlFor: 'dcmr-' + id }, label),
        h('input', {
          id: 'dcmr-' + id,
          className: 'dcmr-input',
          type: 'number',
          inputMode: 'decimal',
          value: text,
          placeholder: hint,
          'aria-describedby': 'dcmr-' + id + '-hint',
          disabled: busy || !writable,
          onChange: e => setText(e.target.value),
        }),
        h('p', { className: 'dcmr-field-hint', id: 'dcmr-' + id + '-hint' }, hint),
      )

      return h(
        'div',
        { className: 'dcmr-block' },
        h('h3', null, t('thresholdTitle')),
        h('p', { className: 'dcmr-activity' }, t('thresholdHint')),
        row('ratio', t('thresholdRatio'), t('thresholdRatioHint'), ratio, setRatio),
        row('headroom', t('headroom'), t('headroomHint'), headroom, setHeadroom),
        row('retain', t('retain'), t('retainHint'), retain, setRetain),
        h('div', { className: 'dcmr-actions' },
          h('button', {
            className: 'dcmr-icon', type: 'button',
            disabled: busy || !writable,
            onClick: () => void commit(),
          }, t('thresholdSave')),
          h('button', {
            className: 'dcmr-icon', type: 'button',
            disabled: busy || !writable,
            onClick: () => {
              setRatio(''); setHeadroom(''); setRetain('')
              void reset().then(ok => { setError(!ok); setMessage(ok ? 'thresholdSaved' : 'failed') })
            },
          }, t('thresholdReset')),
        ),
        message && h(
          'div',
          { role: error ? 'alert' : 'status', className: 'dcmr-status' + (error ? ' dcmr-error' : '') },
          t(message),
        ),
      )
    }

    function Page(props) {
      const { form, t, view } = props
      const snapshot = useSyncExternalStore(
        fn => form.subscribe(fn),
        () => form.getSnapshot(),
      )
      const value = snapshot.value
      // Normalise: an older single-route config (provider/model keys) is shown
      // as one row so upgrading never loses the user's choice.
      const routes = (() => {
        if (Array.isArray(value?.routes)) return value.routes
        if (value && (value.provider || value.model)) return [{ provider: value.provider || '', model: value.model || '' }]
        return []
      })()
      const modelQueue = Array.isArray(value?.modelQueue) ? value.modelQueue : []

      const [groups, setGroups] = useState([])
      const [loadState, setLoadState] = useState('idle')
      const [busy, setBusy] = useState(false)
      const [message, setMessage] = useState('')
      const [error, setError] = useState(false)
      const [openId, setOpenId] = useState(null)
      const generation = useRef(0)
      const saving = useRef(false)

      const writable = Boolean(snapshot.writable) && snapshot.status === 'ready'
      const unavailable = snapshot.status === 'unavailable'

      async function load() {
        const gen = ++generation.current
        setLoadState('loading')
        try {
          // DSH 0.3 moved the model catalog from the session Remote to the
          // settings controller's `models` Remote. The response shape is
          // unchanged: { ok, value: { groups, failures } }.
          const r = await props.ctx.remote.models.catalog()
          if (gen !== generation.current) return
          if (!r || !r.ok) { setLoadState('error'); return }
          const list = Array.isArray(r.value && r.value.groups) ? r.value.groups : []
          const rank = g => (g.id === 'deepseek-account' ? 0 : g.id === 'deepseek-official' ? 1 : 2)
          setGroups(list.slice().sort((a, b) => rank(a) - rank(b)))
          // The catalog isolates provider errors but still returns healthy
          // groups. Only fail when there is nothing usable to pick from; a
          // partial catalog should not disable the picker.
          setLoadState(list.length ? 'ready' : 'error')
        } catch {
          if (gen === generation.current) setLoadState('error')
        }
      }

      useEffect(() => {
        load()
        return () => { generation.current++ }
      }, [])

      /** Apply one atomic mutation and report its outcome. */
      async function mutate(ops, said) {
        if (saving.current || !writable) return false
        saving.current = true
        setBusy(true)
        setMessage('')
        setError(false)
        try {
          const ok = await form.mutate(ops)
          setError(!ok)
          setMessage(ok ? (said ?? 'saved') : 'failed')
          return ok
        } catch {
          setError(true)
          setMessage('failed')
          return false
        } finally {
          saving.current = false
          setBusy(false)
        }
      }

      /** Replace one whole ordered list; one atomic write per interaction. */
      const saveList = field => next => mutate([{ op: 'set', path: [field], value: next }])
      /** Drop every threshold override so DSH's own defaults apply again. */
      const resetThresholds = () => mutate([
        { op: 'unset', path: ['thresholdRatio'] },
        { op: 'unset', path: ['headroomTokens'] },
        { op: 'unset', path: ['retainRatio'] },
      ])
      /** Merge the threshold fields the user filled in. */
      const saveThresholds = next => mutate(
        Object.entries(next).map(([key, num]) => ({ op: 'set', path: [key], value: num })),
      )

      const statusLine = unavailable ? t('unavailable')
        : !snapshot.writable && snapshot.status === 'ready' ? t('readOnly') : ''

      const status = statusLine && h('div', { className: 'dcmr-status' }, statusLine)
      const notice = message && h(
        'div',
        { role: error ? 'alert' : 'status', className: 'dcmr-status' + (error ? ' dcmr-error' : '') },
        t(message),
      )
      const blocks = {
        summary: h('div', { className: 'dcmr-block' },
          h('h3', null, t('models')),
          h('p', { className: 'dcmr-help' }, t('modelsHint')),
          h(ModelList, {
            field: 'routes',
            routes,
            t, groups, loadState, busy, writable, openId, setOpenId,
            onOpen: load,
            save: saveList('routes'),
          }),
          !routes.some(r => r.provider && r.model) && h('div', { className: 'dcmr-status' }, t('autoHint')),
          h('p', { className: 'dcmr-note' }, t('note')),
        ),
        queue: h('div', { className: 'dcmr-block' },
          h('h3', null, t('queueTitle')),
          h('p', { className: 'dcmr-activity' }, t('queueHint')),
          h(ModelList, {
            field: 'modelQueue',
            routes: modelQueue,
            t, groups, loadState, busy, writable, openId, setOpenId,
            onOpen: load,
            save: saveList('modelQueue'),
          }),
          !modelQueue.some(r => r.provider && r.model) && h('div', { className: 'dcmr-status' }, t('queueEmpty')),
        ),
        limits: h(Thresholds, {
          value,
          t,
          writable,
          busy,
          save: saveThresholds,
          reset: resetThresholds,
        }),
        activity: h('div', { className: 'dcmr-block' },
          h(Activity, {
            ctx: props.ctx, remote: props.ctx?.remote, t, mountError: props.mountError,
            scope: 'conversation', heading: t('recentModels'), hint: t('recentModelsHint'), empty: t('noModelActivity'),
            loadingText: t('modelActivityLoading'), failedText: t('modelActivityFailed'),
          }),
          h(Activity, {
            ctx: props.ctx, remote: props.ctx?.remote, t, mountError: props.mountError,
            scope: 'compaction', heading: t('recent'), hint: t('recentHint'), empty: t('noActivity'),
            loadingText: t('activityLoading'), failedText: t('activityFailed'),
          }),
        ),
      }
      const views = ['summary', 'queue', 'limits', 'activity']
      const active = views.includes(view) ? view : views[0]
      return h(
        'section',
        { className: 'dcmr-page' },
        h('style', null, css),
        h('h2', null, t('title')),
        status,
        notice,
        blocks[active],
      )
    }

    /** Sidebar launcher with one entry per settings subpage. */
    function Launcher(props) {
      const wide = props.wide === true
      const entry = (id, label, sub) => h('button', {
        key: id,
        className: 'dcmr-launcher-row' + (sub ? ' dcmr-launcher-sub' : ''), type: 'button',
        'aria-label': label,
        title: label,
        onClick: () => props.openSettings(id),
      },
      sub ? null : h('span', { className: 'dcmr-launcher-icon', 'aria-hidden': 'true' }, '⚙'),
      wide ? h('span', null, label) : null,
      )
      if (!wide) {
        return h('button', {
          className: 'dcmr-launcher-row', type: 'button',
          'aria-label': props.t('title'),
          title: props.t('title'),
          onClick: () => props.openSettings('summary'),
        }, h('span', { className: 'dcmr-launcher-icon', 'aria-hidden': 'true' }, '⚙'))
      }
      return h(
        'div',
        { className: 'dcmr-launcher' },
        ...parts.map(([id, label]) => entry(id, props.t(label), id !== 'summary')),
      )
    }

    return {
      inject: ['slots', 'locale', 'configForms', 'remote', 'remote.models'],
      async apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }))
        const t = ctx.locale.bind(NS)
        const form = ctx.configForms.get(NAMESPACE)
        // Mount the Host status namespace so the page can read recent routing
        // decisions. Failure must not break the settings page.
        let disposeRemote = null
        let mountError = ''
        try {
          disposeRemote = await ctx.remote.$mount(statusRemote)
        } catch (error) {
          mountError = error instanceof Error ? error.message : String(error)
          disposeRemote = null
        }
        ctx.effect(() => () => disposeRemote?.())
        ctx.slots.inject('settings.launcher', () =>
          ctx.slots.register(
            { name: 'settings.launcher', locale: NS },
            props => h(Launcher, { ...props, t }),
          ),
        )
        for (const [id, label, order] of parts) {
          ctx.slots.inject('settings.section', () =>
            ctx.slots.register(
              {
                name: 'settings.section',
                id,
                order,
                label: () => t(labelKey(id)),
                locale: NS,
                inject: () => ({ ctx, form, t, view: id, mountError }),
              },
              Page,
            ),
          )
        }
      },
    }
  },
})
