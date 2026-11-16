import assert from 'node:assert/strict'
import test from 'node:test'
import {
  discardStalePelicanSessions,
  pelicanSessionEndedCode,
  refreshPelicanAppSession,
  refreshPelicanDevelopmentSession,
} from '../src/pelican-session.ts'

const appSession = {
  access_token: 'ast_pelican_session',
  token_type: 'Bearer',
  expires_in: 3600,
  gateway_url: 'https://gateway.example.test/v1',
  app_id: 'app_pelican',
  app_slug: 'pelican',
  app_version: '0.3.8',
  account_scope: `acs_${'a'.repeat(64)}`,
  scopes: ['model.responses', 'storage.shared'],
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json', 'X-Request-ID': 'pelican-session-test' },
  })
}

async function withGlobal<T>(key: string, value: unknown, run: () => Promise<T>): Promise<T> {
  const previous = Object.getOwnPropertyDescriptor(globalThis, key)
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  try { return await run() } finally {
    if (previous) Object.defineProperty(globalThis, key, previous)
    else Reflect.deleteProperty(globalThis, key)
  }
}

async function withFetch<T>(fetcher: typeof fetch, run: () => Promise<T>): Promise<T> {
  return withGlobal('fetch', fetcher, run)
}

test('Pelican production refresh uses its fixed same-origin session exchange and active workspace', async () => {
  const storage = { getItem: (key: string) => key === 'workspace-store' ? JSON.stringify({ state: { activeWorkspaceId: 'workspace-7' } }) : null }
  let captured: { input: RequestInfo | URL; init?: RequestInit } | undefined
  const result = await withGlobal('localStorage', storage, () => withFetch(async (input, init) => {
    captured = { input, init }
    return jsonResponse({ data: appSession })
  }, () => refreshPelicanAppSession()))

  assert.deepEqual(result, appSession)
  assert.equal(captured?.input, '/api/market/apps/pelican/sessions')
  assert.equal(captured?.init?.method, 'POST')
  assert.equal(captured?.init?.credentials, 'same-origin')
  assert.equal(captured?.init?.cache, 'no-store')
  assert.equal(captured?.init?.redirect, 'error')
  assert.equal(new Headers(captured?.init?.headers).get('X-Workspace-ID'), 'workspace-7')
  assert.deepEqual(JSON.parse(String(captured?.init?.body)), { expected_version: '0.3.8' })
})

test('Pelican local development refresh uses the CLI endpoint and loopback Gateway path', async () => {
  let captured: { input: RequestInfo | URL; init?: RequestInit } | undefined
  const localSession = { ...appSession, gateway_url: '/v1' }
  const result = await withFetch(async (input, init) => {
    captured = { input, init }
    return jsonResponse({ data: localSession })
  }, () => refreshPelicanDevelopmentSession())

  assert.deepEqual(result, localSession)
  assert.equal(captured?.input, '/__proxy-app/auth/session')
  assert.equal(captured?.init?.credentials, 'same-origin')
})

test('Pelican refresh preserves expired-device errors and rejects invalid app versions', async () => {
  await withFetch(async () => jsonResponse({ code: 'DEVICE_TOKEN_INVALID', message: 'expired' }, 401), async () => {
    await assert.rejects(refreshPelicanAppSession(), error => {
      assert.equal((error as { code?: string }).code, 'DEVICE_TOKEN_INVALID')
      assert.equal((error as { status?: number }).status, 401)
      assert.equal((error as { requestId?: string }).requestId, 'pelican-session-test')
      return true
    })
  })
  await withFetch(async () => jsonResponse({ data: { ...appSession, app_slug: 'another-app' } }), async () => {
    await assert.rejects(refreshPelicanAppSession(), { code: 'APP_SESSION_INVALID' })
  })
  await withFetch(async () => jsonResponse({ data: { ...appSession, app_version: '0.3.7' } }), async () => {
    await assert.rejects(refreshPelicanAppSession(), { code: 'APP_SESSION_INVALID' })
  })
})

test('explicit Portal logout blocks silent exchange until an interactive login begins', async () => {
  let requests = 0
  const storage = { getItem: (key: string) => key === 'proxy-app:explicit-logout' ? '1' : null }
  await withGlobal('localStorage', storage, () => withFetch(async () => {
    requests += 1
    return jsonResponse({ data: appSession })
  }, async () => {
    await assert.rejects(refreshPelicanAppSession(), { code: 'APP_LOGIN_REQUIRED' })
    assert.equal(requests, 0)
  }))
})

test('only authentication expiry closes the current workspace and requests a new login', () => {
  for (const code of ['DEVICE_TOKEN_INVALID', 'APP_SESSION_AUTH_REQUIRED', 'APP_LOGIN_REQUIRED', 'APP_SESSION_EXPIRED', 'APP_SESSION_REVOKED']) {
    assert.equal(pelicanSessionEndedCode({ code: code.toLowerCase() }), code)
  }
  for (const code of ['APP_SESSION_EXCHANGE_FAILED', 'APP_PERMISSION_DENIED', 'UPSTREAM_AUTH_UNAVAILABLE']) {
    assert.equal(pelicanSessionEndedCode({ code }), undefined)
  }
})

test('Pelican clears only its old-version tab handoff', async () => {
  const values = new Map<string, string>([
    ['proxy-app:gateway-session:pelican', JSON.stringify({ ...appSession, app_version: '0.3.7' })],
    ['proxy-app:gateway-session:another-app', JSON.stringify({ ...appSession, app_slug: 'another-app', app_version: '0.3.7' })],
  ])
  const storage = {
    get length() { return values.size },
    key(index: number) { return [...values.keys()][index] || null },
    getItem(key: string) { return values.get(key) || null },
    removeItem(key: string) { values.delete(key) },
  }
  await withGlobal('sessionStorage', storage, async () => {
    discardStalePelicanSessions('pelican', '0.3.8')
    assert.equal(values.has('proxy-app:gateway-session:pelican'), false)
    assert.equal(values.has('proxy-app:gateway-session:another-app'), true)
  })
})
