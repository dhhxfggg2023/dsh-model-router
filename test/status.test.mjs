/**
 * Status Remote check: the Host service is a Cordis service whose class
 * prototype carries the Typert source-mode marker the Gateway reads.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { PROTOCOL_KEY } from './protocol-stub.mjs'

test('status service registers and carries the recent() marker', async () => {
  const { ModelRouterStatus } = await import('../status.js')
  const ctx = new Context()
  const activity = { list: () => [{ seq: 1, at: 1, kind: 'route', status: 'ok' }] }
  const service = new ModelRouterStatus(ctx, activity)
  assert.equal(service.name, 'modelRouterStatus', 'registered under the Cordis service key')
  // The Gateway discovers services through the reflect table (type: 'service').
  assert.equal(ctx.reflect.props.modelRouterStatus?.type, 'service', 'must register as a Cordis service')
  assert.equal(typeof ctx.get('modelRouterStatus')?.recent, 'function', 'service must expose recent()')
  const descriptor = Object.getOwnPropertyDescriptor(ModelRouterStatus.prototype, PROTOCOL_KEY)
  assert.ok(descriptor, 'Remote marker must be present on the class prototype')
  assert.equal(descriptor.value.methods[0].method, 'recent')
  assert.deepEqual(service.recent(), [{ seq: 1, at: 1, kind: 'route', status: 'ok' }])
})
