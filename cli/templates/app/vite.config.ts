import { defineConfig } from 'vite'
import { createPlatformDevProxy, createPlatformDevSessionPlugin } from '@ducking-mind/proxy-app-sdk/vite'
import manifest from './manifest.json' with { type: 'json' }

const title = manifest.name.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

export default defineConfig({
  define: { 'import.meta.env.APP_TITLE_HTML': JSON.stringify(title) },
  base: './',
  plugins: [createPlatformDevSessionPlugin()],
  server: {
    host: '127.0.0.1',
    proxy: createPlatformDevProxy(),
  },
})
