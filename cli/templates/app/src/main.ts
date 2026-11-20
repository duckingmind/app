import { agent, createAppClient } from '@ducking-mind/proxy-app-sdk'
import manifest from '../manifest.json'
import { registerAgentTools } from './agent-tools.mjs'

const client = createAppClient(manifest.id, {
  runtime: import.meta.env.DEV ? 'local' : undefined,
  localDevelopment: import.meta.env.DEV,
  localAppVersion: manifest.version,
  appVersion: manifest.version,
  portalURL: import.meta.env.DEV ? (import.meta.env.VITE_PROXY_PORTAL_URL || 'https://www.duckingmind.com') : window.location.origin,
})
const root = document.querySelector<HTMLElement>('#app')
if (root) root.textContent = manifest.name

const disposers = registerAgentTools({
  register(declaration, handler) {
    if (typeof handler !== 'function') throw new Error('Agent handler is missing: ' + declaration.name)
    return agent.register(declaration, handler)
  },
}, manifest)
const unregister = () => disposers.splice(0).reverse().forEach(dispose => dispose())
if (import.meta.hot) import.meta.hot.dispose(unregister)
agent.setStatus({ state: 'ready' }, { scope: 'app', priority: 1 })
void agent.ready()
