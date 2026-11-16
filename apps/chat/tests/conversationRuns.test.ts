import assert from 'node:assert/strict'
import test from 'node:test'
import { createConversationRunRegistry } from '../src/conversationRuns.ts'

test('conversation runs can proceed independently and stopping one leaves the others untouched', () => {
  const runs = createConversationRunRegistry<'chat' | 'image'>()
  const first = runs.begin('conversation-1', 'chat', 'running')
  const second = runs.begin('conversation-2', 'image', 'running')

  assert.equal(runs.size, 2)
  assert.deepEqual(runs.ids(), ['conversation-1', 'conversation-2'])
  assert.equal(runs.begin('conversation-1', 'chat', 'running').controller, first.controller)

  assert.equal(runs.stop('conversation-1'), true)
  assert.equal(first.controller.signal.aborted, true)
  assert.equal(second.controller.signal.aborted, false)
  assert.equal(runs.has('conversation-2'), true)

  assert.equal(runs.end('conversation-1', first.controller), true)
  assert.equal(runs.hasAny, true)
  assert.equal(runs.end('conversation-2', second.controller), true)
  assert.equal(runs.hasAny, false)
})

test('run phases and completion are protected by their owning controller', () => {
  const runs = createConversationRunRegistry<'chat'>()
  const original = runs.begin('conversation-1', 'chat', 'preparing')
  const unrelatedController = new AbortController()

  assert.equal(runs.setPhase('conversation-1', unrelatedController, 'running'), false)
  assert.equal(runs.get('conversation-1')?.phase, 'preparing')
  assert.equal(runs.setPhase('conversation-1', original.controller, 'running'), true)
  assert.equal(runs.get('conversation-1')?.phase, 'running')
  assert.equal(runs.end('conversation-1', unrelatedController), false)
  assert.equal(runs.has('conversation-1'), true)
})
