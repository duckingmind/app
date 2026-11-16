import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { agent, dispatchAgentInvocation } from '@ducking-mind/proxy-app-sdk'
import { projectAgentConversation, registerChatAgent } from '../src/chatAgent.ts'
import { agentMetadata, getAgentCapabilities, capability } from '../src/agent-tools.mjs'
import { normalizeManifestAgent, validateValue } from '../../../cli/agent-runtime/protocol.mjs'

const manifest = JSON.parse(await readFile(new URL('../manifest.json', import.meta.url), 'utf8'))

test('Chat registers the complete code-owned contract for every implemented handler', async () => {
  const cleanup = registerChatAgent({
    snapshot: () => ({ ready: true, revision: 'current', models: [], conversations: [], activeConversationId: '', selectedModel: '', generating: false }),
    createConversation: () => { throw new Error('Unexpected write') },
    sendMessage: async () => { throw new Error('Unexpected write') },
    stopGeneration: () => ({ stopped: false }),
  })
  try {
    await agent.ready()
    const capabilities = getAgentCapabilities()
    assert.deepEqual(agent.registered(), capabilities)
    assert.equal(Object.hasOwn(manifest, 'agent'), false)
    normalizeManifestAgent({ ...manifest, agent: { enabled: true, ...agentMetadata, contract_source: 'code', capabilities } })
  } finally { cleanup() }
  assert.deepEqual(agent.registered(), [])
})

test('Chat guide examples remain valid against the same declarations registered by code', async () => {
  const examples = JSON.parse(await readFile(new URL(`../${agentMetadata.examples}`, import.meta.url), 'utf8'))
  for (const example of examples) {
    const declaration = capability(example.capability)
    validateValue(declaration.input_schema, example.input)
    if (example.output) validateValue(declaration.output_schema, example.output)
  }
})

test('Agent sends can target a different conversation while another conversation is running', async () => {
  const conversation = {
    id: 'conversation-2', title: '第二段对话', model: 'text-model',
    createdAt: '2026-10-01', updatedAt: '2026-10-02', messages: [],
  }
  const cleanup = registerChatAgent({
    snapshot: () => ({
      ready: true, revision: 'current', models: [{ id: 'text-model', name: 'Text' }],
      conversations: [conversation], activeConversationId: 'conversation-1', selectedModel: 'text-model', generating: true,
    }),
    createConversation: () => conversation,
    isConversationRunning: (conversationId) => conversationId === 'conversation-1',
    sendMessage: async () => ({ conversation, assistantMessageId: 'assistant-2', status: 'completed' }),
    stopGeneration: () => ({ stopped: false }),
  })
  const invoke = (conversationId: string, requestId: string) => dispatchAgentInvocation({
    requestId, appId: 'chat', appVersion: '0.0.4', capability: 'send_message',
    signal: new AbortController().signal,
    args: {
      idempotency_key: `agent-send-${requestId}`,
      expected_revision: 'current',
      conversation_id: conversationId,
      content: '继续这个话题',
    },
  })
  try {
    const result = await invoke('conversation-2', 'request-2') as { assistantMessageId: string }
    assert.equal(result.assistantMessageId, 'assistant-2')
    await assert.rejects(invoke('conversation-1', 'request-1'), (error: unknown) => (error as { code?: string }).code === 'CHAT_BUSY')
  } finally { cleanup() }
})

test('Agent can stop a named conversation without stopping the active one', async () => {
  const conversations = ['conversation-1', 'conversation-2'].map((id) => ({
    id, title: id, model: 'text-model', createdAt: '2026-10-01', updatedAt: '2026-10-02', messages: [],
  }))
  let stoppedConversation = ''
  const cleanup = registerChatAgent({
    snapshot: () => ({
      ready: true, revision: 'current', models: [{ id: 'text-model', name: 'Text' }],
      conversations, activeConversationId: 'conversation-1', selectedModel: 'text-model', generating: true,
    }),
    createConversation: () => conversations[0],
    sendMessage: async () => { throw new Error('Unexpected send') },
    stopGeneration: (conversationId) => {
      stoppedConversation = conversationId || 'conversation-1'
      return { stopped: true }
    },
  })
  try {
    const result = await dispatchAgentInvocation({
      requestId: 'stop-request', appId: 'chat', appVersion: '0.0.4', capability: 'stop_generation',
      signal: new AbortController().signal,
      args: { idempotency_key: 'stop-request-1', expected_revision: 'current', conversation_id: 'conversation-2' },
    }) as { stopped: boolean }
    assert.equal(result.stopped, true)
    assert.equal(stoppedConversation, 'conversation-2')
  } finally { cleanup() }
})

test('Agent message projection excludes request payloads and transient media URLs', () => {
  const conversation = projectAgentConversation({
    id: 'conversation-1', title: '安全检查', createdAt: '2026-10-01', updatedAt: '2026-10-02',
    messages: [{
      id: 'message-1', role: 'assistant' as const, content: 'done', createdAt: '2026-10-02', state: 'complete', mode: 'voice',
      requestContent: { text: 'private request context' },
      media: [{ id: 'asset-1', type: 'audio', assetId: 'stable-asset', url: 'https://cdn.example/signed?token=secret', contentType: 'audio/mpeg' }],
    }],
  })
  assert.deepEqual(conversation.messages[0], {
    id: 'message-1', role: 'assistant', content: 'done', createdAt: '2026-10-02', state: 'complete', mode: 'voice',
    media: [{ id: 'asset-1', type: 'audio', assetId: 'stable-asset', contentType: 'audio/mpeg' }],
  })
})
