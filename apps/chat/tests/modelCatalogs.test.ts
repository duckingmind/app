import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { createModelCatalogLoader, initialCatalogs } from '../src/modelCatalogs.ts'

test('slow audio does not block text and the failed image directory retries independently', async () => {
  const catalogs = initialCatalogs()
  const paths: string[] = []
  const voice = Promise.withResolvers<unknown>()
  const loader = createModelCatalogLoader(async path => {
    paths.push(path)
    if (path === '/voice-design/models') return voice.promise
    if (path === '/images/models') {
      if (paths.filter(item => item === path).length === 1) throw new Error('unavailable')
      return [{ id: 'image', type: 'image' }]
    }
    return path === '/models' ? [{ id: 'model', type: 'text' }] : []
  }, (mode, state) => { catalogs[mode] = state })
  loader.start()
  await nextTurn()
  assert.equal(catalogs.chat.status, 'ready')
  assert.equal(catalogs.image.status, 'error')
  assert.equal(catalogs.music.status, 'empty')
  assert.equal(catalogs.voice.status, 'loading')
  await Promise.all([loader.load('image'), loader.load('image')])
  assert.equal(catalogs.image.status, 'ready')
  assert.equal(paths.length, 6)
  assert.equal(paths.at(-1), '/images/models')
  voice.resolve([])
  await nextTurn()
  assert.equal(catalogs.voice.status, 'empty')
})

test('discard responses from a previous account, even on a later failed request', async () => {
  const request = Promise.withResolvers<unknown>()
  const states: string[] = []
  const loader = createModelCatalogLoader(() => request.promise, (_, state) => states.push(state.status))
  const pending = loader.load('chat')
  loader.dispose()
  request.reject(new Error('old scope'))
  await pending
  await loader.load('chat')
  assert.deepEqual(states, ['loading'])
})
