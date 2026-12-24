/**
 * Host half: routed compaction summaries, a conversation-model failover queue,
 * and the compaction threshold knobs.
 *
 * THREE INDEPENDENT FEATURES, ONE ROW
 *
 *  1. Compaction routing (`routes`). `llm/stream` is the waterfall every model
 *     call passes through, and the summarizer marks its call with
 *     `purpose: 'compaction'`, so this plugin can rewrite that one request.
 *     A routed attempt is buffered so an empty or truncated summary is judged
 *     before it reaches the checkpoint, and the next model is tried inside the
 *     same compaction.
 *
 *  2. Conversation failover (`modelQueue`). The user's own model dying (quota,
 *     auth, a delisted model) must not end the task. See `queue.js` for why the
 *     seam is the settled turn rather than `agent/request-error`.
 *
 *  3. Compaction threshold (`thresholdRatio`, `headroomTokens`, `retainRatio`).
 *     `@deepseek-ai/dsh-compaction-basic` owns the trigger, and its row lives
 *     inside an agent preset's isolated `compaction` group, which a profile
 *     patch cannot address. `agentPresets.serviceFor()` is the supported way to
 *     read that service back, so this plugin validates the user's numbers once
 *     and hands the running engine an updated resolved config before its next
 *     pressure check.
 *
 * WHAT THIS DELIBERATELY DOES NOT DO
 *
 * It never wraps `globalThis.fetch`, never writes a preset's plugin list, and
 * never authors model-facing instructions: a failover turn reuses the harness's
 * own empty `retry` message, exactly like a human pressing Continue.
 */
import z from '@deepseek-ai/schemastery'
import { createActivity } from './activity.js'
import { ModelRouterStatus } from './status.js'
import {
  classifyFailure, continuationMessage, createFailoverState, nextRoute, readRoutes, routeKey, routeLabel,
} from './queue.js'

/** One exact provider/model pair. */
const routeSchema = z.object({
  provider: z.string().default(''),
  model: z.string().default(''),
})

/**
 * Every field is volatile: the settings page rewrites them in place, and the
 * Loader commits the new snapshot into these references without remounting the
 * row. An absent threshold field means "leave DSH's own default".
 */
export const Config = z.object({
  routes: z.array(routeSchema).default([]).volatile(),
  modelQueue: z.array(routeSchema).default([]).volatile(),
  thresholdRatio: z.number().volatile(),
  headroomTokens: z.number().step(1).min(0).volatile(),
  retainRatio: z.number().volatile(),
})

/** `llm` is required: without it there is no waterfall to join. */
export const inject = ['llm']

/** DSH's own defaults, repeated only to validate a partial override. */
const STOCK = Object.freeze({ thresholdRatio: 0.8, headroomTokens: 65536, retainRatio: 0.16 })

/**
 * Whether an attempt produced any visible summary text.
 * @param chunks - every chunk the routed stream yielded.
 * @returns true when at least one text block carries non-whitespace text.
 */
function hasVisibleText(chunks) {
  for (const chunk of chunks) {
    if (chunk?.type === 'text-delta' && typeof chunk.text === 'string' && chunk.text.trim() !== '') return true
    if (chunk?.type === 'block-end' && chunk.block?.type === 'text') {
      const text = chunk.block.text
      if (typeof text === 'string' && text.trim() !== '') return true
    }
  }
  return false
}

/**
 * Drain one routed stream, keeping its chunks for a later decision.
 * @param stream - the dispatched compaction stream.
 * @returns the chunks and terminal finish reason, or the thrown error.
 */
async function collect(stream) {
  const chunks = []
  let finish
  try {
    for await (const chunk of stream) {
      chunks.push(chunk)
      if (chunk?.type === 'finish') finish = chunk.reason
    }
  } catch (error) {
    return { chunks, finish, error }
  }
  return { chunks, finish }
}

/**
 * Judge one buffered attempt.
 * @param result - the value returned by {@link collect}.
 * @returns `ok`, `aborted`, or `failed` with a human-readable detail.
 */
function classify(result) {
  if (result.error !== undefined) {
    if (result.error?.name === 'AbortError') return { status: 'aborted' }
    return { status: 'failed', detail: result.error?.message ?? String(result.error) }
  }
  const kind = result.finish?.kind
  if (kind === 'aborted') return { status: 'aborted' }
  if (kind === 'error') return { status: 'failed', detail: result.finish?.failure?.message ?? 'provider error' }
  if (kind === 'max-tokens') return { status: 'failed', detail: 'truncated at the token cap' }
  if (!hasVisibleText(result.chunks)) return { status: 'failed', detail: 'empty summary' }
  return { status: 'ok' }
}

/**
 * Read one optional field out of a volatile reference.
 *
 * Absent and wrong are different answers: an absent field means "keep the DSH
 * default", while a field the user filled with something that is not a number
 * must fail rather than silently do nothing.
 * @param value - raw field or volatile reference.
 * @returns `{ present: false }` when unset, or `{ present: true, value }`.
 */
function readField(value) {
  const raw = value && typeof value.get === 'function' ? value.get() : value
  return raw === undefined || raw === null ? { present: false } : { present: true, value: raw }
}

/**
 * Check the trigger and the retained tail against each other.
 *
 * One rule with one owner: `/compact`-time validation uses the DSH defaults,
 * and the running engine is checked against its own resolved pair. A violation
 * here would make every pressure check throw, which the engine reports as a
 * warning - the conversation would simply stop compacting.
 * @param limits - the validated partial override.
 * @param base - resolved values the override merges onto.
 * @throws when the retained tail is not smaller than the trigger.
 */
function assertTailBelowTrigger(limits, base) {
  const thresholdRatio = limits.thresholdRatio ?? base.thresholdRatio
  const retainRatio = limits.retainRatio ?? base.retainRatio
  if (retainRatio !== undefined && retainRatio >= thresholdRatio) {
    throw new Error(
      'compaction retainRatio (' + String(retainRatio) + ') must be less than thresholdRatio ('
      + String(thresholdRatio) + ')',
    )
  }
}

/**
 * Validate the threshold override.
 *
 * The rules are compaction-basic's own: ratios in (0, 1], a non-negative
 * integer headroom, and a retained tail smaller than the trigger. Checking them
 * here means a bad number fails at the settings save instead of quietly turning
 * every pressure check into a warning.
 * @param config - the row's config.
 * @returns a resolved partial override, or null when the user set nothing.
 * @throws when a value or the pair relationship is invalid.
 */
export function resolveLimits(config) {
  const thresholdRatio = readField(config?.thresholdRatio)
  const headroomTokens = readField(config?.headroomTokens)
  const retainRatio = readField(config?.retainRatio)
  if (!thresholdRatio.present && !headroomTokens.present && !retainRatio.present) return null
  if (thresholdRatio.present && !(thresholdRatio.value > 0 && thresholdRatio.value <= 1)) {
    throw new Error('compaction thresholdRatio (' + String(thresholdRatio.value) + ') must be a number in (0, 1]')
  }
  if (headroomTokens.present
    && (!Number.isSafeInteger(headroomTokens.value) || headroomTokens.value < 0)) {
    throw new Error(
      'compaction headroomTokens (' + String(headroomTokens.value) + ') must be a non-negative integer',
    )
  }
  const limits = {
    ...thresholdRatio.present ? { thresholdRatio: thresholdRatio.value } : {},
    ...headroomTokens.present ? { headroomTokens: headroomTokens.value } : {},
    ...retainRatio.present ? { retainRatio: retainRatio.value } : {},
  }
  if (retainRatio.present && !(limits.retainRatio > 0 && limits.retainRatio <= 1)) {
    throw new Error('compaction retainRatio (' + String(limits.retainRatio) + ') must be a number in (0, 1]')
  }
  assertTailBelowTrigger(limits, STOCK)
  return limits
}

/**
 * Mount the router.
 * @param ctx - host cordis context carrying `llm`; `agents` and `agentPresets` are used when present.
 * @param config - the row's config; every field is a volatile reference.
 */
export function apply(ctx, config = {}) {
  const compactionActivity = createActivity()
  const conversationActivity = createActivity()
  ctx.plugin(ModelRouterStatus, { compaction: compactionActivity, conversation: conversationActivity })

  /** Index of the model that last produced a usable summary. */
  let active = 0
  /** Signature of the compaction chain that `active` belongs to. */
  let chainSignature = null
  /** Intercepted compaction count, used to correlate log lines. */
  let observed = 0
  /** Requests this plugin dispatched itself; re-entry must not route again. */
  const rerouted = new WeakSet()

  /**
   * Sync the compaction chain; a changed chain restarts at its first model.
   * @returns the current, cleaned chain.
   */
  const syncChain = () => {
    const routes = readRoutes(config?.routes)
    const signature = routes.map(route => routeKey(route)).join('|')
    if (signature !== chainSignature) {
      chainSignature = signature
      active = 0
    }
    return routes
  }

  const originLabel = options => (options.provider || '?') + '/' + (options.model || '?')

  /**
   * Walk the compaction chain from `start`, discarding unusable attempts.
   * @param chain - the current model chain.
   * @param start - index of the first model to try.
   * @param options - the original compaction request.
   * @param next - built-in dispatch for the conversation model.
   */
  async function* walk(chain, start, options, next) {
    const from = originLabel(options)
    for (let index = start; index < chain.length; index++) {
      const route = chain[index]
      const to = routeLabel(route)
      const request = Object.freeze({ ...options, provider: route.provider, model: route.model })
      rerouted.add(request)
      let result
      try {
        result = await collect(ctx.llm.stream(request))
      } catch (error) {
        // A synchronous dispatch failure (no adapter, bad route) is a bad model too.
        result = { chunks: [], error }
      }
      const outcome = classify(result)

      if (outcome.status === 'aborted') {
        // Cancellation is the user stopping the turn, not a bad model.
        if (result.error !== undefined) throw result.error
        yield* result.chunks
        return
      }
      if (outcome.status === 'ok') {
        active = index
        observed += 1
        ctx.logger?.info?.('compaction #' + observed + ': ' + from + ' -> ' + to + ' (ok)')
        compactionActivity.add({ kind: 'route', from, to, status: 'ok' })
        yield* result.chunks
        return
      }

      ctx.logger?.warn?.('compaction via ' + to + ' failed: ' + outcome.detail + '; trying the next model')
      compactionActivity.add({ kind: 'error', from: to, to, status: 'error', detail: outcome.detail })
    }

    observed += 1
    ctx.logger?.warn?.(
      'all ' + chain.length + ' compaction model(s) failed; compaction follows the conversation route. '
      + 'Update the chain in Settings -> Models & context.',
    )
    compactionActivity.add({ kind: 'follow', from, to: from, status: 'follow', detail: 'all models failed' })
    // Nothing in the chain is known to work: the next compaction retries from
    // the top instead of starting at a route that just failed.
    active = 0
    yield* next()
  }

  const initial = syncChain()
  ctx.logger?.info?.(
    initial.length === 0
      ? 'compaction summaries follow the conversation route (no models configured)'
      : 'compaction summaries routed through ' + routeLabel(initial[0]) + ' (' + initial.length + ' model(s) in chain)',
  )

  ctx.effect(() => ctx.on('llm/stream', (options, next) => {
    // Our own re-dispatched request must fall through to the adapter.
    if (rerouted.has(options)) return next()
    // Every non-compaction call is passed through untouched.
    if (options.purpose !== 'compaction') return next()

    const chain = syncChain()
    const origin = originLabel(options)
    if (chain.length === 0) {
      ctx.logger?.info?.('compaction #' + (++observed) + ': following conversation model (no models configured)')
      compactionActivity.add({ kind: 'follow', from: origin, to: origin, status: 'follow', detail: 'no models configured' })
      return next()
    }

    // Already on the preferred model with no fallback behind it: the built-in
    // path is that exact call, so let it run natively.
    const preferred = chain[Math.min(active, chain.length - 1)]
    const onPreferred = options.provider === preferred.provider && options.model === preferred.model
    if (onPreferred && active >= chain.length - 1) return next()

    return walk(chain, active, options, next)
  }, { global: true }), 'dsh-model-router: compaction route')

  // ---- conversation failover ----------------------------------------------

  const failover = createFailoverState()
  /** The configured conversation queue, re-read on every use. */
  let queue = []
  /** Set by a queue edit: the next failover starts at the queue's head. */
  let restartAtHead = false
  /**
   * Read the queue and restart streaks when it changed.
   * @returns the current, cleaned queue.
   */
  const syncQueue = () => {
    queue = readRoutes(config?.modelQueue)
    // An edited queue starts at its first model, like an edited compaction
    // chain: the user just chose that order, so that is what runs next.
    if (failover.sync(queue)) restartAtHead = true
    return queue
  }
  syncQueue()


  /**
   * Record one failover decision for the settings page.
   * @param from - the route that failed.
   * @param to - the route now selected, or the same route when nothing was left.
   * @param status - outcome family consumed by the page.
   * @param detail - bounded reason.
   */
  const record = (from, to, status, detail) => {
    conversationActivity.add({ kind: 'route', from, to, status, detail })
  }

  /**
   * Continue one failed turn on the next model.
   *
   * Deferred out of `session/event`: that notification runs inside the append
   * publication, where a new append (the selection) is refused, and the driver
   * is still the running phase. By the time this task runs the driver is idle,
   * so selecting the model and waking one turn behaves like a user who pressed
   * Continue after switching the picker.
   * @param sessionId - the session whose turn failed.
   * @param failure - the terminal failure recorded on `turn/end`.
   */
  async function failoverTurn(sessionId, failure) {
    const agent = ctx.get('agents')?.get(sessionId)
    if (agent === undefined || agent === null) return
    // `whenIdle` waits out the driver that just closed the failed turn, so a
    // slow close cannot silently drop the switch; a session the user already
    // gave new work to finishes that work first.
    await agent.whenIdle()
    if (agent.status !== 'idle') return
    if (agent.session?.header?.origin === 'subagent') return
    const chain = syncQueue()
    if (chain.length === 0) return
    const verdict = classifyFailure(failure)
    if (!verdict.eligible) return
    const selected = agent.model.current() ?? { provider: '', model: '' }
    const from = routeLabel({ provider: selected.provider || '?', model: selected.model || '?' })
    if (!restartAtHead) failover.fail(sessionId, selected)
    // After an edit the walk starts at the head; otherwise it starts after the
    // route that just failed. A hand-picked route outside the queue is not a
    // member either, so the walk starts from the top in that case too.
    const next = nextRoute(chain, restartAtHead ? null : selected, failover.tried(sessionId))
    if (next === null) {
      ctx.logger?.warn?.(
        'conversation model failover: every configured model failed for this session (' + verdict.reason
        + '); stopping. Update the queue in Settings -> Models.',
      )
      record(from, from, 'error', 'all models failed: ' + verdict.reason)
      return
    }
    restartAtHead = false
    try {
      agent.model.select({ provider: next.provider, model: next.model })
    } catch (error) {
      ctx.logger?.warn?.('conversation model failover: could not record the selection: ' + String(error))
      record(from, routeLabel(next), 'error', String(error))
      return
    }
    record(from, routeLabel(next), 'ok', verdict.reason)
    ctx.logger?.info?.(
      'conversation model failover: ' + from + ' -> ' + routeLabel(next) + ' (' + verdict.reason + '); continuing',
    )
    try {
      agent.followup(continuationMessage())
    } catch (error) {
      ctx.logger?.warn?.('conversation model failover: could not continue the turn: ' + String(error))
    }
  }

  ctx.effect(() => ctx.on('session/event', (session, event) => {
    if (event?.type === 'user/message') {
      // The host records `kind: 'user'` only for direct human input; that is the
      // user taking over, so the streak ends with the model they chose.
      if (event.data?.source?.kind === 'user') failover.forget(session.id)
      return
    }
    if (event?.type !== 'turn/end') return
    const reason = event.data?.reason
    if (reason?.kind !== 'error') {
      // A turn that ended without an error proves the current model works.
      failover.recover(session.id)
      return
    }
    const sessionId = session.id
    const failure = reason.error
    setTimeout(() => { void failoverTurn(sessionId, failure) }, 0)
  }), 'dsh-model-router: conversation failover')

  // ---- compaction threshold ----------------------------------------------

  /** The validated partial override, or null while the user has set none. */
  let limits = null
  /** Engines already carrying `limits`; cleared whenever the numbers change. */
  let patched = new WeakSet()
  /** Whether the "engine refused the config" warning was emitted. */
  let warnedRefused = false

  /** Re-read and validate the threshold override, keeping the last good one. */
  const reloadLimits = () => {
    try {
      limits = resolveLimits(config)
      patched = new WeakSet()
      warnedRefused = false
    } catch (error) {
      ctx.logger?.warn?.('compaction threshold ignored: ' + (error instanceof Error ? error.message : String(error)))
    }
  }
  reloadLimits()

  /**
   * Hand the running compaction engine its next resolved config.
   *
   * The engine reads `this.config` at every pressure check, and its row lives
   * inside the agent's preset realm where no profile patch can reach. Replacing
   * the validated snapshot keeps the trigger, retention, and summary pricing
   * consistent with each other, which editing one field in place would not.
   * @param agent - the agent about to run a step.
   */
  function applyLimits(agent) {
    if (limits === null) return
    const registry = ctx.get('agentPresets')
    if (registry === undefined) return
    if (agent?.session?.header?.origin === 'subagent') return
    let engine
    try {
      engine = registry.serviceFor(agent, 'compaction')
    } catch {
      return
    }
    if (engine === null || engine === undefined || patched.has(engine)) return
    const current = engine.config
    // Only the basic engine exposes resolved ratios; another backend keeps its own policy.
    if (current === null || typeof current !== 'object' || typeof current.thresholdRatio !== 'number') return
    const next = Object.freeze({ ...current, ...limits })
    try {
      engine.config = next
    } catch {
      // Fall through to the identity check, which reports the refusal once.
    }
    if (engine.config !== next) {
      if (!warnedRefused) {
        warnedRefused = true
        ctx.logger?.warn?.('compaction threshold not applied: this compaction engine does not accept a replaced config')
      }
      return
    }
    patched.add(engine)
  }

  ctx.effect(() => ctx.on('agent/pre-step', ({ agent }, next) => {
    applyLimits(agent)
    return next()
  }, { prepend: true }), 'dsh-model-router: compaction threshold')

  // A volatile update commits the new values before notifying, so re-reading
  // here is enough; a rejected value keeps the previous numbers in force.
  ctx.effect(() => ctx.on('loader/volatile-update', () => { reloadLimits() }),
    'dsh-model-router: threshold update')


}
