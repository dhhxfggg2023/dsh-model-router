/**
 * Conversation-model failover queue: pure decisions, no Host services.
 *
 * WHY A FIELD OF ITS OWN
 *
 * `routes` reroutes one auxiliary summarization call. This queue changes the
 * session's own model, which is durable state (`model/selection`) visible in the
 * picker, the token meter, and replay. One field with two meanings would make
 * neither readable.
 *
 * WHY TURN-END RATHER THAN `agent/request-error`
 *
 * `agent/request-error` can return `{kind:'retry'}`, but the loop retries the
 * same step with the selection it captured at `agent/pre-step`
 * (`step()` passes `decision.selection` to `prepareRequest`), so a selection
 * written there cannot take effect. Model changes are read only at `pre-step`.
 * The honest seam is the settled turn: record the new selection, then admit one
 * more turn.
 *
 * WHY AN EMPTY CONTINUATION MESSAGE
 *
 * A turn needs a waking message, and this plugin must not invent instructions
 * for the model. The harness already models exactly this situation: a manual
 * "continue generation" is an empty `user/message` whose source kind is
 * `retry`. Reusing it means DSH's own continuation projection accepts the turn,
 * the Chat surface renders the compact "requested to continue" row, and the
 * model sees its own unfinished work instead of prose written by a plugin.
 */
import { randomUUID } from 'node:crypto'

/** Stable identity for one provider/model pair. */
export const routeKey = (route) => `${route?.provider ?? ''}\u0000${route?.model ?? ''}`

/** Render one route for logs and the settings page. */
export const routeLabel = (route) => `${route.provider}/${route.model}`

/**
 * Failures whose owner is another subsystem, never this queue.
 *
 * Cancellation is the user stopping the turn. The remaining codes each have a
 * recovering listener that repairs the request and retries the same route:
 * `CONTEXT_WINDOW_EXCEEDED` (compaction-basic) and `IMAGE_OFFLOAD_REQUIRED`
 * (image offload).
 */
const NEVER_ELIGIBLE = new Set([
  'ABORTED',
  'CONTEXT_WINDOW_EXCEEDED',
  'IMAGE_OFFLOAD_REQUIRED',
  'MODEL_SWITCH_COMPACTION_FAILED',
  'REGISTRATION_DISPOSED',
  'INVALID_PREPARED_CALL',
])

/** Structured codes that identify an unusable route rather than a bad request. */
const ELIGIBLE_CODE = /(?:QUOTA|AUTH|CREDENTIAL|TOKEN|RATE|LIMIT|SERVER|TIMEOUT|TRANSPORT|STREAM|EMPTY|MALFORMED|UNKNOWN_MODEL|MODEL_UNSUPPORTED|NO_ADAPTER|PERMISSION|BALANCE|CREDIT|OVERLOAD)|^HTTP_(?:4\d\d|5\d\d)$/

/** Provider wording used when a provider raises an opaque code of its own. */
const ELIGIBLE_TEXT = /quota|balance|credit|rate[\s_-]?limit|too many requests|insufficient|exhausted|unauthori[sz]ed|forbidden|invalid[\s_-]?(?:api[\s_-]?)?(?:key|token)|not found|no such model|unsupported model|overloaded|temporarily unavailable|service unavailable|bad gateway|gateway timeout/i

const DETAIL_LIMIT = 200

/**
 * Read one ordered provider/model list from a volatile config field.
 * @param value - raw field, volatile reference, or an array.
 * @returns cleaned routes in configured order.
 */
export function readRoutes(value) {
  const raw = value && typeof value.get === 'function' ? value.get() : value
  if (!Array.isArray(raw)) return []
  return raw
    .filter(entry => entry && typeof entry.provider === 'string' && typeof entry.model === 'string'
      && entry.provider.trim() !== '' && entry.model.trim() !== '')
    .map(entry => ({ provider: entry.provider.trim(), model: entry.model.trim() }))
}

/**
 * Judge one terminal turn failure.
 *
 * A failure no listener claimed reaches `turn/end` as an `LlmFailure`. Anything
 * that is not provably another owner's problem may be a dead route, so it is
 * eligible; the per-session streak below is what stops that from looping.
 * @param failure - `turn/end` reason error.
 * @returns `{ eligible, reason }` with a bounded detail.
 */
export function classifyFailure(failure) {
  if (failure === null || typeof failure !== 'object') return { eligible: false, reason: 'no failure recorded' }
  const code = typeof failure.code === 'string' ? failure.code.toUpperCase() : ''
  const message = typeof failure.message === 'string' ? failure.message.trim() : ''
  const reason = (message === '' ? code : message).slice(0, DETAIL_LIMIT) || 'unknown failure'
  if (NEVER_ELIGIBLE.has(code)) return { eligible: false, reason }
  if (code !== '' && ELIGIBLE_CODE.test(code)) return { eligible: true, reason }
  if (ELIGIBLE_TEXT.test(message)) return { eligible: true, reason }
  return { eligible: true, reason }
}

/**
 * Choose the next model to try.
 *
 * The walk starts after the model that failed and wraps around, skipping routes
 * that already failed in this streak. When the failed route is not a member -
 * the user picked it by hand - the first configured route is the first fallback.
 * @param chain - configured routes in priority order.
 * @param current - the route that just failed.
 * @param tried - route keys already failed in this streak.
 * @returns the next route, or null when every route has been tried.
 */
export function nextRoute(chain, current, tried) {
  if (!Array.isArray(chain) || chain.length === 0) return null
  const start = chain.findIndex(route => routeKey(route) === routeKey(current))
  for (let step = 1; step <= chain.length; step++) {
    const route = chain[start < 0 ? step - 1 : (start + step) % chain.length]
    if (route === undefined || tried?.has(routeKey(route)) === true) continue
    return route
  }
  return null
}

/**
 * Build the waking message of the continuation turn.
 *
 * Empty content and the harness's own `retry` source make this the same durable
 * shape as a manual "continue generation": the model gets no plugin-authored
 * instruction, and the transcript shows the compact continuation row.
 * @returns a lossless-JSON user message ready for `agent.followup()`.
 */
export function continuationMessage() {
  return { id: randomUUID(), role: 'user', content: [], source: { kind: 'retry' } }
}

/** Per-session failover bookkeeping. */
export function createFailoverState() {
  const sessions = new Map()
  let signature = null
  const entry = (id) => {
    let state = sessions.get(id)
    if (state === undefined) {
      state = { tried: new Set() }
      sessions.set(id, state)
    }
    return state
  }
  return {
    /**
     * Track the configured chain.
     *
     * A change clears every streak and is reported, so the caller can start the
     * next failover at the queue's head: the user just rearranged the list, and
     * "the first model they put first" is what they expect to be used. The
     * first call only records the chain - at mount no turn has failed yet, and
     * a session already sitting on a later route must walk on from there.
     * @param chain - configured routes in priority order.
     * @returns whether an already-known chain changed.
     */
    sync(chain) {
      const next = chain.map(routeKey).join('|')
      if (next === signature) return false
      const changed = signature !== null
      signature = next
      if (changed) sessions.clear()
      return changed
    },
    tried(id) { return entry(id).tried },
    fail(id, route) { entry(id).tried.add(routeKey(route)) },
    /** A turn that ended without an error ends the streak; the model stays. */
    recover(id) { sessions.delete(id) },
    forget(id) { sessions.delete(id) },
  }
}
