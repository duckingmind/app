import { modelsForMode, type CreativeMode, type CreativeModel } from './creative.ts'

const paths: Record<CreativeMode, string> = {
  chat: '/models',
  image: '/images/models',
  video: '/videos/models',
  music: '/music/models',
  voice: '/voice-design/models',
}

export type CatalogState =
  | { status: 'loading' }
  | { status: 'ready' | 'empty'; models: CreativeModel[] }
  | { status: 'error'; cause: unknown }

export function initialCatalogs(): Record<CreativeMode, CatalogState> {
  return {
    chat: { status: 'loading' }, image: { status: 'loading' }, video: { status: 'loading' },
    music: { status: 'loading' }, voice: { status: 'loading' },
  }
}

/** Each session owns its requests. Retrying a failed mode leaves the other modes intact. */
export function createModelCatalogLoader(
  request: (path: string) => Promise<unknown>,
  publish: (mode: CreativeMode, state: CatalogState) => void,
) {
  let disposed = false
  const pending = new Set<CreativeMode>()
  async function load(mode: CreativeMode) {
    if (disposed || pending.has(mode)) return
    pending.add(mode)
    publish(mode, { status: 'loading' })
    let result: CatalogState
    try {
      const models = modelsForMode(await request(paths[mode]), mode)
      result = { status: models.length ? 'ready' : 'empty', models }
    } catch (cause) {
      result = { status: 'error', cause }
    } finally {
      pending.delete(mode)
    }
    if (!disposed) publish(mode, result)
  }
  return {
    load,
    start() { for (const mode of Object.keys(paths) as CreativeMode[]) void load(mode) },
    dispose() { disposed = true },
  }
}
