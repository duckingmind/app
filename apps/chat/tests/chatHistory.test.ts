import assert from 'node:assert/strict'
import test from 'node:test'
import {
  conversationSnapshot, createConversation, DEFAULT_VOICE_PREVIEW, MAX_MESSAGE_LENGTH, normalizeConversations,
  normalizeStoredDrafts, restoreDraftConversations, storedDraftSnapshot, type ChatMessage, type ConversationDraft,
} from '../src/chatHistory.ts'

const message = (content: string): ChatMessage => ({
  id: 'm', role: 'user', createdAt: '2026-10-03T00:00:00Z', state: 'complete', content, mode: 'chat',
})

test('switching modes does not evict any of 20 chats, even when a task or an Agent chat is retained', () => {
  const previous = Array.from({ length: 20 }, (_, i) => ({ ...createConversation(), id: String(i), messages: [message(String(i))] }))
  const pending = { ...createConversation('model', 'video'), messages: [{ ...message(''), role: 'assistant' as const, state: 'streaming' as const, mode: 'video' as const, taskId: 'pending' }] }
  const agent = { ...createConversation(), agentCreated: true as const }
  const snapshot = conversationSnapshot([createConversation('image', 'image'), pending, agent, ...previous])
  assert.equal(snapshot.length, 22)
  const restored = normalizeConversations(JSON.parse(JSON.stringify(snapshot)))
  assert.equal(restored.length, 22)
  assert.ok(restored.some(c => c.id === agent.id && c.agentCreated))
  assert.ok(restored.some(c => c.messages[0]?.taskId === 'pending'))
  for (const original of previous) assert.ok(restored.some(c => c.id === original.id))
})

test('full inputs, long replies and earlier messages survive a history over one million characters', () => {
  const chat = createConversation()
  const longInput = '字'.repeat(MAX_MESSAGE_LENGTH - 1) + '尾'
  const reply = 'a'.repeat(35_000) + 'end'
  chat.messages = Array.from({ length: 90 }, (_, id) => ({
    ...message(id % 2 ? reply : longInput), id: String(id), role: id % 2 ? 'assistant' : 'user',
  }))
  const [saved] = normalizeConversations(JSON.parse(JSON.stringify(conversationSnapshot([chat]))))
  assert.equal(saved.messages.length, 90)
  assert.equal(saved.messages[0].content, longInput)
  assert.equal(saved.messages[89].content, reply)
})

test('the snapshot keeps attachment-only messages and durable identities without temporary URLs', () => {
  const chat = createConversation()
  chat.messages = [
    { ...message(''), attachmentAssetIds: ['file'], requestContent: { secret: 'ephemeral' } },
    { ...message(''), role: 'assistant', media: [
      { id: 'i', type: 'image', assetId: 'image', url: 'https://example.test/temporary' },
      { id: 'v', type: 'video', url: 'blob:bytes' },
      { id: 'a', type: 'audio', url: 'data:audio/mp3;base64,abc' },
      { id: 's', type: 'image', url: 'https://example.test/?signature=temporary' },
    ] },
  ]
  const encoded = JSON.stringify(conversationSnapshot([chat]))
  assert.doesNotMatch(encoded, /ephemeral|temporary|blob:|base64/)
  const [saved] = normalizeConversations(JSON.parse(encoded))
  assert.deepEqual(saved.messages[0].attachmentAssetIds, ['file'])
  assert.equal(saved.messages[1].media?.[0].assetId, 'image')
  assert.equal(chat.messages[1].media?.[1].url, 'blob:bytes')
})

test('draft-only chats are restored without creating empty chats for default voice previews', () => {
  const drafts: Record<string, ConversationDraft> = {
    'empty:voice': { input: '', references: [], previewText: DEFAULT_VOICE_PREVIEW },
  }
  for (let i = 0; i < 45; i++) drafts[`draft:${i}:image`] = { input: 'a'.repeat(14000) + i, references: [] }
  const saved = normalizeStoredDrafts(storedDraftSnapshot(drafts))
  const recovered = restoreDraftConversations([], saved)
  assert.equal(recovered.length, 45)
  assert.equal(recovered[0].mode, 'image')
  assert.equal(saved['draft:0'].image.input, drafts['draft:0:image'].input)
  assert.equal(restoreDraftConversations(recovered, saved).length, 45)
  assert.equal(normalizeStoredDrafts({ 'old:chat': { input: 'old text', references: [] } }).old.chat.input, 'old text')
})
