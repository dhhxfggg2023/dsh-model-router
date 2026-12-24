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
   * Recent conversation-model switches.
   * @returns activity entries, newest last.
   */
  conversationRecent() {
    return this.conversation.list()
  }

  /**
   * Recent compaction activity.
   * @returns activity entries, newest last.
   */
  compactionRecent() {
    return this.compaction.list()
  }

  /**
   * Compatibility helper; not exported over Remote (SRC parameters would use
   * `src-json` codecs, which Client `$mount` rejects on input fields).
   * @param scope - `conversation` for the model queue, anything else for compaction.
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
    methods: Object.freeze([
      descriptor('conversationRecent', []),
      descriptor('compactionRecent', []),
    ]),
  }),
})
