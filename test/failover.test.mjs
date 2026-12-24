/**
 * Conversation failover: the seam, the eligibility rules, and the walk.
 *
 * The Host half imports `@deepseek-ai/schemastery`, so this file stubs it the
 * same way `router.test.mjs` does and drives `apply()` against a fake context.
 *
 * The behaviour under test is the user-visible promise: when the model they
 * are talking to dies, the conversation continues on the next model in their
 * queue, without a plugin-written prompt.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'
import { pathToFileURL } from 'node:url'

const stub = `
export default {
  object(shape) { const s = { shape, default() { return s }, volatile() { s.v = true; return s } }; return s },
  array(inner) { const s = { inner, default() { return s }, volatile() { s.v = true; return s } }; return s },
  string() { const s = { _d: '', default(v) { s._d = v; return s }, volatile() { s.v = true; return s } }; return s },
  number() { const s = { _d: undefined, default(v) { s._d = v; return s }, step() { return s }, min() { return s }, volatile() { s.v = true; return s } }; return s },
}
`
register(
  'data:text/javascript,' + encodeURIComponent(
    `export function resolve(spec, ctx, next) {
       if (spec === '@deepseek-ai/schemastery') return { url: 'data:text/javascript,' + encodeURIComponent(${JSON.stringify(stub)}), shortCircuit: true }
       return next(spec, ctx)
     }`,
  ),
  pathToFileURL('./'),
)

const { apply } = await import('../index.js')
const queue = await import('../queue.js')

/**
 * Fake host context with one live agent.
 * @param overrides - agent fields to replace before mounting.
 */
function harness(overrides = {}) {
  const state = { events: {}, logger: [], selected: [], followed: [], services: {} }
  const agent = {
    status: 'idle',
    session: { id: 'session-1', header: {} },
    model: {
      current: () => ({ provider: 'mine', model: 'only' }),
      select: selection => { state.selected.push(selection); agent.model.current = () => selection },
    },
    followup: message => { state.followed.push(message) },
    // The listener waits for the driver that closed the failed turn.
    whenIdle: () => Promise.resolve(),
    ...overrides,
  }
  state.services.agents = { get: id => (id === agent.session.id ? agent : undefined) }
  const ctx = {
    // The status service is covered by status.test.mjs; here the stores behind
    // it are what matter, so the fake keeps exactly those.
    plugin(_service, options) { state.activity = options },
    logger: {
      info: m => state.logger.push(['info', m]),
      warn: m => state.logger.push(['warn', m]),
    },
    effect(fn) { return fn() },
    get: name => state.services[name],
    inject(names, callback) { callback(Object.fromEntries(names.map(n => [n, state.services[n]]))) },
    on(event, handler) { state.events[event] = handler; return () => { delete state.events[event] } },
    llm: { stream() { return (async function* () {})() } },
  }
  return { ctx, state, agent }
}

const config = fields => Object.fromEntries(Object.entries(fields).map(([key, value]) => [
  key, Array.isArray(value) ? { get: () => value } : { get: () => value },
]))

/** Deliver one `turn/end` and let the deferred failover task run. */
async function settle(state, reason) {
  state.events['session/event']({ id: 'session-1' }, { type: 'turn/end', data: { turn: 1, reason } })
  // The failover task is deferred out of the append and then awaits `whenIdle`.
  for (let tick = 0; tick < 4; tick++) await new Promise(resolve => setTimeout(resolve, 0))
}

const failureOf = (code, message = 'provider said no') => ({ kind: 'error', error: { code, message } })

// ---- eligibility ---------------------------------------------------------

test('a quota failure is eligible and a user cancellation is not', () => {
  assert.equal(queue.classifyFailure({ code: 'QUOTA', message: 'no balance' }).eligible, true)
  assert.equal(queue.classifyFailure({ code: 'ABORTED', message: 'stopped' }).eligible, false)
})

test('a failure owned by another subsystem never advances the queue', () => {
  for (const code of ['CONTEXT_WINDOW_EXCEEDED', 'IMAGE_OFFLOAD_REQUIRED', 'MODEL_SWITCH_COMPACTION_FAILED']) {
    assert.equal(queue.classifyFailure({ code, message: 'x' }).eligible, false, code + ' must stay with its owner')
  }
})

test('a provider code of its own is judged by its wording', () => {
  assert.equal(queue.classifyFailure({ code: 'QUOTA_EXCEEDED', message: '账号额度不足' }).eligible, true)
  assert.equal(queue.classifyFailure({ code: 'CUSTOM', message: 'insufficient balance' }).eligible, true)
  assert.equal(queue.classifyFailure({ code: 'CUSTOM', message: 'rate limit reached' }).eligible, true)
})

test('an unrecognised failure is still eligible, so a dead model never ends the task', () => {
  assert.equal(queue.classifyFailure({ code: 'UNKNOWN', message: 'weird' }).eligible, true)
  assert.equal(queue.classifyFailure(undefined).eligible, false, 'no failure at all is not a failure')
})

test('the recorded reason stays bounded', () => {
  const long = 'x'.repeat(5000)
  assert.equal(queue.classifyFailure({ code: 'QUOTA', message: long }).reason.length, 200)
})

// ---- the walk ------------------------------------------------------------

test('the walk starts after the failed route and wraps', () => {
  const chain = [{ provider: 'a', model: '1' }, { provider: 'b', model: '2' }, { provider: 'c', model: '3' }]
  assert.deepEqual(queue.nextRoute(chain, { provider: 'a', model: '1' }, new Set()), { provider: 'b', model: '2' })
  assert.deepEqual(queue.nextRoute(chain, { provider: 'c', model: '3' }, new Set()), { provider: 'a', model: '1' })
})

test('the walk skips routes that already failed in this streak', () => {
  const chain = [{ provider: 'a', model: '1' }, { provider: 'b', model: '2' }, { provider: 'c', model: '3' }]
  const tried = new Set([queue.routeKey({ provider: 'b', model: '2' })])
  assert.deepEqual(queue.nextRoute(chain, { provider: 'a', model: '1' }, tried), { provider: 'c', model: '3' })
})

test('a hand-picked model outside the queue still has a first fallback', () => {
  const chain = [{ provider: 'a', model: '1' }]
  assert.deepEqual(queue.nextRoute(chain, { provider: 'other', model: 'x' }, new Set()), { provider: 'a', model: '1' })
})

test('an exhausted queue returns nothing', () => {
  const chain = [{ provider: 'a', model: '1' }]
  const tried = new Set([queue.routeKey(chain[0])])
  assert.equal(queue.nextRoute(chain, chain[0], tried), null)
  assert.equal(queue.nextRoute([], { provider: 'a', model: '1' }, new Set()), null)
})

// ---- the continuation message -------------------------------------------

test('the continuation carries no plugin-written instruction', () => {
  const message = queue.continuationMessage()
  assert.deepEqual(message.content, [], 'an empty continuation is the harness continuation, not a prompt')
  assert.equal(message.source.kind, 'retry', 'the harness source kind, so DSH accepts and renders it')
  assert.equal(message.role, 'user')
  assert.equal(typeof message.id, 'string')
})

// ---- the mounted plugin --------------------------------------------------

test('a failed turn switches the model and continues once', async () => {
  const { ctx, state, agent } = harness()
  apply(ctx, config({ modelQueue: [{ provider: 'backup', model: 'two' }] }))
  await settle(state, failureOf('QUOTA'))
  assert.deepEqual(state.selected, [{ provider: 'backup', model: 'two' }], 'the selection is recorded, not patched into a request')
  assert.equal(state.followed.length, 1, 'exactly one continuation turn')
  assert.deepEqual(state.followed[0].content, [], 'no prompt text is invented')
  assert.equal(agent.model.current().provider, 'backup')
})

test('a cancellation leaves the model and the queue alone', async () => {
  const { ctx, state } = harness()
  apply(ctx, config({ modelQueue: [{ provider: 'backup', model: 'two' }] }))
  await settle(state, { kind: 'aborted', reason: { kind: 'user' } })
  assert.deepEqual(state.selected, [])
  assert.equal(state.followed.length, 0)
})

test('an empty queue keeps stock behaviour', async () => {
  const { ctx, state } = harness()
  apply(ctx, config({ modelQueue: [] }))
  await settle(state, failureOf('QUOTA'))
  assert.deepEqual(state.selected, [])
  assert.equal(state.followed.length, 0)
})

test('a running agent is left to its own turn', async () => {
  const { ctx, state, agent } = harness()
  apply(ctx, config({ modelQueue: [{ provider: 'backup', model: 'two' }] }))
  agent.status = 'running'
  await settle(state, failureOf('QUOTA'))
  assert.deepEqual(state.selected, [], 'a live turn owns its model')
})

test('a subagent session is never rerouted', async () => {
  const { ctx, state, agent } = harness()
  agent.session.header = { origin: 'subagent' }
  apply(ctx, config({ modelQueue: [{ provider: 'backup', model: 'two' }] }))
  await settle(state, failureOf('QUOTA'))
  assert.deepEqual(state.selected, [], 'a delegated child follows its parent composition')
})

test('an exhausted queue stops instead of looping', async () => {
  const { ctx, state } = harness()
  apply(ctx, config({ modelQueue: [{ provider: 'mine', model: 'only' }] }))
  await settle(state, failureOf('QUOTA'))
  assert.deepEqual(state.selected, [], 'the only configured model is the one that just failed')
  assert.equal(state.followed.length, 0)
  assert.match(state.logger.filter(([level]) => level === 'warn').map(([, m]) => m).join(' '), /every configured model failed/)
})

test('each failure walks on and a clean turn ends the streak', async () => {
  const { ctx, state, agent } = harness()
  apply(ctx, config({ modelQueue: [{ provider: 'a', model: '1' }, { provider: 'b', model: '2' }] }))
  await settle(state, failureOf('QUOTA'))
  assert.equal(agent.model.current().provider, 'a', 'first fallback is the first configured model')
  await settle(state, failureOf('QUOTA'))
  assert.equal(agent.model.current().provider, 'b', 'the next failure walks on instead of retrying a')
  await settle(state, { kind: 'completed' })
  await settle(state, failureOf('QUOTA'))
  assert.equal(state.selected.at(-1).provider, 'a', 'a clean turn makes every route eligible again')
})

test('human input ends the streak so the user keeps their model', async () => {
  const { ctx, state, agent } = harness()
  apply(ctx, config({ modelQueue: [{ provider: 'a', model: '1' }] }))
  await settle(state, failureOf('QUOTA'))
  state.events['session/event']({ id: 'session-1' }, { type: 'user/message', data: { source: { kind: 'user' } } })
  await settle(state, failureOf('QUOTA'))
  assert.equal(state.selected.at(-1).provider, 'a', 'the streak restarted, so the queue walks from its head again')
  assert.equal(agent.model.current().provider, 'a')
})

test('a non-human user message does not reset the streak', async () => {
  const { ctx, state, agent } = harness()
  apply(ctx, config({ modelQueue: [{ provider: 'a', model: '1' }, { provider: 'b', model: '2' }] }))
  await settle(state, failureOf('QUOTA'))
  for (const kind of ['runtime-context', 'retry', 'model-selection']) {
    state.events['session/event']({ id: 'session-1' }, { type: 'user/message', data: { source: { kind } } })
  }
  await settle(state, failureOf('QUOTA'))
  assert.equal(agent.model.current().provider, 'b', 'only direct human input counts as taking over')
})

test('editing the queue restarts every streak', async () => {
  const { ctx, state, agent } = harness()
  const routes = [{ provider: 'a', model: '1' }, { provider: 'b', model: '2' }]
  apply(ctx, { modelQueue: { get: () => routes } })
  await settle(state, failureOf('QUOTA'))
  await settle(state, failureOf('QUOTA'))
  assert.equal(agent.model.current().provider, 'b')
  routes.push({ provider: 'c', model: '3' })
  await settle(state, failureOf('QUOTA'))
  assert.equal(agent.model.current().provider, 'a', 'the new queue starts from its first model')
})

test('the settings page sees every decision', async () => {
  const { ctx, state } = harness()
  apply(ctx, config({ modelQueue: [{ provider: 'backup', model: 'two' }] }))
  await settle(state, failureOf('QUOTA', 'no balance'))
  const entries = state.activity.conversation.list()
  assert.equal(entries.length, 1)
  assert.equal(entries[0].from, 'mine/only')
  assert.equal(entries[0].to, 'backup/two')
  assert.equal(entries[0].status, 'ok')
  assert.equal(entries[0].detail, 'no balance')
  assert.deepEqual(state.activity.compaction.list(), [], 'the compaction log is a separate store')
})
