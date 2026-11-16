import { AppSdkError, type AppSession } from '@ducking-mind/proxy-app-sdk'
import manifest from '../manifest.json' with { type: 'json' }

const exchangePath = `/api/market/apps/${encodeURIComponent(manifest.id)}/sessions`
const developmentExchangePath = '/__proxy-app/auth/session'
const storagePrefix = 'proxy-app:gateway-session:'
const EXPLICIT_LOGOUT_KEY = 'proxy-app:explicit-logout'

type SessionExchangeError = Error & { code: string; status?: number; requestId?: string }
const SESSION_ENDED_CODES = new Set([
  'DEVICE_TOKEN_INVALID',
  'APP_SESSION_AUTH_REQUIRED',
  'APP_LOGIN_REQUIRED',
  'APP_SESSION_EXPIRED',
  'APP_SESSION_REVOKED',
])

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

export function pelicanSessionEndedCode(error: unknown): string | undefined {
  const value = record(error)
  const code = typeof value?.code === 'string' ? value.code.toUpperCase() : ''
  return SESSION_ENDED_CODES.has(code) ? code : undefined
}

function sessionPayload(value: unknown): Record<string, unknown> | undefined {
  const root = record(value)
  return record(root?.data) || root
}

function errorCode(value: unknown): string | undefined {
  const root = record(value)
  const nested = record(root?.error)
  const code = nested?.code ?? root?.code
  return typeof code === 'string' && code.trim() ? code.trim() : undefined
}

function errorMessage(value: unknown): string | undefined {
  const root = record(value)
  const nested = record(root?.error)
  const message = nested?.message
    ?? (typeof root?.error === 'string' ? root.error : undefined)
    ?? root?.message
  return typeof message === 'string' && message.trim() ? message.trim() : undefined
}

function exchangeError(code: string, message: string, response?: Response): SessionExchangeError {
  return Object.assign(new Error(message), {
    code,
    ...(response?.status ? { status: response.status } : {}),
    ...(response?.headers.get('X-Request-ID') ? { requestId: response.headers.get('X-Request-ID') || undefined } : {}),
  })
}

function appSession(value: unknown, allowRelativeGateway: boolean): value is AppSession {
  const session = record(value)
  if (!session) return false
  const aliases = session.app_aliases
  if (aliases !== undefined && (!Array.isArray(aliases) || aliases.some(alias => typeof alias !== 'string'))) return false
  if (typeof session.access_token !== 'string' || !session.access_token.startsWith('ast_')) return false
  if (typeof session.token_type !== 'string' || !session.token_type.trim()) return false
  if (typeof session.expires_in !== 'number' || !Number.isFinite(session.expires_in) || session.expires_in <= 0) return false
  if (typeof session.gateway_url !== 'string' || !session.gateway_url.trim()) return false
  if (allowRelativeGateway && session.gateway_url !== '/v1') return false
  if (typeof session.app_id !== 'string' || !session.app_id.trim()) return false
  if (typeof session.app_slug !== 'string' || !session.app_slug.trim()) return false
  if (typeof session.app_version !== 'string' || session.app_version !== manifest.version) return false
  if (!Array.isArray(session.scopes) || session.scopes.some(scope => typeof scope !== 'string')) return false
  return session.app_id === manifest.id || session.app_slug === manifest.id || aliases?.includes(manifest.id) === true
}

function workspaceHeader(): Record<string, string> {
  try {
    const stored = JSON.parse(localStorage.getItem('workspace-store') || 'null') as { state?: { activeWorkspaceId?: unknown } } | null
    const workspaceID = stored?.state?.activeWorkspaceId
    return typeof workspaceID === 'string' && workspaceID.trim() ? { 'X-Workspace-ID': workspaceID } : {}
  } catch {
    return {}
  }
}

function explicitPortalLogout(): boolean {
  try { return localStorage.getItem(EXPLICIT_LOGOUT_KEY) === '1' } catch { return false }
}

async function exchange(path: string, allowRelativeGateway: boolean, unavailableMessage: string): Promise<AppSession> {
  if (explicitPortalLogout()) throw new AppSdkError('APP_LOGIN_REQUIRED', '请先登录平台账户。', undefined, 401)
  let response: Response
  try {
    response = await fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...workspaceHeader() },
      body: JSON.stringify({ expected_version: manifest.version }),
    })
  } catch {
    throw exchangeError('APP_SESSION_EXCHANGE_FAILED', unavailableMessage)
  }
  let body: unknown = null
  try { body = await response.json() } catch { /* Keep the UI error stable for non-JSON responses. */ }
  if (!response.ok) {
    throw exchangeError(
      errorCode(body) || (response.status === 401 ? 'DEVICE_TOKEN_INVALID' : 'APP_SESSION_EXCHANGE_FAILED'),
      errorMessage(body) || 'Pelican 登录状态已失效，请重新登录。',
      response,
    )
  }
  const session = sessionPayload(body)
  if (!appSession(session, allowRelativeGateway))
    throw exchangeError('APP_SESSION_INVALID', '平台未返回当前 Pelican 的有效会话。', response)
  return session
}

export function refreshPelicanAppSession(): Promise<AppSession> {
  return exchange(exchangePath, false, 'Pelican 登录服务暂时不可用。')
}

export function refreshPelicanDevelopmentSession(): Promise<AppSession> {
  return exchange(developmentExchangePath, true, '本地 Pelican 登录服务暂时不可用。')
}

function storageKey(appId: string): string {
  return `${storagePrefix}${encodeURIComponent(appId)}`
}

/** Remove this app's old-version tab handoff before the SDK reads it. */
export function discardStalePelicanSessions(appId: string, appVersion: string): void {
  if (typeof sessionStorage === 'undefined') return
  try {
    const keys = new Set<string>([storageKey(appId)])
    for (let index = 0; index < sessionStorage.length; index += 1) {
      const key = sessionStorage.key(index)
      if (key?.startsWith(storagePrefix)) keys.add(key)
    }
    for (const key of keys) {
      const raw = sessionStorage.getItem(key)
      if (!raw) continue
      let value: unknown
      try { value = JSON.parse(raw) } catch { continue }
      const session = record(value)
      const aliases = session?.app_aliases
      const belongs = session && (session.app_id === appId || session.app_slug === appId || (Array.isArray(aliases) && aliases.includes(appId)))
      if (belongs && session.app_version !== appVersion) sessionStorage.removeItem(key)
    }
  } catch {
    // A blocked tab store is equivalent to a missing Portal handoff.
  }
}
