import { singleFlight } from './singleFlight.ts'

type LegacyStorageEntry = { value: unknown | null; revision: number }

export type LegacyChatStorage = {
  getEntry(key: string): Promise<LegacyStorageEntry | null>
  delete(key: string, options?: { expectedRevision?: number }): Promise<unknown>
}

export type LocalChatState = { conversations: unknown; drafts: unknown }

function readJson(storage: Storage, key: string): unknown {
  const serialized = storage.getItem(key)
  return serialized === null ? null : JSON.parse(serialized)
}

function writeJson(storage: Storage, key: string, value: unknown, verify = false) {
  try {
    const serialized = JSON.stringify(value)
    storage.setItem(key, serialized)
    return !verify || storage.getItem(key) === serialized
  } catch {
    return false
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === 'object' && !Array.isArray(value))

const modes = new Set(['chat', 'image', 'video', 'music', 'voice'])

function validDraft(value: unknown) {
  return isRecord(value)
    && ('input' in value || 'references' in value || 'previewText' in value)
    && (value.input === undefined || typeof value.input === 'string')
    && (value.previewText === undefined || typeof value.previewText === 'string')
    && (value.references === undefined || (Array.isArray(value.references)
      && value.references.every(ref => isRecord(ref) && typeof ref.assetId === 'string' && ref.assetId.trim())))
}

// The first release used "conversationId:mode" keys. Compare by actual
// conversation and mode so a flat legacy draft cannot shadow a newer draft.
function groupDrafts(value: unknown) {
  if (!isRecord(value)) return null
  const groups = new Map<string, Map<string, unknown>>()
  for (const [key, entry] of Object.entries(value)) {
    if (!key || !isRecord(entry)) return null
    const separator = key.lastIndexOf(':')
    const flat = separator > 0 && validDraft(entry)
    const id = flat ? key.slice(0, separator) : key
    const group = groups.get(id) ?? new Map<string, unknown>()
    const drafts = flat ? { [key.slice(separator + 1)]: entry } : entry
    for (const [mode, draft] of Object.entries(drafts)) {
      if (!modes.has(mode) || !validDraft(draft) || group.has(mode)) return null
      group.set(mode, draft)
    }
    groups.set(id, group)
  }
  return groups
}

function validSnapshot(value: unknown, conversations: boolean) {
  if (!conversations) return groupDrafts(value) !== null
  const ids = new Set<string>()
  return Array.isArray(value) && value.every(item => {
    if (!isRecord(item) || typeof item.id !== 'string' || !item.id || ids.has(item.id)) return false
    ids.add(item.id)
    return Array.isArray(item.messages) && item.messages.every(message =>
      isRecord(message) && (message.role === 'user' || message.role === 'assistant')
        && (message.content === undefined || typeof message.content === 'string'))
  })
}

// Older versions discarded the beginning of long threads. Join only sequences
// whose common IDs line up and whose overlapping messages are identical.
// A divergent edit or two unrelated threads must retain separate originals.
function joinHistory(local: Record<string, unknown>, legacy: Record<string, unknown>) {
  const left = local.messages, right = legacy.messages
  if (!Array.isArray(left) || !Array.isArray(right) || !right.length) return null
  const hasUniqueIds = (items: Record<string, unknown>[]) =>
    items.every(item => typeof item.id === 'string' && item.id) && new Set(items.map(item => item.id)).size === items.length
  if (!hasUniqueIds(left) || !hasUniqueIds(right)) return null
  let start = 0
  if (left.length) {
    start = left.findIndex(item => item.id === right[0].id)
    if (start < 0) {
      const offset = right.findIndex(item => item.id === left[0].id)
      if (offset < 0) return null
      start = -offset
    }
  }
  const messages = [...left]
  for (let i = Math.max(0, -start); i < right.length; i++) {
    const current = messages[start + i]
    if (!current) messages.push(right[i])
    else if (JSON.stringify(current) !== JSON.stringify(right[i])) return null
  }
  if (start < 0) messages.unshift(...right.slice(0, -start))
  if (!hasUniqueIds(messages)) return null
  const metadataConflict = Object.keys(legacy).some(key =>
    key !== 'messages' && key in local && JSON.stringify(local[key]) !== JSON.stringify(legacy[key]))
  return { value: { ...legacy, ...local, messages }, metadataConflict }
}

async function legacyRequest<T>(request: Promise<T>) {
  // Cloud storage is only used for the upgrade. A stalled request must not
  // hold the whole local workspace open indefinitely, or write after startup.
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([request, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Legacy chat storage timed out')), 3000)
    })])
  } finally {
    clearTimeout(timer)
  }
}

// Merge independent entries. An ID collision with different content needs both
// copies to survive, even if other entries in the same snapshot can be imported.
function mergeLegacy(local: unknown, legacy: unknown, conversations: boolean) {
  if (!validSnapshot(legacy, conversations)) return null
  if (local === null) return { value: legacy, conflict: false }
  let conflict = false
  if (conversations) {
    if (!Array.isArray(legacy) || !Array.isArray(local)) return null
    const merged: Record<string, unknown>[] = [...local]
    const byId = new Map(merged.map((item, index) => [item.id, index]))
    for (const item of legacy) {
      const index = byId.get(item.id)
      if (index === undefined) {
        merged.push(item)
      } else if (JSON.stringify(merged[index]) !== JSON.stringify(item)) {
        const joined = joinHistory(merged[index], item)
        if (joined) merged[index] = joined.value
        if (!joined || joined.metadataConflict) conflict = true
      }
    }
    return { value: merged, conflict }
  }
  const merged = groupDrafts(local)
  const incoming = groupDrafts(legacy)
  if (!merged || !incoming) return null
  for (const [id, drafts] of incoming) {
    const group = merged.get(id) ?? new Map<string, unknown>()
    for (const [mode, draft] of drafts) {
      if (!group.has(mode)) group.set(mode, draft)
      else if (JSON.stringify(group.get(mode)) !== JSON.stringify(draft)) conflict = true
    }
    merged.set(id, group)
  }
  return { value: Object.fromEntries([...merged].map(([id, group]) => [id, Object.fromEntries(group)])), conflict }
}

export function createLocalChatPersistence({
  storage, legacyStorage, appId, accountScope, conversationsKey, draftsKey,
}: {
  storage: Storage | null
  legacyStorage: LegacyChatStorage
  appId: string
  accountScope: string
  conversationsKey: string
  draftsKey: string
}) {
  const prefix = `proxy-app:${appId}:local:${encodeURIComponent(accountScope)}`
  const localKey = (key: string) => `${prefix}:${key}`
  const migrationKey = localKey('chat:migrated-to-local-v1')
  const blocked = new Map<string, 'unreadable' | 'changed'>()
  const lastRead = new Map<string, string | null>()

  function read(key: string) {
    try {
      if (!storage) {
        blocked.set(key, 'unreadable')
        return null
      }
      const serialized = storage.getItem(localKey(key))
      lastRead.set(key, serialized)
      if (serialized === null) return null
      const value: unknown = JSON.parse(serialized)
      if (!validSnapshot(value, key === conversationsKey)) blocked.set(key, 'unreadable')
      return value
    } catch {
      // Never overwrite unreadable local data with an automatically created chat.
      blocked.set(key, 'unreadable')
      return null
    }
  }

  function save(key: string, value: unknown) {
    if (!storage || blocked.has(key)) return false
    try {
      // A stale tab must not silently replace a more recent local snapshot.
      if (lastRead.has(key) && storage.getItem(localKey(key)) !== lastRead.get(key)) {
        blocked.set(key, 'changed')
        return false
      }
      const serialized = JSON.stringify(value)
      if (lastRead.get(key) !== serialized) storage.setItem(localKey(key), serialized)
      lastRead.set(key, serialized)
      return true
    } catch {
      return false
    }
  }

  async function migrate(key: string) {
    if (!storage) return
    const marker = `${migrationKey}:${key}`
    try {
      if (readJson(storage, migrationKey) === 'done' || readJson(storage, marker) === 'done') return
      const entry = await legacyRequest(legacyStorage.getEntry(key))
      if (entry && entry.value !== null) {
        const current = read(key)
        if (blocked.has(key) || !Number.isSafeInteger(entry.revision)) return
        const merged = mergeLegacy(current, entry.value, key === conversationsKey)
        if (!merged || !writeJson(storage, localKey(key), merged.value, true) || merged.conflict) return
        const result = await legacyRequest(legacyStorage.delete(key, { expectedRevision: entry.revision }))
        if (isRecord(result) && result.success === false) return
      }
      writeJson(storage, marker, 'done')
    } catch {
      // A failed read, full disk or changed revision leaves this key retryable.
    }
  }

  return {
    readOnlyReason: (key: string) => blocked.get(key),
    saveConversations: (value: unknown) => save(conversationsKey, value),
    saveDrafts: (value: unknown) => save(draftsKey, value),
    async load(): Promise<LocalChatState> {
      await singleFlight(`chat-history-migration:${prefix}`, () => Promise.all([migrate(conversationsKey), migrate(draftsKey)]))
      return { conversations: read(conversationsKey), drafts: read(draftsKey) }
    },
  }
}
