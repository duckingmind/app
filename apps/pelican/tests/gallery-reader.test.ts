import assert from 'node:assert/strict'
import test from 'node:test'
import { createGalleryReader, GALLERY_PAGE_SIZE, GALLERY_PREFIX, RECENT_PREFIX } from '../src/gallery-storage.ts'

function fixture(count: number, indexed = 0) {
  const times = new Map<string, string>()
  const index: string[] = []
  for (let i = 0; i < count; i++) {
    const id = 'task-' + String(i).padStart(4, '0')
    const timestamp = Date.UTC(2026, 1, 1, 0, i)
    times.set(GALLERY_PREFIX + id, new Date(timestamp).toISOString())
    if (i >= count - indexed) index.push(RECENT_PREFIX + (9_999_999_999_999 - timestamp) + '/' + id)
  }
  const lists: string[] = []
  const batches: string[][] = []
  const storage = {
    async list({ prefix, cursor, limit }: { prefix: string; cursor?: string; limit: number }) {
      lists.push(prefix)
      const keys = (prefix === GALLERY_PREFIX ? [...times.keys()] : index).sort()
      const start = Number(cursor || 0)
      return { keys: keys.slice(start, start + limit), nextCursor: start + limit < keys.length ? String(start + limit) : undefined }
    },
    async getEntries(keys: string[]) {
      batches.push(keys)
      return Object.fromEntries(keys.map(key => [key, { author: { id: 'owner', name: 'Gateway' }, value: {
        id: key.slice(GALLERY_PREFIX.length), generatedAt: times.get(key), model: 'test',
        userId: 'ignored', userName: 'Unverified', raw: 'x', html: '<svg/>',
      } }]))
    },
  }
  return { storage, lists, batches }
}

test('235 indexed results read only the newest page of HTML and trust shared storage author metadata', async () => {
  const { storage, lists, batches } = fixture(235, 235)
  const reader = createGalleryReader(storage)
  const first = await reader.read(0)
  assert.deepEqual(lists, [RECENT_PREFIX])
  assert.equal(batches.length, 1)
  assert.equal(batches[0].length, GALLERY_PAGE_SIZE)
  assert.equal(first?.items[0].id, 'task-0234')
  assert.equal(first.items[0].userName, 'Gateway')
  assert.equal(first.items[0].userId, 'owner')
  assert.equal(first.hasMore, true)
  const second = await reader.read(1)
  assert.equal(second?.items[0].id, 'task-0225')
  assert.equal(lists.length, 1)
  assert.equal(batches[1].length, GALLERY_PAGE_SIZE)
})

test('legacy records remain reachable across pages without claiming that opaque IDs sort by time', async () => {
  for (const indexed of [0, 5, 105, 235]) {
    const { storage, lists, batches } = fixture(235, indexed)
    const reader = createGalleryReader(storage)
    const ids: string[] = []
    for (let page = 0; page < 30; page++) {
      const result = await reader.read(page)
      assert.ok(result)
      ids.push(...result.items.map(item => item.id))
      if (page === 0) {
        assert.ok(lists.length <= 2)
        assert.equal(batches[0].length, GALLERY_PAGE_SIZE)
      }
      if (!result.hasMore) break
    }
    assert.equal(ids.length, 235)
    assert.equal(new Set(ids).size, 235)
    assert.ok(batches.every(batch => batch.length <= GALLERY_PAGE_SIZE))
    assert.equal((await reader.read(0))?.items.length, GALLERY_PAGE_SIZE)
  }
})

test('a transient batch failure retries the same keys, and disposing a session stops subsequent work', async () => {
  const { storage, batches } = fixture(27, 27)
  const read = storage.getEntries
  let fail = true
  storage.getEntries = async keys => {
    const result = await read(keys)
    if (fail) throw new Error('network offline')
    return result
  }
  const reader = createGalleryReader(storage)
  await assert.rejects(reader.read(0), /offline/)
  fail = false
  await reader.read(0)
  assert.deepEqual(batches[0], batches[1])
  reader.dispose()
  assert.equal(await reader.read(1), null)
  assert.equal(batches.length, 2)
})

test('a just-saved result reserves one slot even before indexing without skipping the ninth older item', async () => {
  for (const id of ['task-0017', 'not-indexed-yet']) {
    const { storage, batches } = fixture(18, 18)
    const item = { id, generatedAt: '2026-03-01T00:00:00Z', userName: 'Tester', model: 'latest', raw: '', html: '<svg/>' }
    const reader = createGalleryReader(storage, item)
    const first = await reader.read(0)
    const second = await reader.read(1)
    const last = await reader.read(2)
    assert.equal(first?.items.length, GALLERY_PAGE_SIZE)
    assert.equal(first.items[0], item)
    assert.equal(batches[0].length, GALLERY_PAGE_SIZE - 1)
    assert.equal(second?.items.length, GALLERY_PAGE_SIZE)
    assert.equal(second.hasMore, id === 'not-indexed-yet')
    const all = [...first.items, ...second.items, ...(last?.items ?? [])]
    assert.equal(all.length, id === 'not-indexed-yet' ? 19 : 18)
    assert.equal(new Set(all.map(value => value.id)).size, all.length)
  }
})
