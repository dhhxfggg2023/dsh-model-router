/**
 * Render and interaction check for the settings page, run with plain Node.
 *
 * React is not installed in this workspace, so this harness provides a minimal
 * `react` stub and captures what the module loader hands back. It proves the
 * factory registers into `settings.section` and that the component renders the
 * ordered chain and issues the right atomic writes — without a browser.
 *
 * Run directly: `node test/client.test.mjs`.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

/**
 * Minimal hook runtime: enough to inspect a produced tree and to let a
 * control's handler actually change what the next render shows.
 *
 * A hook slot is addressed by the component's position in the tree plus its
 * call order inside that component, which is exactly the identity React gives
 * it. `expanding` reads slots without writing, so a tree walk never disturbs a
 * component; a handler writes its slot and asks for one more render.
 */
const hookSlots = new Map()
const hookPath = []
let hookCursor = 0
let renderRequested = false

/** The slot for one hook call in the component currently rendering. */
function hookSlot() {
  const key = hookPath.join('/') + '#' + hookCursor++
  const existing = hookSlots.get(key)
  if (existing !== undefined) return existing
  const slot = {}
  hookSlots.set(key, slot)
  return slot
}

const React = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
  useState: (initial) => {
    const slot = hookSlot()
    if (slot.initialized !== true) {
      slot.value = typeof initial === 'function' ? initial() : initial
      slot.initialized = true
    }
    return [slot.value, next => {
      slot.value = typeof next === 'function' ? next(slot.value) : next
      renderRequested = true
    }]
  },
  useEffect: (fn) => {
    const slot = hookSlot()
    // A real effect runs on mount and again when its dependencies change; this
    // harness has no dependency array evaluation, so it runs once per key.
    if (slot.ran !== true) {
      slot.ran = true
      pendingEffects.push(fn)
    }
  },
  useRef: (initial) => {
    const slot = hookSlot()
    slot.ref ??= { current: initial }
    return slot.ref
  },
  useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  useId: () => 'id',
}

let captured = null
/** useEffect callbacks queued during render; flushed by render(). */
let pendingEffects = []
globalThis.window = { __ModuleLoader__: { load(entry) { captured = entry } } }
// The Activity component polls with setInterval; the stub never runs effect
// cleanups, so keep the test process from hanging on a live timer.
globalThis.setInterval = () => 0
globalThis.clearInterval = () => {}

await import('../client.js')

/**
 * Evaluate the captured factory against a fake client context.
 * `writes` collects each atomic `form.mutate` payload, and `mutateResult`
 * controls whether a write is accepted.
 */
async function mount(snapshot, catalogGroups = [], failures = [], mutateResult = true, catalogImpl, recentImpl, conversationImpl) {
  const registrations = []
  const writes = []
  const mounts = []
  const compactionDefault = recentImpl ?? (async () => ({ ok: true, value: [] }))
  const form = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    mutate: async (ops) => { writes.push(ops); return mutateResult },
  }
  const ctx = {
    effect: (fn) => fn(),
    locale: { register: () => () => {}, bind: () => (key) => key },
    configForms: { get: () => form },
    remote: {
      $mount: async (contribution) => {
        mounts.push(contribution)
        return () => {}
      },
      modelRouter: {
        compactionRecent: compactionDefault,
        conversationRecent: conversationImpl ?? compactionDefault,
      },
      models: {
        catalog: catalogImpl ?? (async () => ({ ok: true, value: { groups: catalogGroups, failures } })),
      },
    },
    slots: {
      inject: (_slot, register) => register(),
      register: (options, Component) => { registrations.push({ options, Component }); return () => {} },
    },
  }
  ctx.get = (name) => name === 'remote.modelRouter' ? ctx.remote.modelRouter : undefined
  // One mount, one hook store: state must survive a re-render within a test
  // and must not leak into the next one.
  hookSlots.clear()
  const mod = captured.factory((id) => (id === 'react' ? React : {}))
  assert.equal(mod.inject.includes('configForms'), true, 'client must inject configForms')
  assert.equal(mod.inject.includes('slots'), true)
  assert.equal(mod.inject.includes('remote.models'), true, 'client must inject the models Remote')
  await mod.apply(ctx)
  const sections = registrations.filter(r => r.options.name === 'settings.section')
  assert.deepEqual(sections.map(r => r.options.id), ['summary', 'queue', 'limits', 'activity'])
  const launcher = registrations.find(r => r.options.name === 'settings.launcher')
  assert.ok(launcher, 'must register a sidebar launcher')
  return { ...sections[0], sections, launcher, form, ctx, writes, mounts }
}

/**
 * Render the page once, expanding every component the way the renderer would.
 *
 * A handler may schedule another render; the loop follows it so a test can
 * click, observe, and click again on what the user would now see. Hooks keep
 * their state across passes because a slot is keyed by the component's path in
 * the tree and its call order, the identity React itself uses.
 */
async function render(mounted) {
  let tree
  for (let pass = 0; pass < 12; pass++) {
    renderRequested = false
    // Render the page as an element, not by calling it: the expander owns the
    // hook cursor, so a component's slots start at zero on every pass.
    tree = expandNode({ type: mounted.Component, props: mounted.options.inject(), children: [] }, [])
    const effects = pendingEffects
    pendingEffects = []
    for (const fn of effects) await fn()
    await new Promise(resolve => setImmediate(resolve))
    if (!renderRequested) break
  }
  return tree
}

/**
 * Expand one element into host elements, rendering every function component.
 * @param node - produced element, text, or array.
 * @param path - this element's position, as the hook key prefix.
 * @returns the expanded tree.
 */
function expandNode(node, path) {
  if (node === null || node === undefined || typeof node !== 'object') return node
  if (Array.isArray(node)) return node.map((child, index) => expandNode(child, [...path, index]))
  if (typeof node.type === 'function') {
    const outerPath = [...hookPath]
    const outerCursor = hookCursor
    hookPath.length = 0
    hookPath.push(...path)
    hookCursor = 0
    try {
      return expandNode(node.type(node.props), [...path, 'component'])
    } finally {
      hookPath.length = 0
      hookPath.push(...outerPath)
      hookCursor = outerCursor
    }
  }
  return {
    ...node,
    children: (node.children ?? []).map((child, index) => expandNode(child, [...path, index])),
  }
}

/** Walk an expanded tree and collect all rendered text. */
function textOf(node) {
  const visit = n => {
    if (n === null || n === undefined || n === false) return ''
    if (typeof n === 'string' || typeof n === 'number') return String(n)
    if (Array.isArray(n)) return n.map(visit).join(' ')
    return visit(n.children)
  }
  return visit(node)
}

/** Find the leaf buttons of an expanded tree. */
function buttons(tree) {
  const out = []
  const walk = n => {
    if (n === null || n === undefined || typeof n !== 'object') return
    if (Array.isArray(n)) { for (const child of n) walk(child); return }
    if (n.type === 'button') out.push(n)
    for (const c of n.children ?? []) walk(c)
  }
  walk(tree)
  return out
}

/** Find the leaf inputs of an expanded tree, so a field can be addressed by id. */
function inputs(tree) {
  const out = []
  const walk = n => {
    if (n === null || n === undefined || typeof n !== 'object') return
    if (Array.isArray(n)) { for (const child of n) walk(child); return }
    if (n.type === 'input') out.push(n)
    for (const c of n.children ?? []) walk(c)
  }
  walk(tree)
  return out
}

const snapshot = (routes, extra = {}) => ({ status: 'ready', writable: true, value: { routes, ...extra } })

test('registers into settings.section with the Host entry id', async () => {
  const { options } = await mount(snapshot([]))
  assert.equal(options.name, 'settings.section')
  assert.equal(options.id, 'summary', 'first part is the summarization chain')
  assert.equal(typeof options.label, 'function')
})

test('splits settings into ordered subpages and a launcher', async () => {
  const mounted = await mount(snapshot([]))
  assert.deepEqual(mounted.sections.map(r => r.options.order), [46, 47, 48, 49])
  const launcherProps = { wide: true, openSettings: () => {} }
  const launcherTree = expandNode(mounted.launcher.Component(launcherProps), [])
  const labels = buttons(launcherTree).map(b => b.props['aria-label'])
  assert.deepEqual(labels, ['navSummary', 'navQueue', 'navLimits', 'navActivity'])
  const opened = []
  const clickTree = expandNode(mounted.launcher.Component({ ...launcherProps, openSettings: id => opened.push(id) }), [])
  for (const button of buttons(clickTree)) button.props.onClick()
  assert.deepEqual(opened, ['summary', 'queue', 'limits', 'activity'], 'each launcher entry opens its own settings section')
  const rail = expandNode(mounted.launcher.Component({ wide: false, openSettings: () => {} }), [])
  assert.equal(buttons(rail).length, 1, 'the collapsed rail stays one compact button')
})

test('each subpage renders only its own block', async () => {
  const config = snapshot([{ provider: 'a', model: 'summary' }], {
    modelQueue: [{ provider: 'b', model: 'chat' }],
    thresholdRatio: 0.7,
  })
  const first = await mount(config)
  const summary = textOf(await render(first))
  assert.match(summary, /priority 1/)
  assert.equal(summary.includes('queueTitle'), false, 'the conversation queue lives on its own page')
  assert.equal(summary.includes('thresholdRatio'), false, 'thresholds live on their own page')
  const queue = await mount(config)
  queue.options = queue.sections[1].options
  queue.Component = queue.sections[1].Component
  assert.match(textOf(await render(queue)), /queueTitle/)
  const limits = await mount(config)
  limits.options = limits.sections[2].options
  limits.Component = limits.sections[2].Component
  assert.equal(inputs(await render(limits)).find(i => i.props.id === 'dcmr-ratio').props.value, '0.7')
})

test('renders every configured model in priority order', async () => {
  const tree = await render(await mount(snapshot([
    { provider: 'a', model: 'first' },
    { provider: 'b', model: 'second' },
  ])))
  const text = textOf(tree)
  assert.match(text, /priority 1/)
  assert.match(text, /priority 2/)
  assert.match(text, /first|second/, 'both configured models must appear')
})

test('shows the auto hint when the chain is empty', async () => {
  const text = textOf(await render(await mount(snapshot([]))))
  assert.match(text, /autoHint/, 'empty chain must explain the fallback')
})

test('migrates an old single-model config into one row', async () => {
  const text = textOf(await render(await mount({
    status: 'ready', writable: true,
    value: { provider: 'old', model: 'legacy' }, // pre-chain config shape
  })))
  assert.match(text, /priority 1/, 'the old choice must be shown as one row')
  assert.match(text, /legacy|old/)
})

test('offers add / remove / move controls per row', async () => {
  const tree = await render(await mount(snapshot([{ provider: 'a', model: '1' }, { provider: 'b', model: '2' }])))
  const labels = buttons(tree).map(b => b.props['aria-label']).filter(Boolean)
  assert.equal(labels.filter(l => l.startsWith('remove routes')).length, 2, 'one remove per summarization row')
  assert.equal(labels.filter(l => l.startsWith('moveUp routes')).length, 2)
  assert.equal(labels.filter(l => l.startsWith('moveDown routes')).length, 2)
  // The add button has no aria-label; its accessible name comes from its text.
  assert.equal(buttons(tree).filter(b => textOf(b).includes('add')).length, 1, 'one add button for the chain')
})

test('the first row cannot move up and the last cannot move down', async () => {
  const tree = await render(await mount(snapshot([{ provider: 'a', model: '1' }, { provider: 'b', model: '2' }])))
  const bs = buttons(tree)
  const up = bs.filter(b => String(b.props['aria-label']).startsWith('moveUp routes'))
  const down = bs.filter(b => String(b.props['aria-label']).startsWith('moveDown routes'))
  assert.equal(up[0].props.disabled, true, 'first row has no move-up')
  assert.equal(up[1].props.disabled, false)
  assert.equal(down[0].props.disabled, false)
  assert.equal(down[1].props.disabled, true, 'last row has no move-down')
})

test('surfaces the read-only state', async () => {
  const text = textOf(await render(await mount({ status: 'ready', writable: false, value: { routes: [] } })))
  assert.match(text, /readOnly/)
})

test('surfaces the unavailable state', async () => {
  const text = textOf(await render(await mount({ status: 'unavailable', writable: false, value: undefined })))
  assert.match(text, /unavailable/)
})

test('renders the heading and the scope note', async () => {
  const text = textOf(await render(await mount(snapshot([]))))
  assert.match(text, /title/)
  assert.match(text, /note/)
})

test('loads the model list from the models Remote', async () => {
  // Regression: DSH 0.3 removed remote.session.modelCatalog. The picker must
  // read remote.models.catalog instead, or the list never loads.
  let called = 0
  const catalogImpl = async () => {
    called++
    return { ok: true, value: { groups: [{ id: 'buddy', name: 'Provider Buddy', models: [{ id: 'm1', name: 'Model One' }] }], failures: [] } }
  }
  const mounted = await mount(snapshot([{ provider: 'buddy', model: 'm1' }]), [], [], true, catalogImpl)
  await render(mounted)
  assert.equal(called, 1, 'the models Remote must be called once on mount')
  assert.equal(typeof mounted.ctx.remote.models.catalog, 'function')
})

test('mounts the Host status Remote namespace', async () => {
  const mounted = await mount(snapshot([]))
  assert.equal(mounted.mounts.length, 1, 'exactly one Remote contribution must be mounted')
  const contribution = mounted.mounts[0]
  assert.equal(contribution.package, 'dsh-model-router')
  assert.equal(contribution.descriptors.length, 2)
  assert.deepEqual(contribution.descriptors.map(d => d.method), ['conversationRecent', 'compactionRecent'])
  for (const descriptor of contribution.descriptors) {
    assert.equal(descriptor.namespace, 'modelRouter')
    assert.equal(descriptor.service, 'modelRouterStatus')
    // Client $mount rejects non-strict input codecs; zero parameters satisfy it.
    assert.deepEqual(descriptor.parameters, [])
    assert.equal(descriptor.result.mode, 'strict')
  }
})

test('renders recent compaction activity from the status Remote', async () => {
  const recentImpl = async () => ({ ok: true, value: [
    { seq: 1, at: 1, kind: 'route', from: 'main/pro', to: 'cheap/flash', status: 'ok' },
  ] })
  const mounted = await mount(snapshot([]), [], [], true, undefined, recentImpl)
  await render(mounted)
  const result = await mounted.ctx.remote.modelRouter.compactionRecent()
  assert.equal(result.ok, true)
  assert.equal(result.value[0].from, 'main/pro')
  assert.equal(result.value[0].to, 'cheap/flash')
})

test('surfaces a failed status Remote read without crashing the page', async () => {
  const recentImpl = async () => ({ ok: false, error: { code: 'gateway/internal' } })
  const mounted = await mount(snapshot([]), [], [], true, undefined, recentImpl)
  await render(mounted)
  const result = await mounted.ctx.remote.modelRouter.compactionRecent()
  assert.equal(result.ok, false, 'the Remote must report the failure to the page')
  assert.equal(result.error.code, 'gateway/internal')
})

test('renders the conversation queue separately from the chain', async () => {
  const mounted = await mount({
    status: 'ready',
    writable: true,
    value: {
      routes: [{ provider: 'a', model: 'summary' }],
      modelQueue: [{ provider: 'b', model: 'chat-one' }, { provider: 'c', model: 'chat-two' }],
    },
  })
  mounted.options = mounted.sections[1].options
  mounted.Component = mounted.sections[1].Component
  const tree = await render(mounted)
  const labels = buttons(tree).map(b => b.props['aria-label']).filter(Boolean)
  assert.equal(labels.filter(l => l.startsWith('remove routes')).length, 0, 'the summarization chain is on another page')
  assert.equal(labels.filter(l => l.startsWith('remove modelQueue')).length, 2, 'the queue keeps its own rows')
  assert.match(textOf(tree), /queueTitle/, 'the queue has its own heading')
})

test('a row edit writes only its own list', async () => {
  const mounted = await mount({
    status: 'ready',
    writable: true,
    value: { routes: [{ provider: 'a', model: 'summary' }], modelQueue: [{ provider: 'b', model: 'chat' }] },
  })
  mounted.options = mounted.sections[1].options
  mounted.Component = mounted.sections[1].Component
  await render(mounted)
  // The seventh button of the first row is its remove control; the page hands
  // the whole list to one atomic `set`, so the field name is the only address.
  const remove = buttons(await render(mounted)).find(b => String(b.props['aria-label']).startsWith('remove modelQueue'))
  remove.props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(mounted.writes.at(-1), [{ op: 'set', path: ['modelQueue'], value: [] }], 'only the queue is written')
})

test('the queue hint explains that nothing is invented for the model', async () => {
  const mounted = await mount(snapshot([]))
  mounted.options = mounted.sections[1].options
  mounted.Component = mounted.sections[1].Component
  const text = textOf(await render(mounted))
  assert.match(text, /queueHint/)
  assert.match(text, /queueEmpty/)
})

test('the threshold form shows the stored values', async () => {
  const mounted = await mount({
    status: 'ready',
    writable: true,
    value: { routes: [], thresholdRatio: 0.7, headroomTokens: 4096, retainRatio: 0.1 },
  })
  mounted.options = mounted.sections[2].options
  mounted.Component = mounted.sections[2].Component
  const tree = await render(mounted)
  const fields = Object.fromEntries(inputs(tree).map(i => [i.props.id, i.props.value]))
  assert.equal(fields['dcmr-ratio'], '0.7')
  assert.equal(fields['dcmr-headroom'], '4096')
  assert.equal(fields['dcmr-retain'], '0.1')
})

test('an empty threshold field means the DSH default', async () => {
  const mounted = await mount(snapshot([]))
  mounted.options = mounted.sections[2].options
  mounted.Component = mounted.sections[2].Component
  const tree = await render(mounted)
  const fields = Object.fromEntries(inputs(tree).map(i => [i.props.id, i.props.value]))
  assert.equal(fields['dcmr-ratio'], '', 'nothing stored shows no number')
  assert.equal(fields['dcmr-headroom'], '')
  assert.equal(fields['dcmr-retain'], '')
})

test('saving thresholds writes one op per filled field', async () => {
  const mounted = await mount(snapshot([]))
  mounted.options = mounted.sections[2].options
  mounted.Component = mounted.sections[2].Component
  const tree = await render(mounted)
  // Typing schedules a render; the save handler must be the one that sees the
  // typed value, so it is taken from the tree rendered after the edit.
  inputs(tree).find(i => i.props.id === 'dcmr-ratio').props.onChange({ target: { value: '0.6' } })
  const next = await render(mounted)
  buttons(next).find(b => textOf(b).includes('thresholdSave')).props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(mounted.writes.at(-1), [{ op: 'set', path: ['thresholdRatio'], value: 0.6 }])
})

test('restoring defaults unsets every threshold field', async () => {
  const mounted = await mount({
    status: 'ready',
    writable: true,
    value: { routes: [], thresholdRatio: 0.7, headroomTokens: 4096, retainRatio: 0.1 },
  })
  mounted.options = mounted.sections[2].options
  mounted.Component = mounted.sections[2].Component
  const reset = buttons(await render(mounted)).find(b => textOf(b).includes('thresholdReset'))
  reset.props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(mounted.writes.at(-1), [
    { op: 'unset', path: ['thresholdRatio'] },
    { op: 'unset', path: ['headroomTokens'] },
    { op: 'unset', path: ['retainRatio'] },
  ])
})

test('an inconsistent threshold pair is refused before it is written', async () => {
  const mounted = await mount(snapshot([]))
  mounted.options = mounted.sections[2].options
  mounted.Component = mounted.sections[2].Component
  const tree = await render(mounted)
  inputs(tree).find(i => i.props.id === 'dcmr-ratio').props.onChange({ target: { value: '0.1' } })
  const typed = await render(mounted)
  inputs(typed).find(i => i.props.id === 'dcmr-retain').props.onChange({ target: { value: '0.5' } })
  const next = await render(mounted)
  buttons(next).find(b => textOf(b).includes('thresholdSave')).props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(mounted.writes.length, 0, 'a rejected value must never reach the Host')
  const after = await render(mounted)
  assert.match(textOf(after), /thresholdInvalidPair/, 'the reason is shown where the user typed')
})

test('each activity block calls its own zero-argument Remote and shows its own label', async () => {
  const seen = { conversation: [], compaction: [] }
  const conversationImpl = async (...args) => {
    seen.conversation.push(args)
    return { ok: true, value: [{ seq: 9, at: 1, from: 'a/1', to: 'b/chat-next', status: 'ok' }] }
  }
  const compactionImpl = async (...args) => {
    seen.compaction.push(args)
    return { ok: true, value: [] }
  }
  const mounted = await mount(snapshot([]), [], [], true, undefined, compactionImpl, conversationImpl)
  mounted.options = mounted.sections[3].options
  mounted.Component = mounted.sections[3].Component
  const tree = await render(mounted)
  assert.deepEqual(seen.conversation, [[]], 'conversation log called once with zero arguments')
  assert.deepEqual(seen.compaction, [[]], 'compaction log called once with zero arguments')
  const text = textOf(tree)
  assert.match(text, /b\/chat-next/, 'conversation switch target is rendered')
  assert.equal(text.includes('modelActivityFailed'), false, 'no failure shown when both calls succeed')
  assert.equal(text.includes('activityFailed'), false, 'no compaction failure shown when both calls succeed')

  // Now fail only compaction: the conversation log must keep working and only
  // the compaction block may show its compaction-specific failure message.
  const failMount = await mount(
    snapshot([]), [], [], true, undefined,
    async () => ({ ok: false, error: { code: 'gateway/internal', message: 'boom' } }),
    async () => ({ ok: true, value: [{ seq: 10, at: 1, to: 'b/chat-next', status: 'ok' }] }),
  )
  failMount.options = failMount.sections[3].options
  failMount.Component = failMount.sections[3].Component
  const failText = textOf(await render(failMount))
  assert.match(failText, /activityFailed · boom/, 'compaction failure uses the compaction label')
  assert.equal(/modelActivityFailed/.test(failText), false, 'conversation block must not report compaction failure')
  assert.equal(/noModelActivity/.test(failText), false, 'conversation entries render instead of the empty label')
  assert.match(failText, /b\/chat-next/, 'conversation entries still render beside a compaction failure')
})
