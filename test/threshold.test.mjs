/**
 * Compaction threshold override: validation and how it reaches the engine.
 *
 * The numbers are `@deepseek-ai/dsh-compaction-basic`'s own contract, so this
 * file pins the rules that would otherwise turn every pressure check into a
 * warning, and the one supported seam for handing a running engine its next
 * config.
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

const { apply, resolveLimits } = await import('../index.js')

/** A config row whose fields are volatile references, as the Loader hands it over. */
const config = fields => Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, { get: () => value }]))

/** A stock resolved config, shaped like the engine's. */
const stockEngineConfig = () => Object.freeze({
  thresholdRatio: 0.8,
  headroomTokens: 65536,
  retainRatio: 0.16,
  maxTokens: 65536,
  summarizationProvider: '',
  summarizationModel: '',
  compactionRetries: 1,
  maxOverflowRetries: 1,
  modelPolicies: [],
  auto: true,
})

// ---- validation ----------------------------------------------------------

test('no thresholds configured changes nothing', () => {
  assert.equal(resolveLimits(config({})), null)
  assert.equal(resolveLimits({}), null)
})

test('only the fields the user set are overridden', () => {
  assert.deepEqual(resolveLimits(config({ thresholdRatio: 0.6 })), { thresholdRatio: 0.6 })
  assert.deepEqual(resolveLimits(config({ headroomTokens: 4096 })), { headroomTokens: 4096 })
})

test('the trigger must be a fraction above zero', () => {
  for (const bad of [0, -0.1, 1.5, Number.NaN]) {
    assert.throws(() => resolveLimits(config({ thresholdRatio: bad })), /thresholdRatio/, String(bad))
  }
  assert.deepEqual(resolveLimits(config({ thresholdRatio: 1 })), { thresholdRatio: 1 }, '1 is the inclusive upper bound')
})

test('headroom must be a non-negative whole number of tokens', () => {
  assert.throws(() => resolveLimits(config({ headroomTokens: -1 })), /headroomTokens/)
  assert.throws(() => resolveLimits(config({ headroomTokens: 1.5 })), /headroomTokens/)
  assert.deepEqual(resolveLimits(config({ headroomTokens: 0 })), { headroomTokens: 0 })
})

test('the retained tail must stay below the trigger', () => {
  // This is the pair rule that would otherwise make the plugin fail to load:
  // a trigger lowered under the stock 0.16 tail is rejected before it is saved.
  assert.throws(() => resolveLimits(config({ thresholdRatio: 0.1 })), /retainRatio/)
  assert.deepEqual(resolveLimits(config({ thresholdRatio: 0.1, retainRatio: 0.05 })), {
    thresholdRatio: 0.1,
    retainRatio: 0.05,
  })
  assert.throws(() => resolveLimits(config({ retainRatio: 1 })), /retainRatio/, '1 leaves no trigger')
})

test('an absent trigger is validated against the DSH default', () => {
  assert.throws(() => resolveLimits(config({ retainRatio: 0.8 })), /retainRatio/)
})

// ---- reaching the running engine ----------------------------------------

/**
 * Fake host context with one agent whose preset realm provides an engine.
 * @param engine - the service `agentPresets.serviceFor(agent, 'compaction')` returns.
 */
function harness(engine) {
  const state = { events: {}, logger: [], steps: 0 }
  const agent = { session: { id: 's', header: {} } }
  const ctx = {
    plugin() {},
    logger: { info: m => state.logger.push(['info', m]), warn: m => state.logger.push(['warn', m]) },
    effect(fn) { return fn() },
    // `agentPresets.serviceFor` is the supported way to read a service that
    // lives inside an agent's isolated preset realm.
    get: name => (name === 'agentPresets' ? { serviceFor: () => engine } : undefined),
    on(event, handler) { state.events[event] = handler; return () => { delete state.events[event] } },
    llm: { stream() { return (async function* () {})() } },
  }
  return { ctx, state, agent }
}

/** Run one pre-step, which is where a threshold is applied. */
async function step(state, agent) {
  let entered = false
  await state.events['agent/pre-step']({ agent }, () => { entered = true; return Promise.resolve({ kind: 'enter', messages: [] }) })
  assert.equal(entered, true, 'the listener must always continue the step')
}

test('a configured threshold replaces the engine config before the next request', async () => {
  const engine = { config: stockEngineConfig() }
  const { ctx, state, agent } = harness(engine)
  apply(ctx, config({ thresholdRatio: 0.5, headroomTokens: 8192 }))
  await step(state, agent)
  assert.equal(engine.config.thresholdRatio, 0.5)
  assert.equal(engine.config.headroomTokens, 8192)
  assert.equal(engine.config.retainRatio, 0.16, 'untouched fields keep their resolved values')
  assert.equal(engine.config.maxTokens, 65536, 'the output reservation is not silently changed')
  assert.equal(Object.isFrozen(engine.config), true, 'the engine keeps its immutable config')
})

test('the engine is configured once, not on every step', async () => {
  let writes = 0
  const initial = stockEngineConfig()
  const engine = {}
  Object.defineProperty(engine, 'config', {
    value: initial,
    writable: true,
    configurable: true,
  })
  Object.defineProperty(engine, 'config', {
    configurable: true,
    get: () => initial,
    set: value => { writes++; Object.defineProperty(engine, 'config', { value, writable: true, configurable: true }) },
  })
  const { ctx, state, agent } = harness(engine)
  apply(ctx, config({ thresholdRatio: 0.5 }))
  await step(state, agent)
  await step(state, agent)
  await step(state, agent)
  assert.equal(writes, 1, 'a patched engine is not rewritten on every step')
})

test('no conversation or threshold config means no engine is touched', async () => {
  const engine = { config: stockEngineConfig() }
  const { ctx, state, agent } = harness(engine)
  apply(ctx, config({}))
  await step(state, agent)
  assert.equal(engine.config.thresholdRatio, 0.8)
})

test('an engine that does not expose ratios is left alone', async () => {
  const engine = { config: Object.freeze({ auto: true }) }
  const { ctx, state, agent } = harness(engine)
  apply(ctx, config({ thresholdRatio: 0.5 }))
  await step(state, agent)
  assert.deepEqual(engine.config, { auto: true })
})

test('a subagent session is not reconfigured', async () => {
  const engine = { config: stockEngineConfig() }
  const { ctx, state, agent } = harness(engine)
  agent.session.header = { origin: 'subagent' }
  apply(ctx, config({ thresholdRatio: 0.5 }))
  await step(state, agent)
  assert.equal(engine.config.thresholdRatio, 0.8)
})

test('an invalid threshold keeps the previous numbers and warns', async () => {
  const engine = { config: stockEngineConfig() }
  const { ctx, state, agent } = harness(engine)
  apply(ctx, config({ thresholdRatio: 0.1 }))
  await step(state, agent)
  assert.equal(engine.config.thresholdRatio, 0.8, 'a rejected value must not reach the engine')
  assert.match(state.logger.filter(([level]) => level === 'warn').map(([, m]) => m).join(' '), /retainRatio/)
})

test('a later volatile update applies the new numbers', async () => {
  const engine = { config: stockEngineConfig() }
  const { ctx, state, agent } = harness(engine)
  let ratio = 0.5
  apply(ctx, { thresholdRatio: { get: () => ratio } })
  await step(state, agent)
  assert.equal(engine.config.thresholdRatio, 0.5)
  ratio = 0.6
  state.events['loader/volatile-update']([[ 'thresholdRatio' ]])
  await step(state, agent)
  assert.equal(engine.config.thresholdRatio, 0.6, 'the running engine follows the settings page')
})
