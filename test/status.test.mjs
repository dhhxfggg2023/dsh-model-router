/**
 * Status Remote check: the Host service is a Cordis service whose class
 * prototype carries the Typert source-mode marker the Gateway reads.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { PROTOCOL_KEY } from './protocol-stub.mjs'

test('status service registers and exports two zero-argument Remote methods', async () => {
  const { ModelRouterStatus } = await import('../status.js')
  const ctx = new Context()
  const activity = {
    compaction: { list: () => [{ seq: 1, at: 1, kind: 'route', to: 'p/c', status: 'ok' }] },
    conversation: { list: () => [{ seq: 2, at: 2, kind: 'switch', to: 'p/q', status: 'ok' }] },
  }
  const service = new ModelRouterStatus(ctx, activity)
  assert.equal(service.name, 'modelRouterStatus', 'registered under the Cordis service key')
  // The Gateway discovers services through the reflect table (type: 'service').
  assert.equal(ctx.reflect.props.modelRouterStatus?.type, 'service', 'must register as a Cordis service')
  assert.equal(typeof ctx.get('modelRouterStatus')?.conversationRecent, 'function')
  assert.equal(typeof ctx.get('modelRouterStatus')?.compactionRecent, 'function')
  const descriptor = Object.getOwnPropertyDescriptor(ModelRouterStatus.prototype, PROTOCOL_KEY)
  assert.ok(descriptor, 'Remote marker must be present on the class prototype')
  assert.deepEqual(
    descriptor.value.methods.map(m => m.method),
    ['conversationRecent', 'compactionRecent'],
  )
  // Host SRC descriptors read parameter names from the method signature and give
  // every parameter a src-json codec, which Client $mount rejects on inputs.
  for (const method of descriptor.value.methods) {
    const fn = ModelRouterStatus.prototype[method.method]
    const source = Function.prototype.toString.call(fn)
    const body = source.slice(source.indexOf('(') + 1, source.indexOf(')')).trim()
    assert.equal(body, '', method.method + ' must take no business parameters')
  }
  assert.equal(service.conversationRecent()[0].to, 'p/q')
  assert.equal(service.compactionRecent()[0].to, 'p/c')
})
