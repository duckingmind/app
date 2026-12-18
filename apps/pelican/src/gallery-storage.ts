export const MAX_GALLERY_ITEMS = 60
export const MAX_RAW_STORAGE = 105_000
export const MAX_HTML_STORAGE = 125_000

export type GalleryItem = {
  id: string
  userId?: string
  userName: string
  model: string
  modelId?: string
  reasoningEffort?: string
  generatedAt: string
  requestId?: string
  raw: string
  html: string
}

function validGalleryItem(value: unknown): value is GalleryItem {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const item = value as Record<string, unknown>
  return typeof item.id === 'string' && typeof item.userName === 'string' && typeof item.model === 'string'
    && typeof item.generatedAt === 'string' && typeof item.raw === 'string' && typeof item.html === 'string'
}

export function fitGalleryItem(item: GalleryItem): GalleryItem {
  return { ...item, raw: item.raw.slice(0, MAX_RAW_STORAGE), html: item.html.slice(0, MAX_HTML_STORAGE) }
}

/** De-duplicates by result id and keeps the newest bounded gallery view. */
export function mergeGalleryItems(...groups: readonly GalleryItem[][]): GalleryItem[] {
  const byId = new Map<string, GalleryItem>()
  for (const group of groups) {
    for (const item of group) {
      if (!validGalleryItem(item) || byId.has(item.id)) continue
      byId.set(item.id, item)
    }
  }
  return [...byId.values()]
    .sort((a, b) => b.generatedAt.localeCompare(a.generatedAt))
    .slice(0, MAX_GALLERY_ITEMS)
}

export const GALLERY_PREFIX = 'pelican/results/'
export const RECENT_PREFIX = 'pelican/recent/'
export const GALLERY_PAGE_SIZE = 9

type GalleryEntry = { value: unknown; author?: { id?: string; name?: string | null } | null }
type GalleryStorage = {
  list(options: { prefix: string; cursor?: string; limit: number }): Promise<{ keys: string[]; nextCursor?: string }>
  getEntries(keys: string[]): Promise<Record<string, GalleryEntry | null>>
}

export function galleryItemFromEntry(entry: GalleryEntry | null): GalleryItem | null {
  if (!entry || !entry.value || typeof entry.value !== 'object') return null
  // Shared storage owns author identity, regardless of fields in a saved value.
  const name = entry.author?.name
  const item = {
    ...entry.value,
    userName: !name || name === '当前用户' || name === '未获取到用户' ? '未知用户' : name,
    userId: entry.author?.id,
  }
  return validGalleryItem(item) ? item : null
}

/**
 * New results have a reverse-time index. Older versions only wrote opaque
 * task IDs, so browse those separately in key order and sort each page by
 * generation time. Cache keys, never whole HTML pages, for back navigation.
 */
export function createGalleryReader(storage: GalleryStorage, justSaved?: GalleryItem | null) {
  // The task can finish before its index entry is visible. Reserve one slot
  // for the confirmed result so no item is dropped at the page boundary.
  const firstKey = justSaved ? GALLERY_PREFIX + justSaved.id : undefined
  const keys: string[] = firstKey ? [firstKey] : []
  const seen = new Set<string>(justSaved ? [justSaved.id] : [])
  let prefix = RECENT_PREFIX
  let cursor: string | undefined
  let finished = false
  let disposed = false

  async function read(page: number) {
    const start = page * GALLERY_PAGE_SIZE
    const end = start + GALLERY_PAGE_SIZE
    while (!disposed && !finished && keys.length <= end) {
      const result = await storage.list({ prefix, limit: 100, ...(cursor ? { cursor } : {}) })
      if (disposed) return null
      for (const key of result.keys) {
        if (!key.startsWith(prefix)) continue
        const suffix = key.slice(prefix.length)
        const id = prefix === RECENT_PREFIX ? /^\d{13}\/([^/]+)$/.exec(suffix)?.[1] : suffix
        if (!id || seen.has(id)) continue
        seen.add(id)
        keys.push(GALLERY_PREFIX + id)
      }
      if (result.nextCursor && result.nextCursor !== cursor) cursor = result.nextCursor
      else if (prefix === RECENT_PREFIX) {
        prefix = GALLERY_PREFIX
        cursor = undefined
      } else finished = true
    }
    if (disposed) return null
    const selected = keys.slice(start, end)
    const missing = selected.filter(key => key !== firstKey)
    const entries = missing.length ? await storage.getEntries(missing) : {}
    if (disposed) return null
    const items = selected.flatMap(key => {
      if (key === firstKey && justSaved) return [justSaved]
      const item = galleryItemFromEntry(entries[key])
      return item && GALLERY_PREFIX + item.id === key ? [item] : []
    })
    return { items: mergeGalleryItems(items), hasMore: keys.length > end }
  }

  return { read, dispose() { disposed = true } }
}
