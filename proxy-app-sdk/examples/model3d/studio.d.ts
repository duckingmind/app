import type { createAppClient } from '../../dist/index.js'

/** Mount the sample in a signed-in browser app. Call dispose on unmount or account switch. */
export function mountModel3D(
  root: HTMLElement,
  app: Pick<ReturnType<typeof createAppClient>, 'api' | 'storage'>,
  slot?: string,
): () => void
