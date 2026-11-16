export type ConversationRunPhase = 'preparing' | 'running' | 'polling'

export type ConversationRun<TMode extends string = string> = {
  controller: AbortController
  mode: TMode
  phase: ConversationRunPhase
}

/** Keeps generation and polling ownership scoped to one conversation at a time. */
export function createConversationRunRegistry<TMode extends string>() {
  const runs = new Map<string, ConversationRun<TMode>>()

  return {
    get(conversationId: string) {
      return runs.get(conversationId)
    },
    has(conversationId: string) {
      return runs.has(conversationId)
    },
    get size() {
      return runs.size
    },
    get hasAny() {
      return runs.size > 0
    },
    ids() {
      return [...runs.keys()]
    },
    begin(conversationId: string, mode: TMode, phase: ConversationRunPhase, controller = new AbortController()) {
      const existing = runs.get(conversationId)
      if (existing) return existing
      const run = { controller, mode, phase }
      runs.set(conversationId, run)
      return run
    },
    setPhase(conversationId: string, controller: AbortController, phase: ConversationRunPhase) {
      const current = runs.get(conversationId)
      if (!current || current.controller !== controller) return false
      runs.set(conversationId, { ...current, phase })
      return true
    },
    end(conversationId: string, controller: AbortController) {
      if (runs.get(conversationId)?.controller !== controller) return false
      runs.delete(conversationId)
      return true
    },
    stop(conversationId: string) {
      const run = runs.get(conversationId)
      if (!run) return false
      run.controller.abort()
      return true
    },
    abortAll() {
      runs.forEach((run) => run.controller.abort())
      runs.clear()
    },
  }
}
