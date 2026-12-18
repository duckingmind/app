import { sortConversations } from './conversations.ts'
import type { CreativeAsset, CreativeMode } from './creative.ts'

export const MAX_MESSAGE_LENGTH = 24000
export const MAX_CHAT_ATTACHMENTS = 16
export const MAX_CREATIVE_REFERENCES = 4
export const DEFAULT_VOICE_PREVIEW = '你好，欢迎来到创作空间。'

type MessageRole = 'user' | 'assistant'
type MessageState = 'complete' | 'streaming' | 'error' | 'stopped'

export type ChatMessage = {
  id: string
  role: MessageRole
  content: string
  createdAt: string
  state: MessageState
  error?: string
  requestId?: string
  mode?: CreativeMode
  previewText?: string
  voiceId?: string
  media?: CreativeAsset[]
  taskId?: string
  idempotencyKey?: string
  attachmentNames?: string[]
  attachmentAssetIds?: string[]
  /** Ephemeral Responses input; signed URLs are stripped before persistence. */
  requestContent?: unknown
}

export type Conversation = {
  id: string
  title: string
  agentCreated?: true
  model?: string
  messages: ChatMessage[]
  createdAt: string
  updatedAt: string
  mode?: CreativeMode
}

export type DraftReference = {
  id: string
  file: File
  preview: string
  assetId?: string
  url?: string
  contentType?: string
  uploadState?: 'restoring' | 'uploading' | 'ready' | 'error'
  uploadError?: string
}
export type ConversationDraft = { input: string; references: DraftReference[]; previewText?: string }
type StoredDraftReference = { id: string; name: string; assetId: string; contentType?: string }
export type StoredConversationDraft = { input: string; references: StoredDraftReference[]; previewText?: string }
export function makeId(prefix = 'chat') {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

export function now() {
  return new Date().toISOString()
}

export function titleFor(content: string) {
  const title = content.replace(/\s+/g, ' ').trim()
  return title.length > 28 ? `${title.slice(0, 28)}...` : title || '新对话'
}

export function createConversation(model?: string, mode: CreativeMode = 'chat'): Conversation {
  const timestamp = now()
  return { id: makeId('conversation'), title: '新对话', model, mode, messages: [], createdAt: timestamp, updatedAt: timestamp }
}

function durableMediaURL(url: string, assetId?: string) {
  if (assetId || /^(data:|blob:)/i.test(url)) return ''
  return /[?&](?:signature|x-amz-signature|x-goog-signature|q-signature|token)=/i.test(url) ? '' : url
}

export function conversationSnapshot(value: Conversation[]) {
  return value.filter(item => item.messages.length || item.agentCreated).map((conversation) => ({
    ...conversation,
    messages: conversation.messages.map((message) => ({
      ...message,
      requestContent: undefined,
      attachmentNames: message.attachmentNames?.slice(0, !message.mode || message.mode === 'chat' ? MAX_CHAT_ATTACHMENTS : MAX_CREATIVE_REFERENCES),
      attachmentAssetIds: message.attachmentAssetIds?.slice(0, !message.mode || message.mode === 'chat' ? MAX_CHAT_ATTACHMENTS : MAX_CREATIVE_REFERENCES),
      // Base64 is useful for the immediate preview but can exceed the app's
      // per-value storage limit. Keep durable asset identities instead.
      media: message.media?.map((asset) => ({
        ...asset,
        // Signed delivery URLs expire; the stable platform asset ID is enough
        // to refresh them when this conversation is opened again.
        url: durableMediaURL(asset.url, asset.assetId),
      })),
    })),
  }))
}

function normalizeMessage(value: unknown): ChatMessage | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const role = record.role === 'user' || record.role === 'assistant' ? record.role : null
  const content = typeof record.content === 'string' ? record.content : ''
  const rawTaskId = typeof record.taskId === 'string' ? record.taskId : undefined
  const rawIdempotencyKey = typeof record.idempotencyKey === 'string' ? record.idempotencyKey : undefined
  const rawMode = record.mode === 'image' || record.mode === 'video' || record.mode === 'music' || record.mode === 'voice' || record.mode === 'chat' ? record.mode : undefined
  const media = Array.isArray(record.media) ? record.media.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return []
    const item = entry as Record<string, unknown>
    const type = item.type === 'image' || item.type === 'video' || item.type === 'audio' ? item.type : null
    if (!type) return []
    return [{
      id: typeof item.id === 'string' ? item.id : makeId('asset'),
      type,
      url: typeof item.url === 'string' ? durableMediaURL(item.url, typeof item.assetId === 'string' ? item.assetId : undefined) : '',
      assetId: typeof item.assetId === 'string' ? item.assetId : undefined,
      contentType: typeof item.contentType === 'string' ? item.contentType : undefined,
      name: typeof item.name === 'string' ? item.name : undefined,
    } satisfies CreativeAsset]
  }).slice(0, 12) : undefined
  if (!role || (!content && !record.error && record.state !== 'streaming' && !(Array.isArray(record.attachmentAssetIds) && record.attachmentAssetIds.length) && !media?.length && !rawTaskId && !rawIdempotencyKey)) return null
  const state = record.state === 'error' || record.state === 'stopped' || record.state === 'streaming' ? record.state : 'complete'
  const attachmentLimit = !rawMode || rawMode === 'chat' ? MAX_CHAT_ATTACHMENTS : MAX_CREATIVE_REFERENCES
  return {
    id: typeof record.id === 'string' && record.id ? record.id : makeId('message'),
    role,
    content,
    createdAt: typeof record.createdAt === 'string' ? record.createdAt : now(),
    state: state === 'streaming' && !rawTaskId && !rawIdempotencyKey ? 'stopped' : state,
    error: typeof record.error === 'string' ? record.error : undefined,
    requestId: typeof record.requestId === 'string' ? record.requestId : undefined,
    mode: rawMode,
    previewText: typeof record.previewText === 'string' ? record.previewText.slice(0, 500) : undefined,
    voiceId: typeof record.voiceId === 'string' ? record.voiceId.slice(0, 256) : undefined,
    media,
    taskId: rawTaskId,
    idempotencyKey: rawIdempotencyKey,
    attachmentNames: Array.isArray(record.attachmentNames) ? record.attachmentNames.filter((item): item is string => typeof item === 'string').slice(0, attachmentLimit) : undefined,
    attachmentAssetIds: Array.isArray(record.attachmentAssetIds) ? record.attachmentAssetIds.filter((item): item is string => typeof item === 'string' && Boolean(item.trim())).slice(0, attachmentLimit) : undefined,
  }
}

function normalizeConversation(value: unknown): Conversation | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const rawMessages = Array.isArray(record.messages) ? record.messages : []
  const messages = rawMessages.map(normalizeMessage).filter((item): item is ChatMessage => Boolean(item))
  return {
    id: typeof record.id === 'string' && record.id ? record.id : makeId('conversation'),
    ...(record.agentCreated === true ? { agentCreated: true as const } : {}),
    title: typeof record.title === 'string' && record.title ? record.title : titleFor(messages.find((item) => item.role === 'user')?.content || ''),
    model: typeof record.model === 'string' ? record.model : undefined,
    mode: record.mode === 'image' || record.mode === 'video' || record.mode === 'music' || record.mode === 'voice' || record.mode === 'chat' ? record.mode : 'chat',
    messages,
    createdAt: typeof record.createdAt === 'string' ? record.createdAt : now(),
    updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : now(),
  }
}

export function normalizeConversations(value: unknown) {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const normalized = value.map(normalizeConversation).filter((item): item is Conversation => {
    if (!item || seen.has(item.id)) return false
    seen.add(item.id)
    return true
  })
  return sortConversations(normalized)
}

export function normalizeStoredDrafts(value: unknown): Record<string, Record<CreativeMode, StoredConversationDraft>> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const result: Record<string, Record<CreativeMode, StoredConversationDraft>> = Object.create(null)
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    // Very early releases stored drafts by "conversationId:mode".
    const separator = key.lastIndexOf(':')
    const flat = separator > 0 && ('input' in raw || 'references' in raw)
    const id = flat ? key.slice(0, separator) : key
    const source = flat ? { [key.slice(separator + 1)]: raw } : raw
    const modeDrafts = result[id] || {} as Record<CreativeMode, StoredConversationDraft>
    for (const mode of ['chat', 'image', 'video', 'music', 'voice'] as CreativeMode[]) {
      const candidate = (source as Record<string, unknown>)[mode]
      if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) continue
      const record = candidate as Record<string, unknown>
      const references = Array.isArray(record.references)
        ? record.references.flatMap((reference) => {
          if (!reference || typeof reference !== 'object') return []
          const item = reference as Record<string, unknown>
          const assetId = typeof item.assetId === 'string' ? item.assetId.trim() : ''
          if (!assetId) return []
          return [{
            id: typeof item.id === 'string' && item.id ? item.id : makeId('reference'),
            name: typeof item.name === 'string' && item.name ? item.name : 'reference-image.png',
            assetId,
            ...(typeof item.contentType === 'string' && item.contentType ? { contentType: item.contentType } : {}),
          } satisfies StoredDraftReference]
        }).slice(0, mode === 'chat' ? MAX_CHAT_ATTACHMENTS : MAX_CREATIVE_REFERENCES)
        : []
      const input = typeof record.input === 'string' ? record.input.slice(0, MAX_MESSAGE_LENGTH) : ''
      const previewText = typeof record.previewText === 'string' ? record.previewText.slice(0, 500) : undefined
      if (!input && !references.length && !previewText) continue
      modeDrafts[mode] = { input, references, ...(previewText ? { previewText } : {}) }
    }
    if (Object.keys(modeDrafts).length) result[id] = modeDrafts
  }
  return result
}

export function storedDraftSnapshot(value: Record<string, ConversationDraft>): Record<string, Record<string, StoredConversationDraft>> {
  const snapshot: Record<string, Record<string, StoredConversationDraft>> = Object.create(null)
  for (const [key, draft] of Object.entries(value)) {
    const separator = key.lastIndexOf(':')
    if (separator <= 0) continue
    const conversationId = key.slice(0, separator)
    const mode = key.slice(separator + 1) as CreativeMode
    if (!['chat', 'image', 'video', 'music', 'voice'].includes(mode)) continue
    const references = draft.references
      .filter((reference): reference is DraftReference & { assetId: string } => Boolean(reference.assetId))
      .slice(0, mode === 'chat' ? MAX_CHAT_ATTACHMENTS : MAX_CREATIVE_REFERENCES)
      .map((reference) => ({
        id: reference.id,
        name: reference.file.name || 'reference-image.png',
        assetId: reference.assetId,
        ...(reference.contentType ? { contentType: reference.contentType } : {}),
      }))
    if (!draft.input.trim() && !references.length && (!draft.previewText?.trim() || draft.previewText === DEFAULT_VOICE_PREVIEW)) continue
    if (!snapshot[conversationId]) snapshot[conversationId] = {}
    snapshot[conversationId][mode] = { input: draft.input.slice(0, MAX_MESSAGE_LENGTH), references, ...(draft.previewText ? { previewText: draft.previewText.slice(0, 500) } : {}) }
  }
  return snapshot
}

// A draft-only conversation lives in the draft snapshot until its first send.
// Reconstruct it even if writing the independent history snapshot failed.
export function restoreDraftConversations(history: Conversation[], drafts: ReturnType<typeof normalizeStoredDrafts>) {
  const existing = new Set(history.map(item => item.id))
  const recovered = Object.entries(drafts).flatMap(([id, modes]) => {
    if (existing.has(id)) return []
    const mode = Object.keys(modes)[0] as CreativeMode
    return [{ ...createConversation(undefined, mode), id, title: titleFor(modes[mode].input) }]
  })
  return [...recovered.reverse(), ...history]
}
