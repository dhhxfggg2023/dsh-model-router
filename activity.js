/**
 * In-memory record of recent compaction-routing decisions.
 *
 * The Host half writes one entry per intercepted compaction; the status
 * Remote reads a copy for the settings page. This is derived, volatile
 * state: a restart clears it, just like the chain's failure counters.
 */

/** Number of entries kept for the settings page. */
const LIMIT = 20

/** Create one activity store shared by the route listener and the Remote. */
export function createActivity() {
  const entries = []
  let lastSeq = 0

  /** Start one decision; returns its sequence for a later finish() call. */
  const add = (entry) => {
    const seq = ++lastSeq
    entries.push({ seq, at: Date.now(), status: 'pending', ...entry })
    if (entries.length > LIMIT) entries.splice(0, entries.length - LIMIT)
    return seq
  }

  /** Settle the entry started by add(). */
  const finish = (seq, status, detail) => {
    const found = entries.find(entry => entry.seq === seq)
    if (found) { found.status = status; if (detail !== undefined) found.detail = detail }
  }

  /** Detached snapshot safe to cross the wire. */
  const list = () => entries.map(entry => ({ ...entry }))

  return { add, finish, list }
}