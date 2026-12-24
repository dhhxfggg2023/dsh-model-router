/**
 * Behavioural checks for the compaction model chain, run with plain Node.
 *
 * The Host half imports `@deepseek-ai/schemastery`, which is not resolvable
 * from the harness's normal import path, so this file stubs that module and
 * exercises `apply()` against a fake cordis context.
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

/** Fake host context. `queue` holds one scripted outcome per routed attempt. */
function fakeCtx() {
  const state = { listener: null, logger: [], dispatched: [], queue: [], nextCalls: 0, events: {}, services: {} }
  const ctx = {
    plugin() {},
    logger: {
      info: m => state.logger.push(['info', m]),
      warn: m => state.logger.push(['warn', m]),
    },
    effect(fn) { return fn() },
    get(name) { return state.services[name] },
    inject(names, callback) { callback(Object.fromEntries(names.map(n => [n, state.services[n]]))) },
    on(event, handler) {
      state.events[event] = handler
      if (event === 'llm/stream') state.listener = handler
      return () => { state.listener = null; delete state.events[event] }
    },
    llm: {
      stream(options) {
        state.dispatched.push(options)
        const step = state.queue.shift() ?? { text: 'summary', kind: 'stop' }
        return (async function* () {
          if (step.throwError) throw step.throwError
          if (step.text !== null) yield { type: 'text-delta', index: 0, text: step.text ?? 'summary' }
          if (step.noFinish) return
          yield { type: 'finish', reason: step.reason ?? { kind: step.kind ?? 'stop' } }
        })()
      },
    },
  }
  return { ctx, state }
}

const compaction = () => Object.freeze({ provider: 'main', model: 'pro', purpose: 'compaction', messages: [] })
const err = msg => ({ type: 'finish', reason: { kind: 'error', failure: { message: msg, code: 'RATE_LIMIT' } } })
const makeConfig = routes => ({ routes: { get: () => routes } })

/** Run one compaction through the listener and drain its stream. */
async function compact(state, options = compaction(), conversation) {
  const fallback = conversation ?? (async function* () { yield { type: 'text-delta', index: 0, text: 'conversation summary' }; yield { type: 'finish', reason: { kind: 'stop' } } })
  const stream = state.listener(options, () => { state.nextCalls += 1; return fallback() })
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

const warns = state => state.logger.filter(([lvl]) => lvl === 'warn').map(([, m]) => m)
const infos = state => state.logger.filter(([lvl]) => lvl === 'info').map(([, m]) => m)

// ---- routing basics -------------------------------------------------------

test('passes a non-compaction call straight through', async () => {
  const { apply } = await import('../index.js')
  const { ctx, state } = fakeCtx()
  apply(ctx, makeConfig([{ provider: 'p', model: 'm' }]))
  let calledNext = false
  state.listener(Object.freeze({ provider: 'a', model: 'b', messages: [] }), () => {
    calledNext = true
    return (async function* () {})()
  })
  assert.equal(calledNext, true)
  assert.equal(state.dispatched.length, 0)
})

test('reroutes a compaction call to the first configured model', async () => {
  const { apply } = await import('../index.js')
  const { ctx, state } = fakeCtx()
  apply(ctx, makeConfig([{ provider: 'cheap', model: 'flash' }]))
  const chunks = await compact(state)
  assert.equal(state.dispatched.length, 1)
  assert.equal(state.dispatched[0].provider, 'cheap')
  assert.equal(state.dispatched[0].model, 'flash')
  assert.equal(state.dispatched[0].purpose, 'compaction')
  assert.deepEqual(chunks.map(c => c.type), ['text-delta', 'finish'])
})

test('leaves a call alone when no models are configured', async () => {
  const { apply } = await import('../index.js')
  const { ctx, state } = fakeCtx()
  apply(ctx, makeConfig([]))
  await compact(state)
  assert.equal(state.dispatched.length, 0, 'no reroute')
  assert.equal(state.nextCalls, 1)
})

test('skips malformed entries in the chain', async () => {
  const { apply } = await import('../index.js')
  const { ctx, state } = fakeCtx()
  apply(ctx, makeConfig([{ provider: '', model: 'no-provider' }, { provider: 'good', model: 'route' }]))
  await compact(state)
  assert.equal(state.dispatched[0].provider, 'good')
})

test('does not re-dispatch when already on the preferred route', async () => {
  const { apply } = await import('../index.js')
  const { ctx, state } = fakeCtx()
  apply(ctx, makeConfig([{ provider: 'cheap', model: 'flash' }]))
  await compact(state, Object.freeze({ provider: 'cheap', model: 'flash', purpose: 'compaction', messages: [] }))
  assert.equal(state.dispatched.length, 0)
  assert.equal(state.nextCalls, 1)
})

test('the original frozen request is never mutated', async () => {
  const { apply } = await import('../index.js')
  const { ctx, state } = fakeCtx()
  apply(ctx, makeConfig([{ provider: 'cheap', model: 'flash' }]))
  const options = compaction()
  await compact(state, options)
  assert.equal(options.provider, 'main')
  assert.equal(options.model, 'pro')
})

// ---- in-call fallback -----------------------------------------------------

test('a provider error falls back to the next model in the same compaction', async () => {
  const { apply } = await import('../index.js')
  const { ctx, state } = fakeCtx()
  apply(ctx, makeConfig([{ provider: 'a', model: '1' }, { provider: 'b', model: '2' }]))
  state.queue.push({ reason: { kind: 'error', failure: { message: 'rate limited' } } })
  const chunks = await compact(state)
  assert.equal(state.dispatched.length, 2, 'both models must be attempted')
  assert.equal(state.dispatched[1].provider, 'b')
  assert.equal(state.nextCalls, 0, 'must not need the conversation model')
  assert.equal(chunks.at(-1).reason.kind, 'stop')
})

test('an empty summary falls back to the next model in the same compaction', async () => {
  const { apply } = await import('../index.js')
  const { ctx, state } = fakeCtx()
  apply(ctx, makeConfig([{ provider: 'a', model: '1' }, { provider: 'b', model: '2' }]))
  state.queue.push({ text: '   ' })
  await compact(state)
  assert.equal(state.dispatched.length, 2)
  assert.equal(state.dispatched[1].provider, 'b')
  assert.match(warns(state).join(' '), /empty summary/)
})

test('a truncated summary falls back to the next model', async () => {
  const { apply } = await import('../index.js')
  const { ctx, state } = fakeCtx()
  apply(ctx, makeConfig([{ provider: 'a', model: '1' }, { provider: 'b', model: '2' }]))
  state.queue.push({ kind: 'max-tokens' })
  await compact(state)
  assert.equal(state.dispatched.length, 2)
  assert.match(warns(state).join(' '), /token cap/)
})

test('a thrown downstream error falls back to the next model', async () => {
  const { apply } = await import('../index.js')
  const { ctx, state } = fakeCtx()
  apply(ctx, makeConfig([{ provider: 'a', model: '1' }, { provider: 'b', model: '2' }]))
  state.queue.push({ throwError: new Error('transport exploded') })
  await compact(state)
  assert.equal(state.dispatched.length, 2)
  assert.match(warns(state).join(' '), /transport exploded/)
})

test('an exhausted chain follows the conversation model', async () => {
  const { apply } = await import('../index.js')
  const { ctx, state } = fakeCtx()
  apply(ctx, makeConfig([{ provider: 'a', model: '1' }, { provider: 'b', model: '2' }]))
  state.queue.push({ reason: { kind: 'error', failure: { message: 'a down' } } })
  state.queue.push({ reason: { kind: 'error', failure: { message: 'b down' } } })
  await compact(state)
  assert.equal(state.dispatched.length, 2)
  assert.equal(state.nextCalls, 1, 'must fall back to the conversation route')
  assert.match(warns(state).join(' '), /all 2 compaction model\(s\) failed/)
})

test('an exhausted chain retries from its first model next time', async () => {
  const { apply } = await import('../index.js')
  const { ctx, state } = fakeCtx()
  apply(ctx, makeConfig([{ provider: 'a', model: '1' }, { provider: 'b', model: '2' }]))
  state.queue.push({ reason: { kind: 'error', failure: { message: 'a down' } } })
  state.queue.push({ reason: { kind: 'error', failure: { message: 'b down' } } })
  await compact(state)
  assert.equal(state.nextCalls, 1)
  await compact(state)
  assert.equal(state.dispatched[2].provider, 'a', 'a recovered model must be tried again')
})

test('falls back even when the conversation model is the chain start', async () => {
  const { apply } = await import('../index.js')
  const { ctx, state } = fakeCtx()
  apply(ctx, makeConfig([{ provider: 'main', model: 'pro' }, { provider: 'b', model: '2' }]))
  state.queue.push({ reason: { kind: 'error', failure: { message: 'pro down' } } })
  const chunks = await compact(state)
  assert.equal(state.dispatched.length, 2, 'the fallback model must be attempted')
  assert.equal(state.dispatched[0].provider, 'main')
  assert.equal(state.dispatched[1].provider, 'b')
  assert.equal(state.nextCalls, 0)
  assert.equal(chunks.at(-1).reason.kind, 'stop')
})

test('cancellation is not a bad model and does not advance', async () => {
  const { apply } = await import('../index.js')
  const { ctx, state } = fakeCtx()
  apply(ctx, makeConfig([{ provider: 'a', model: '1' }, { provider: 'b', model: '2' }]))
  state.queue.push({ kind: 'aborted' })
  const chunks = await compact(state)
  assert.equal(state.dispatched.length, 1, 'must not try another model')
  assert.equal(state.nextCalls, 0)
  assert.equal(chunks.at(-1).reason.kind, 'aborted')
  assert.equal(warns(state).length, 0)
  // The next compaction still starts at the same route.
  await compact(state)
  assert.equal(state.dispatched[1].provider, 'a')
})

test('the working model stays sticky for later compactions', async () => {
  const { apply } = await import('../index.js')
  const { ctx, state } = fakeCtx()
  apply(ctx, makeConfig([{ provider: 'a', model: 'dead' }, { provider: 'b', model: 'good' }]))
  state.queue.push({ reason: { kind: 'error', failure: { message: 'dead' } } })
  await compact(state)
  assert.equal(state.dispatched[1].provider, 'b')
  await compact(state)
  assert.equal(state.dispatched[2].provider, 'b', 'must stay on the working model')
})

test('changing the chain resets the start to its first model', async () => {
  const { apply } = await import('../index.js')
  const { ctx, state } = fakeCtx()
  let routes = [{ provider: 'a', model: '1' }, { provider: 'b', model: '2' }]
  apply(ctx, { routes: { get: () => routes } })
  state.queue.push({ reason: { kind: 'error', failure: { message: 'a down' } } })
  await compact(state)
  assert.equal(state.dispatched[1].provider, 'b')
  routes = [{ provider: 'x', model: '9' }, { provider: 'y', model: '8' }]
  await compact(state)
  assert.equal(state.dispatched[2].provider, 'x', 'new chain starts at its first model')
})

// ---- observability -------------------------------------------------------

test('logs the route actually used', async () => {
  const { apply } = await import('../index.js')
  const { ctx, state } = fakeCtx()
  apply(ctx, makeConfig([{ provider: 'cheap', model: 'flash' }]))
  await compact(state)
  assert.match(infos(state).join(' '), /compaction #1: main\/pro -> cheap\/flash \(ok\)/)
})

test('records failed attempts with their reason for the settings page', async () => {
  const { apply } = await import('../index.js')
  const { ctx, state } = fakeCtx()
  apply(ctx, makeConfig([{ provider: 'a', model: '1' }, { provider: 'b', model: '2' }]))
  state.queue.push({ reason: { kind: 'error', failure: { message: 'rate limited' } } })
  await compact(state)
  assert.match(warns(state).join(' '), /compaction via a\/1 failed: rate limited/)
})

test('the activity store keeps one entry per attempt and settles the last', async () => {
  const { createActivity } = await import('../activity.js')
  const activity = createActivity()
  const first = activity.add({ kind: 'error', from: 'a/1', to: 'a/1', status: 'error', detail: 'rate limited' })
  const second = activity.add({ kind: 'route', from: 'main/pro', to: 'b/2', status: 'ok' })
  activity.finish(second, 'ok')
  const list = activity.list()
  assert.equal(list.length, 2)
  assert.equal(list[0].status, 'error')
  assert.equal(list[0].detail, 'rate limited')
  assert.equal(list[1].status, 'ok')
  assert.equal(first, 1)
})
