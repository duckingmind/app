import assert from 'node:assert/strict'
import test from 'node:test'
import { createLocalChatPersistence, type LegacyChatStorage } from '../src/chatPersistence.ts'

function memoryStorage(): Storage & { values: Map<string, string> } {
  const values = new Map<string, string>()
  return {
    values,
    get length() { return values.size },
    clear() { values.clear() },
    getItem(key) { return values.get(key) ?? null },
    key(index) { return [...values.keys()][index] ?? null },
    removeItem(key) { values.delete(key) },
    setItem(key, value) { values.set(key, String(value)) },
  }
}

function persistence(storage: Storage, accountScope: string, legacyStorage: LegacyChatStorage = {
  getEntry: async () => null,
  delete: async () => ({ success: true }),
}) {
  return createLocalChatPersistence({
    storage,
    legacyStorage,
    appId: 'chat',
    accountScope,
    conversationsKey: 'chat:conversations',
    draftsKey: 'chat:drafts',
  })
}

test('chat history and drafts are stored locally and isolated by platform account', async () => {
  const storage = memoryStorage()
  const firstAccount = persistence(storage, 'account-one')
  const secondAccount = persistence(storage, 'account-two')
  const conversations = [{ id: 'conversation-1', messages: [{ role: 'user', content: '本地记录' }] }]
  const drafts = { 'conversation-1:chat': { input: '草稿', references: [] } }

  assert.equal(firstAccount.saveConversations(conversations), true)
  assert.equal(firstAccount.saveDrafts(drafts), true)
  assert.deepEqual(await firstAccount.load(), { conversations, drafts })
  assert.deepEqual(await secondAccount.load(), { conversations: null, drafts: null })
  assert.ok([...storage.values.keys()].some((key) => key.includes('account-one')))
  assert.ok(![...storage.values.keys()].some((key) => key.includes('account-two:chat:conversations')))
})

test('legacy item records migrate locally and are deleted with their expected revision', async () => {
  const storage = memoryStorage()
  const legacyConversations = [{ id: 'old-conversation', messages: [{ role: 'user', content: '迁移内容' }] }]
  const legacyDrafts = { 'old-conversation:chat': { input: '旧草稿', references: [] } }
  const deleted: Array<{ key: string; expectedRevision?: number }> = []
  const legacyStorage = {
    getEntry: async (key: string) => key === 'chat:conversations'
      ? { value: legacyConversations, revision: 3 }
      : { value: legacyDrafts, revision: 7 },
    delete: async (key: string, options?: { expectedRevision?: number }) => {
      deleted.push({ key, expectedRevision: options?.expectedRevision })
      return { success: true }
    },
  }
  const local = persistence(storage, 'account-one', legacyStorage)

  assert.deepEqual(await local.load(), { conversations: legacyConversations, drafts: legacyDrafts })
  assert.deepEqual(deleted, [
    { key: 'chat:conversations', expectedRevision: 3 },
    { key: 'chat:drafts', expectedRevision: 7 },
  ])
  assert.deepEqual(await local.load(), { conversations: legacyConversations, drafts: legacyDrafts })
  assert.equal(deleted.length, 2)
})

test('offline startup followed by a local conversation keeps both histories and migrates each key once', async () => {
  const storage = memoryStorage()
  const old = { id: 'old', messages: [{ role: 'user', content: '旧记录' }] }
  const current = { id: 'current', messages: [] }
  let offline = true
  const reads: string[] = [], deleted: string[] = []
  const local = persistence(storage, 'account-one', {
    getEntry: async key => {
      reads.push(key)
      if (key === 'chat:drafts') return null
      if (offline) throw new Error('offline')
      return { value: [old], revision: 5 }
    },
    delete: async key => { deleted.push(key); return { success: true } },
  })
  await local.load()
  local.saveConversations([current])
  offline = false
  assert.deepEqual((await local.load()).conversations, [current, old])
  assert.deepEqual(deleted, ['chat:conversations'])
  assert.deepEqual(reads, ['chat:conversations', 'chat:drafts', 'chat:conversations'])
})

test('conflicting IDs and drafts keep the remote original while importing other IDs and modes', async () => {
  const storage = memoryStorage()
  const current = { id: 'a', messages: [{ role: 'user', content: '新' }] }
  const other = { id: 'b', messages: [] }
  const deleted: string[] = []
  const local = persistence(storage, 'account-one', {
    getEntry: async key => ({ revision: 7, value: key === 'chat:conversations'
      ? [{ id: 'a', messages: [] }, other]
      : { a: { chat: { input: 'old' }, video: { input: 'video' } } } }),
    delete: async key => { deleted.push(key) },
  })
  local.saveConversations([current])
  local.saveDrafts({ a: { chat: { input: 'new' } } })
  const result = await local.load()
  assert.deepEqual(result.conversations, [current, other])
  assert.deepEqual(result.drafts, { a: { chat: { input: 'new' }, video: { input: 'video' } } })
  assert.deepEqual(await local.load(), result)
  assert.deepEqual(deleted, [])
})

for (const failure of ['quota', 'lost write', 'corrupted JSON']) {
  test(`migration preserves the legacy copy on ${failure}`, async () => {
    const storage = memoryStorage()
    const key = 'proxy-app:chat:local:account-one:chat:conversations'
    const original = storage.setItem.bind(storage)
    if (failure === 'corrupted JSON') storage.setItem(key, '{broken')
    else storage.setItem = (name, value) => {
      if (name !== key) return original(name, value)
      if (failure === 'quota') throw new Error('full')
    }
    const deleted: string[] = []
    const local = persistence(storage, 'account-one', {
      getEntry: async name => name === 'chat:conversations' ? { value: [{ id: 'a', messages: [] }], revision: 1 } : null,
      delete: async name => { deleted.push(name) },
    })
    await local.load()
    assert.deepEqual(deleted, [])
    if (failure === 'corrupted JSON') {
      assert.equal(local.saveConversations([]), false)
      assert.equal(storage.getItem(key), '{broken')
    }
  })
}

test('a revision conflict retries against the new revision without duplicating copied records', async () => {
  const storage = memoryStorage()
  const revisions: number[] = []
  const a = { id: 'a', messages: [] }, b = { id: 'b', messages: [] }
  const local = persistence(storage, 'account-one', {
    getEntry: async key => key === 'chat:drafts' ? null : revisions.length ? { value: [a, b], revision: 2 } : { value: [a], revision: 1 },
    delete: async (_key, options) => {
      revisions.push(options!.expectedRevision!)
      return { success: revisions.length > 1 }
    },
  })
  assert.deepEqual((await local.load()).conversations, [a])
  assert.deepEqual((await local.load()).conversations, [a, b])
  await local.load()
  assert.deepEqual(revisions, [1, 2])
})

test('simultaneous startup effects share the same legacy migration reads', async () => {
  const storage = memoryStorage()
  const readKeys: string[] = []
  const deletedKeys: string[] = []
  const legacyStorage = {
    getEntry: async (key: string) => {
      readKeys.push(key)
      await new Promise((resolve) => setTimeout(resolve, 5))
      return { value: null, revision: 1 }
    },
    delete: async (key: string) => {
      deletedKeys.push(key)
      return { success: true }
    },
  }
  const firstMount = persistence(storage, 'account-one', legacyStorage)
  const strictModeMount = persistence(storage, 'account-one', legacyStorage)

  await Promise.all([firstMount.load(), strictModeMount.load()])
  assert.deepEqual(readKeys.sort(), ['chat:conversations', 'chat:drafts'])
  assert.deepEqual(deletedKeys, [])
})

test('a stale tab preserves newer history without blocking independent draft saves', async () => {
  const storage = memoryStorage()
  const first = persistence(storage, 'same')
  const second = persistence(storage, 'same')
  await Promise.all([first.load(), second.load()])
  const newest = [{ id: 'updated', messages: [{ role: 'user', content: '新内容' }] }]
  assert.equal(second.saveConversations(newest), true)
  assert.equal(first.saveConversations([]), false)
  assert.equal(first.readOnlyReason('chat:conversations'), 'changed')
  assert.equal(first.saveDrafts({ draft: { chat: { input: '仍可保存' } } }), true)
  assert.deepEqual(await persistence(storage, 'same').load(), {
    conversations: newest, drafts: { draft: { chat: { input: '仍可保存' } } },
  })
})

test('unknown snapshot formats stay intact, readable portions can still be displayed', async () => {
  const storage = memoryStorage()
  const key = 'proxy-app:chat:local:one:chat:conversations'
  const history = [{ id: 'ok', messages: [] }, { id: 'legacy', messages: [{ role: 'unknown' }] }]
  storage.setItem(key, JSON.stringify(history))
  const local = persistence(storage, 'one')
  assert.deepEqual((await local.load()).conversations, history)
  assert.equal(local.readOnlyReason('chat:conversations'), 'unreadable')
  assert.equal(local.saveConversations([]), false)
  assert.equal(storage.getItem(key), JSON.stringify(history))
  assert.equal(local.saveDrafts({}), true)
})

test('malformed legacy records are never acknowledged or deleted', async () => {
  const storage = memoryStorage()
  const deleted: string[] = []
  const local = persistence(storage, 'one', {
    getEntry: async key => ({ revision: 1, value: key === 'chat:conversations'
      ? [{ id: 'old', messages: [null] }] : { old: { draftV2: { input: 'text' } } } }),
    delete: async key => { deleted.push(key) },
  })
  assert.deepEqual(await local.load(), { conversations: null, drafts: null })
  assert.deepEqual(deleted, [])
  assert.equal(storage.length, 0)
})

test('flat and grouped drafts with the same conversation and mode do not overwrite each other', async () => {
  const storage = memoryStorage()
  const deleted: string[] = []
  const local = persistence(storage, 'one', {
    getEntry: async key => key === 'chat:drafts'
      ? { revision: 1, value: { 'a:chat': { input: '旧文字' }, 'a:music': { input: '音乐' } } } : null,
    delete: async key => { deleted.push(key) },
  })
  local.saveDrafts({ a: { chat: { input: '编辑过的文字' } } })
  assert.deepEqual((await local.load()).drafts, { a: { chat: { input: '编辑过的文字' }, music: { input: '音乐' } } })
  assert.deepEqual(deleted, [])
})

test('overlapping message IDs restore a trimmed beginning without discarding newer replies', async () => {
  const storage = memoryStorage()
  const deleted: string[] = []
  const message = (id: string) => ({ id, role: 'user', content: id })
  const thread = (...ids: string[]) => ({ id: 'shared', messages: ids.map(message) })
  const local = persistence(storage, 'one', {
    getEntry: async key => key === 'chat:conversations' ? { revision: 2, value: [thread('first', 'middle')] } : null,
    delete: async key => { deleted.push(key) },
  })
  local.saveConversations([thread('middle', 'last')])
  assert.deepEqual((await local.load()).conversations, [thread('first', 'middle', 'last')])
  assert.deepEqual(deleted, ['chat:conversations'])
})

test('an edited message with the same ID keeps both originals and does not splice the wrong reply', async () => {
  const storage = memoryStorage()
  const original = [{ id: 'shared', messages: [{ id: 'start', role: 'user', content: '原始文字' }, { id: 'answer', role: 'assistant', content: '原始回复' }] }]
  const current = [{ id: 'shared', messages: [{ id: 'start', role: 'user', content: '重新编辑' }] }]
  const local = persistence(storage, 'one', {
    getEntry: async key => key === 'chat:conversations' ? { revision: 2, value: original } : null,
    delete: async () => assert.fail('conflicting history should remain available'),
  })
  local.saveConversations(current)
  assert.deepEqual((await local.load()).conversations, current)
  assert.equal(storage.getItem('proxy-app:chat:local:one:chat:migrated-to-local-v1:chat:conversations'), null)
})

test('a stalled legacy read cannot block startup or replace newer content when it returns', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const storage = memoryStorage()
  const late = Promise.withResolvers<{ value: unknown; revision: number }>()
  const deleted: string[] = []
  const local = persistence(storage, 'one', {
    getEntry: async key => key === 'chat:conversations' ? late.promise : null,
    delete: async key => { deleted.push(key) },
  })
  const startup = local.load()
  await Promise.resolve()
  t.mock.timers.tick(3001)
  assert.deepEqual(await startup, { conversations: null, drafts: null })
  const current = [{ id: 'local', messages: [] }]
  assert.equal(local.saveConversations(current), true)
  late.resolve({ value: [{ id: 'old', messages: [] }], revision: 10 })
  await late.promise
  assert.deepEqual(deleted, [])
  assert.deepEqual(JSON.parse(storage.getItem('proxy-app:chat:local:one:chat:conversations')!), current)
  assert.deepEqual((await local.load()).conversations, [...current, { id: 'old', messages: [] }])
  assert.deepEqual(deleted, ['chat:conversations'])
})
