/**
 * Host status Remote: exposes both activity logs to the settings page.
 *
 * DSH discovers source-mode Remote methods through a marker on the service
 * class prototype. We write that marker directly (the shape the Typert
 * decorator emits) so this bundle needs no decorator runtime. The parameter
 * names below are read from the method source by the Gateway's SRC path.
 */
import { Service } from '@deepseek-ai/cordis'

const MARKER = '@deepseek-ai/dsh-typert-protocol/remote-methods'

/**
 * One service instance owns both stores; each listener writes into its own.
 */
export class ModelRouterStatus extends Service {
  constructor(ctx, activity) {
    super(ctx, 'modelRouterStatus')
    const stores = activity ?? {}
    this.compaction = stores.compaction ?? stores
    this.conversation = stores.conversation ?? stores
    // Source-mode binding consumed by the Host Gateway (bindTypertRemote).
    this.typertRemote = Object.freeze({
      service: this,
      serviceKey: 'modelRouterStatus',
      namespace: 'modelRouter',
    })
  }

  /**
   * Most recent decisions from one activity log.
   * @param scope - `conversation` for the model queue, anything else for compaction.
   * @returns activity entries, newest last.
   */
  recent(scope) {
    return (scope === 'conversation' ? this.conversation : this.compaction).list()
  }
}

const descriptor = (method, parameters) => Object.freeze({
  method,
  invocation: Object.freeze({ kind: 'direct' }),
  parameters: Object.freeze(parameters),
})

Object.defineProperty(ModelRouterStatus.prototype, MARKER, {
  configurable: true,
  value: Object.freeze({
    version: 1,
    methods: Object.freeze([descriptor('recent', [
      { name: 'scope', wire: 'scope', source: 'json', codec: { mode: 'src-json' }, acceptsUndefined: true },
    ])]),
  }),
})
