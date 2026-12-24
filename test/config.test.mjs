/**
 * Cross-instance Config check.
 *
 * The plugin carries its own `@deepseek-ai/schemastery` (needed because a
 * `link:`ed package resolves from its real path, where the profile's
 * node_modules is not on the lookup chain). This script proves the two copies
 * interoperate the way DSH's settings pipeline actually uses them: the profile's
 * copy rehydrates the JSON the plugin's copy produced, and the volatile metadata
 * survives — including on the array element schema, which is what makes the
 * ordered model chain editable.
 *
 * Run from the profile directory so `@deepseek-ai/schemastery` resolves to the
 * profile's copy:
 *   cd <profile> && node <this file>
 */
import z from '@deepseek-ai/schemastery'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { register } from 'node:module'
import { protocolStubSource } from './protocol-stub.mjs'
register(
  'data:text/javascript,' + encodeURIComponent(
    `export function resolve(spec, ctx, next) {
        if (spec === '@deepseek-ai/dsh-typert-protocol') return { url: 'data:text/javascript,' + encodeURIComponent(${JSON.stringify(protocolStubSource)}), shortCircuit: true }
       return next(spec, ctx)
     }`,
  ),
  pathToFileURL('./'),
)

const mod = await import(pathToFileURL('E:/projects/compaction-model-router/index.js').href)
const Config = mod.Config

assert.equal(typeof Config.toJSON, 'function', 'Config must expose toJSON (settings.schema() checks for it)')

const json = Config.toJSON()
// What SettingsForms.plainSchema does: rebuild through the PROFILE's copy.
const back = new z(json)

assert.equal(back.type, 'object', 'rehydrated root must be an object schema')
assert.deepEqual(
  Object.keys(back.dict ?? {}),
  ['routes', 'modelQueue', 'thresholdRatio', 'headroomTokens', 'retainRatio'],
  'every feature of the row must survive',
)

// Each ordered list keeps its element schema, and a list that cannot be edited
// row-by-row would leave the settings page unable to reorder it.
for (const field of ['routes', 'modelQueue']) {
  const list = back.dict[field]
  assert.equal(list.meta.volatile, true, field + ' must stay volatile or the settings page cannot rewrite it')
  assert.equal(list.type, 'array', field + ' must remain an array schema')
  assert.ok(list.inner, field + ' element schema must survive the roundtrip')
  assert.deepEqual(Object.keys(list.inner.dict ?? {}), ['provider', 'model'], 'each row keeps provider+model')
}

// Numbers are edited live too: the Loader commits them without remounting.
for (const field of ['thresholdRatio', 'headroomTokens', 'retainRatio']) {
  assert.equal(back.dict[field].meta.volatile, true, field + ' must stay volatile')
  assert.equal(back.dict[field].type, 'number', field + ' must remain a number')
}

// An empty config parses to "follow the conversation" and to stock thresholds.
const parsed = new z(json)({})
assert.equal(typeof parsed.routes.get, 'function', 'routes parses to a live volatile reference')
assert.deepEqual(parsed.routes.get(), [], 'no models configured means follow the conversation')
assert.deepEqual(parsed.modelQueue.get(), [], 'no conversation queue configured means stock behaviour')
assert.equal(parsed.thresholdRatio.get(), undefined, 'an absent threshold keeps the DSH default')
assert.equal(parsed.headroomTokens.get(), undefined)
assert.equal(parsed.retainRatio.get(), undefined)

// A populated config round-trips with both models intact.
const filled = new z(json)({
  routes: [{ provider: 'a', model: '1' }, { provider: 'b', model: '2' }],
  modelQueue: [{ provider: 'c', model: '3' }],
  thresholdRatio: 0.6,
  headroomTokens: 4096,
  retainRatio: 0.1,
})
assert.equal(filled.routes.get().length, 2)
assert.equal(filled.routes.get()[1].provider, 'b')
assert.equal(filled.routes.get()[1].model, '2')
assert.deepEqual(filled.modelQueue.get(), [{ provider: 'c', model: '3' }], 'the queue and the chain are separate fields')
assert.equal(filled.thresholdRatio.get(), 0.6)
assert.equal(filled.headroomTokens.get(), 4096)
assert.equal(filled.retainRatio.get(), 0.1)

console.log('OK: cross-instance Config roundtrip, volatile lists, thresholds, defaults all verified')
