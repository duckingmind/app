import React, { useEffect, useRef, useState } from 'react'
import { AlertCircle, Check, CheckCircle2, ChevronDown, Feather, Info, Loader2, RefreshCw, Send, Sparkles, X } from 'lucide-react'
import { AppSdkError, createAppClient, readAppSessionFromStorage, type AppSession } from '@ducking-mind/proxy-app-sdk'
import appManifest from '../manifest.json'
import { discardStalePelicanSessions, pelicanSessionEndedCode, refreshPelicanAppSession, refreshPelicanDevelopmentSession } from './pelican-session'
import { createGalleryReader, galleryItemFromEntry, GALLERY_PAGE_SIZE, GALLERY_PREFIX, mergeGalleryItems, type GalleryItem } from './gallery-storage'
import {
  generationTaskStorageKeys,
  generationTaskSubmission,
  restoreGenerationTracking,
  type PendingGenerationSubmission,
  type StoredGenerationTask,
  writePendingGenerationSubmission,
  writeStoredGenerationTask,
} from './gateway'
import './styles.css'

// A published browser app owns its Portal exchange and login flow. Electron
// keeps the credential-owning host bridge; local development uses the CLI's
// development-session endpoint.
const electronHost = typeof window !== 'undefined' && Boolean((window as Window & { proxyApp?: unknown }).proxyApp)
const directBrowserRuntime = !electronHost && (
  !import.meta.env.DEV || import.meta.env.VITE_PELICAN_AUTH_E2E === '1'
)
if (!electronHost) discardStalePelicanSessions(appManifest.id, appManifest.version)
const appSession = !electronHost ? readAppSessionFromStorage(appManifest.id) : undefined
let runtimeClient: { session: () => AppSession | null } | undefined
const refreshSession = !electronHost
  ? async () => {
      const previousScope = runtimeClient?.session()?.account_scope
      try {
        const next = directBrowserRuntime ? await refreshPelicanAppSession() : await refreshPelicanDevelopmentSession()
        if (previousScope && next.account_scope && next.account_scope !== previousScope) {
          window.dispatchEvent(new CustomEvent('proxy-app:session-ended', {
            detail: { appId: appManifest.id, accountScope: next.account_scope, code: 'APP_ACCOUNT_CHANGED' },
          }))
          throw Object.assign(new Error('Pelican 账户已切换，请重新确认登录状态。'), { code: 'APP_ACCOUNT_CHANGED', status: 409 })
        }
        return next
      } catch (error) {
        const code = pelicanSessionEndedCode(error)
        if (code) {
          window.dispatchEvent(new CustomEvent('proxy-app:session-ended', {
            detail: { appId: appManifest.id, code },
          }))
        }
        throw error
      }
    }
  : undefined
const app = createAppClient(appManifest.id, {
  runtime: directBrowserRuntime ? 'direct' : electronHost ? 'electron' : 'local',
  ...(appSession ? { appSession } : {}),
  portalURL: import.meta.env.DEV ? (import.meta.env.VITE_PROXY_PORTAL_URL || 'https://www.duckingmind.com') : window.location.origin,
  appVersion: appManifest.version,
  ...(refreshSession ? { refreshAppSession: refreshSession } : {}),
  localDevelopment: !directBrowserRuntime && import.meta.env.DEV,
  localAppVersion: appManifest.version,
})
runtimeClient = app
type ResourceStatus = 'loading' | 'ready' | 'error'
type GalleryReader = ReturnType<typeof createGalleryReader>
type ReasoningLevel = { effort?: string; description?: string }
type Model = { id?: string; model?: string; slug?: string; name?: string; display_name?: string; type?: string; model_type?: string; modality?: string; default_reasoning_level?: string | null; supported_reasoning_levels?: ReasoningLevel[] }
type UserProfile = { id?: string; email?: string; username?: string; name?: string; avatar_url?: string }
type ErrorDetail = { message: string; requestId?: string; code?: string }
type Toast = ErrorDetail & { id: number; kind: 'error' | 'success' | 'info' }
type TaskPlaceholder = {
  phase: 'unconfirmed' | 'submitting' | 'checking' | 'queued' | 'running' | 'saving' | 'retrying' | 'canceling'
  message: string
  percent?: number
  runtime?: { elapsed_ms?: number; heartbeat_age_ms?: number; heartbeat_stale?: boolean }
}
type SelectOption = { value: string; label: string; description?: string }
type AppFunctionTask<T = unknown> = {
  id: string
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'canceled'
  progress?: { percent?: number; message?: string }
  runtime?: { phase?: string; platform_wait_phase?: string; elapsed_ms?: number; heartbeat_age_ms?: number; heartbeat_stale?: boolean; timeout_remaining_ms?: number; worker_assigned?: boolean; worker_responsive?: boolean; worker_ping_age_ms?: number; platform_request_active?: boolean; platform_request_duration_ms?: number; platform_status?: number; last_progress_age_ms?: number }
  result?: T
  error?: { code?: string; message?: string }
}
type GenerationTaskResult = { saved?: boolean; item_id?: string; model?: string; reasoning_effort?: string; request_id?: string }

const AUTH_ERROR_CODES = new Set(['APP_SESSION_UNAVAILABLE', 'APP_LOGIN_REQUIRED', 'APP_LOGIN_POPUP_BLOCKED', 'APP_LOGIN_TIMEOUT', 'APP_LOGIN_FAILED', 'APP_LOGIN_CANCELLED', 'APP_LOGIN_NOT_ALLOWED', 'APP_LOGIN_SESSION_EXPIRED', 'APP_LOGIN_TOKEN_INVALID', 'APP_LOGIN_STATE_INVALID', 'APP_LOGIN_UNAVAILABLE', 'DEVICE_TOKEN_INVALID', 'APP_SESSION_AUTH_REQUIRED', 'APP_SESSION_EXPIRED', 'APP_SESSION_INVALID', 'APP_SESSION_REVOKED', 'APP_ACCOUNT_CHANGED', 'insufficient_scope', 'APP_PERMISSION_DENIED'])
const SESSION_ERROR_CODES = new Set(['APP_SESSION_UNAVAILABLE', 'APP_LOGIN_REQUIRED', 'APP_LOGIN_SESSION_EXPIRED', 'APP_LOGIN_NOT_ALLOWED', 'DEVICE_TOKEN_INVALID', 'APP_SESSION_AUTH_REQUIRED', 'APP_SESSION_EXPIRED', 'APP_SESSION_INVALID', 'APP_SESSION_REVOKED', 'APP_AUTH_CHANGED', 'APP_ACCOUNT_CHANGED'])

function record(value: unknown): Record<string, unknown> | null { return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null }
function modelsOf(value: unknown): Model[] {
  if (Array.isArray(value)) return value as Model[]
  const root = record(value)
  if (!root) return []
  if (Array.isArray(root.data)) return root.data as Model[]
  if (Array.isArray(root.items)) return root.items as Model[]
  const data = record(root.data)
  return data && Array.isArray(data.data) ? data.data as Model[] : data && Array.isArray(data.items) ? data.items as Model[] : []
}
function modelId(item: Model) { return String(item.id || item.model || item.slug || '').trim() }
function reasoningLevels(item: Model | undefined) {
  const levels = Array.isArray(item?.supported_reasoning_levels)
    ? item.supported_reasoning_levels.map(level => typeof level === 'string' ? level : level?.effort).filter((level): level is string => Boolean(level?.trim()))
    : []
  return [...new Set(levels)]
}
function defaultReasoningLevel(item: Model | undefined) {
  const levels = reasoningLevels(item)
  return levels.includes('high') ? 'high' : item?.default_reasoning_level || levels[0] || ''
}
function reasoningLabel(level: string | undefined) {
  if (!level) return '默认'
  return ({ low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高', ultra: '极高' } as Record<string, string>)[level] || level
}
function isTextModel(item: Model) {
  const type = String(item.type || item.model_type || item.modality || '').toLowerCase()
  if (['image', 'video', 'audio', 'music', 'embedding'].includes(type)) return false
  return Boolean(modelId(item)) && !/(image|video|audio|music|embedding|tts|whisper)/.test(modelId(item).toLowerCase())
}
function newRequestId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`
}
async function requestTask<T = unknown>(suffix: string, init: RequestInit = {}): Promise<{ task: AppFunctionTask<T>; request_id?: string }> {
  return app.api.request(`/app-runtime/tasks${suffix}`, init)
}

function waitForTaskPoll(signal: AbortSignal, delayMs = 1200) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return }
    const timer = window.setTimeout(() => { signal.removeEventListener('abort', abort); resolve() }, delayMs)
    const abort = () => { window.clearTimeout(timer); reject(signal.reason || new DOMException('Aborted', 'AbortError')) }
    signal.addEventListener('abort', abort, { once: true })
  })
}

function taskTrackingStorage(): Storage | null {
  try { return typeof window === 'undefined' ? null : window.localStorage } catch { return null }
}

function extractHtml(value: string) {
  const candidates = [...value.matchAll(/```(?:html|xml|svg)?\s*([\s\S]*?)```/gi)].map(match => match[1].trim())
  candidates.push(value.trim())

  for (const source of candidates) {
    if (!source) continue

    const document = source.match(/(?:<!doctype\s+html\b[^>]*>\s*)?<html\b[\s\S]*?<\/html\s*>/i)
    if (document) return document[0]

    const svg = source.match(/<svg\b[\s\S]*?<\/svg\s*>/i)
    if (svg) return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{width:100%;height:100%;margin:0}body{display:grid;place-items:center}svg{display:block;max-width:100%;max-height:100%}</style></head><body>${svg[0]}</body></html>`

    // Some models return a useful HTML fragment instead of a full document.
    // Only accept a fragment when the candidate itself begins with markup and
    // contains recognizable visual HTML; never preview explanatory prose.
    if (/^(?:<!--[\s\S]*?-->\s*)*</.test(source) && /<(?:main|body|div|section|article|header|footer|button|canvas|table|form|p|h[1-6])\b/i.test(source)) {
      return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body>${source}</body></html>`
    }
  }

  return ''
}
function hasPreviewMarkup(value: string) {
  return /<(?:!doctype\s+html|html|svg|body|main|div|section|article|header|footer|button|canvas|table|form|p|h[1-6])\b/i.test(value)
}

// Model output is untrusted application content. Render it in a sandboxed
// document instead of inserting it into the Pelican DOM. SVG and CSS
// animations work in this isolated document; scripts, network access, forms
// and navigation are intentionally disabled.
const PREVIEW_CSP = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data: blob:; font-src data:; media-src data: blob:; script-src \'none\'; connect-src \'none\'; object-src \'none\'; base-uri \'none\'; form-action \'none\';">'

function previewDocument(value: string) {
  const source = hasPreviewMarkup(value) ? value.trim() : extractHtml(value)
  if (!source || !hasPreviewMarkup(source)) return ''
  if (/<html\b/i.test(source)) {
    if (/<head\b/i.test(source)) return source.replace(/(<head\b[^>]*>)/i, `$1${PREVIEW_CSP}`)
    return source.replace(/(<html\b[^>]*>)/i, `$1<head>${PREVIEW_CSP}</head>`)
  }
  return `<!doctype html><html><head>${PREVIEW_CSP}<style>html,body{width:100%;height:100%;margin:0;overflow:hidden}body{display:grid;place-items:center}svg{display:block;max-width:100%;max-height:100%}</style></head><body>${source}</body></html>`
}

function AppSelect({ value, options, onChange, placeholder, ariaLabel, disabled = false }: {
  value: string
  options: SelectOption[]
  onChange: (value: string) => void
  placeholder: string
  ariaLabel: string
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(() => Math.max(0, options.findIndex(option => option.value === value)))
  const rootRef = useRef<HTMLDivElement | null>(null)
  const selected = options.find(option => option.value === value)

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', handlePointerDown)
    return () => document.removeEventListener('pointerdown', handlePointerDown)
  }, [])

  useEffect(() => {
    const selectedIndex = options.findIndex(option => option.value === value)
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : 0)
  }, [options, value])

  function choose(option: SelectOption) {
    onChange(option.value)
    setOpen(false)
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLButtonElement>) {
    if (disabled) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      setOpen(true)
      setActiveIndex(current => {
        if (!options.length) return 0
        const direction = event.key === 'ArrowDown' ? 1 : -1
        return (current + direction + options.length) % options.length
      })
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      if (open && options[activeIndex]) choose(options[activeIndex])
      else setOpen(true)
    } else if (event.key === 'Escape') {
      setOpen(false)
    }
  }

  return <div className={`app-select${open ? ' is-open' : ''}`} ref={rootRef}>
    <button
      type="button"
      className="app-select-trigger"
      aria-label={ariaLabel}
      aria-haspopup="listbox"
      aria-expanded={open}
      disabled={disabled}
      onClick={() => setOpen(current => !current)}
      onKeyDown={handleKeyDown}
    >
      <span className={selected ? 'app-select-value' : 'app-select-placeholder'}>{selected?.label || placeholder}</span>
      <ChevronDown size={15} aria-hidden="true" />
    </button>
    {open && options.length > 0 && <div className="app-select-menu" role="listbox" aria-label={ariaLabel}>
      {options.map((option, index) => <button
        type="button"
        role="option"
        aria-selected={option.value === value}
        className={`app-select-option${index === activeIndex ? ' is-active' : ''}`}
        key={option.value}
        onMouseEnter={() => setActiveIndex(index)}
        onClick={() => choose(option)}
      >
        <span className="app-select-option-copy"><strong>{option.label}</strong>{option.description && <small>{option.description}</small>}</span>
        {option.value === value && <Check size={15} aria-hidden="true" />}
      </button>)}
    </div>}
  </div>
}

function GalleryTaskPlaceholder({ task, requestId, model }: { task: TaskPlaceholder; requestId?: string; model?: string }) {
  const labels: Record<TaskPlaceholder['phase'], string> = {
    unconfirmed: '等待确认', submitting: '提交中', checking: '恢复任务中', queued: '排队中', running: '正在生成',
    saving: '载入结果中', retrying: '连接重试中', canceling: '正在取消',
  }
  const busy = task.phase !== 'unconfirmed'
  return <article className="gallery-card gallery-task-card" aria-busy={busy} aria-label={`动画任务${labels[task.phase]}`}>
    <div className={`gallery-preview task-preview task-preview-${task.phase}`}>
      <div className="task-preview-art" aria-hidden="true"><span/><span/><span/><Sparkles size={24}/></div>
      <div className="task-preview-status" role="status" aria-live="polite">{busy ? <Loader2 size={16} className="spin"/> : <Info size={16}/>}<span>{labels[task.phase]}</span></div>
      {busy && <div className={`task-progress${task.percent === undefined ? ' is-indeterminate' : ''}`} role="progressbar" aria-label={task.message} aria-valuemin={0} aria-valuemax={100} {...(task.percent === undefined ? {} : { 'aria-valuenow': Math.round(task.percent) })}><span style={{ width: task.percent === undefined ? '36%' : `${Math.round(task.percent)}%` }}/></div>}
    </div>
    <div className="gallery-meta task-meta"><strong>{task.message}</strong><span>{model ? `模型：${model}` : 'SVG 动画生成'}</span></div>
    {requestId && <div className="gallery-actions"><span className="request-id" title={requestId}>请求编号：{requestId}</span></div>}
  </article>
}

function errorDetail(error: unknown): ErrorDetail {
  const e = error as Partial<AppSdkError> & { message?: string }
  if (e.code === 'APP_LOGIN_POPUP_BLOCKED') return { code: e.code, message: '请允许此页面打开登录窗口，然后重试。' }
  const message = e.code === 'APP_SESSION_UNAVAILABLE'
    ? import.meta.env.DEV
      ? '本地应用会话尚未准备好，请通过 proxy-app dev 启动后登录平台。'
      : '应用没有可用的 App Session，请确认已登录平台账户后重试。'
    : e.code === 'APP_SESSION_REFRESH_UNAVAILABLE'
      ? '本地应用会话已过期，请登录平台后重试。'
      : e.code === 'APP_DEVELOPMENT_APP_UNAVAILABLE'
        ? '当前开发环境未找到已登记的本地应用，请确认 Portal、Admin API 和 yarn dev 使用同一平台环境后重启开发服务。'
        : e.code === 'APP_DEVELOPMENT_GRANT_INVALID'
          ? '本地预览授权已失效，请重新运行 yarn dev 后再登录应用。'
        : e.code === 'APP_DEVELOPMENT_VERSION_NOT_FOUND'
          ? '平台尚未登记当前 manifest 版本。请停止并重新运行 yarn dev，让 CLI 重新登记本地开发版本。'
          : e.code === 'APP_SESSION_CSRF_REJECTED'
            ? 'Portal 与 Admin API 的本地地址不匹配，平台拒绝了换取应用会话的请求。请检查 PROXY_PORTAL_URL 和 Admin API 的 Portal 地址配置。'
      : e.code === 'DEVICE_TOKEN_INVALID' || e.code === 'APP_SESSION_AUTH_REQUIRED' || e.code === 'APP_LOGIN_REQUIRED'
        ? '请登录平台账户后重试，登录成功后应用会自动获取新的会话。'
      : e.code === 'APP_ACCOUNT_CHANGED'
        ? '平台账户已切换，Pelican 已暂停旧账户任务；请重新登录后继续。'
      : e.code === 'APP_SESSION_REFRESH_FAILED'
        ? 'Pelican 登录服务暂时不可用，请稍后重试。'
      : e.code === 'APP_SESSION_EXCHANGE_FAILED'
        ? 'Pelican 登录服务暂时不可用，请稍后重试。'
      : e.message || '请求失败，请检查平台连接和可用模型。'
  return { message, requestId: e.requestId, code: e.code }
}
function isSessionError(error: unknown) {
  const detail = errorDetail(error)
  return Boolean(detail.code && SESSION_ERROR_CODES.has(detail.code))
}
function formatDate(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false })
}
function durationLabel(milliseconds?: number) {
  if (!Number.isFinite(milliseconds) || (milliseconds || 0) < 0) return ''
  const seconds = Math.floor((milliseconds || 0) / 1000)
  if (seconds < 60) return `${seconds} 秒`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} 分钟`
  return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`
}
function runtimeActivity(task: AppFunctionTask<GenerationTaskResult>) {
  const runtime = task.runtime
  if (!runtime) return { message: task.progress?.message || '服务端正在运行；当前 Runtime 尚未提供心跳状态。' }
  const elapsed = durationLabel(runtime.elapsed_ms)
  const heartbeatAge = durationLabel(runtime.heartbeat_age_ms)
  const workerPingAge = durationLabel(runtime.worker_ping_age_ms)
  if (runtime.heartbeat_stale) return { message: `Runtime 心跳已延迟${heartbeatAge ? ` ${heartbeatAge}` : ''}；Gateway 仍将任务标记为运行中，暂时无法确认执行进程是否仍有响应。`, runtime }
  if (runtime.worker_assigned && runtime.worker_responsive === false) return { message: `Runtime Host 仍在上报，但执行 Worker 没有响应健康检测${workerPingAge ? `（最近 Worker 响应 ${workerPingAge} 前）` : ''}${elapsed ? `；已运行 ${elapsed}` : ''}。`, runtime }
  if (runtime.worker_assigned === false || runtime.phase === 'waiting_for_executor') return { message: `任务已进入 Runtime，正在等待执行 Worker 接手${elapsed ? `（已等待 ${elapsed}）` : '。'}`, runtime }
  if (runtime.phase === 'platform_request_waiting_for_headers') return { message: '正在等待模型服务响应。', runtime }
  if (runtime.phase === 'platform_response_body') return { message: `已收到响应，正在读取模型返回内容${elapsed ? `（已运行 ${elapsed}）` : ''}。`, runtime }
  return { message: task.progress?.message || `服务端正在运行，Runtime 心跳正常${elapsed ? `（已运行 ${elapsed}）` : ''}。`, runtime }
}
function isStorageScopeError(cause: unknown) {
  const detail = errorDetail(cause)
  return detail.code === 'insufficient_scope' || detail.code === 'APP_PERMISSION_DENIED' || /storage\.user|app permission is not granted/i.test(detail.message)
}
function storageReadToast(cause: unknown): ErrorDetail {
  const detail = errorDetail(cause)
  if (isStorageScopeError(cause)) {
    return {
      ...detail,
      message: '当前账户没有共享画廊的读取权限。',
    }
  }
  if (detail.code === 'APP_SESSION_AUTH_REQUIRED' || detail.code === 'DEVICE_TOKEN_INVALID' || detail.code === 'APP_SESSION_EXPIRED' || detail.code === 'APP_SESSION_INVALID' || detail.code === 'APP_SESSION_REVOKED' || detail.code === 'APP_AUTH_CHANGED') {
    return { ...detail, message: '平台会话已失效，当前没有可展示的生成结果。请重新打开应用或登录平台。' }
  }
  return { ...detail, message: `暂时无法加载画廊，稍后可以重试。${detail.message}` }
}
// Task polling should not parse every saved animation on every heartbeat.
const GalleryCard = React.memo(function GalleryCard({ item }: { item: GalleryItem }) {
  const preview = previewDocument(item.html && hasPreviewMarkup(item.html) ? item.html : extractHtml(item.raw))
  return <article className="gallery-card">
    <div className="gallery-preview">
      {preview ? <iframe
        title={`${item.model} SVG 动画预览`}
        srcDoc={preview}
        sandbox=""
        referrerPolicy="no-referrer"
        loading="lazy"
      /> : <div className="gallery-preview-empty"><Sparkles size={20}/><span>模型未返回可预览的 HTML / SVG</span></div>}
    </div>
    <div className="gallery-meta">
      <strong>模型：{item.model}</strong>
      <span>用户：{item.userName}</span>
      <span>强度：{item.reasoningEffort ? `${reasoningLabel(item.reasoningEffort)}（${item.reasoningEffort}）` : '默认'}</span>
      <time dateTime={item.generatedAt}>{formatDate(item.generatedAt)}</time>
    </div>
    <div className="gallery-actions"><span className="request-id" title={item.requestId || '请求编号'}>请求编号：{item.requestId || '-'}</span></div>
  </article>
})

export default function App() {
  const [models, setModels] = useState<Model[]>([])
  const [selectedModel, setSelectedModel] = useState('')
  const [selectedReasoning, setSelectedReasoning] = useState('')
  const [status, setStatus] = useState<'loading' | 'ready' | 'submitting' | 'tracking' | 'canceling' | 'saving' | 'success' | 'error'>('loading')
  const [toast, setToast] = useState<Toast | null>(null)
  const toastTimerRef = useRef<number | null>(null)
  const [reload, setReload] = useState(0)
  const [sessionScope, setSessionScope] = useState('')
  const sessionRevision = useRef(0)
  const trackingKeys = useRef<ReturnType<typeof generationTaskStorageKeys> | null>(null)
  const [profileStatus, setProfileStatus] = useState<ResourceStatus>('loading')
  const [profileAttempt, setProfileAttempt] = useState(0)
  const [modelStatus, setModelStatus] = useState<ResourceStatus>('loading')
  const [modelAttempt, setModelAttempt] = useState(0)
  const [galleryStatus, setGalleryStatus] = useState<ResourceStatus>('loading')
  const [galleryPage, setGalleryPage] = useState(0)
  const [galleryMore, setGalleryMore] = useState(false)
  const [galleryAttempt, setGalleryAttempt] = useState(0)
  const galleryReader = useRef<GalleryReader | null>(null)
  const galleryTarget = useRef(0)
  const latestResult = useRef<GalleryItem | null>(null)
  const sessionReady = Boolean(sessionScope) && profileStatus === 'ready'
  const [loggingIn, setLoggingIn] = useState(false)
  const [needsLogin, setNeedsLogin] = useState(false)
  const [userName, setUserName] = useState('读取中…')
  const [userEmail, setUserEmail] = useState('')
  const [gallery, setGallery] = useState<GalleryItem[]>([])
  const [activeTask, setActiveTask] = useState<StoredGenerationTask | null>(null)
  const [pendingSubmission, setPendingSubmission] = useState<PendingGenerationSubmission | null>(null)
  const [taskPlaceholder, setTaskPlaceholder] = useState<TaskPlaceholder | null>(null)
  const activeTaskRef = useRef(activeTask)
  const pendingSubmissionRef = useRef(pendingSubmission)
  const activeTaskIdRef = useRef<string | null>(activeTask?.taskId || null)
  const currentUserIdRef = useRef('')
  const submissionInFlightRef = useRef<string | null>(null)
  const submissionAbortRef = useRef<AbortController | null>(null)

  function dismissToast() {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current)
      toastTimerRef.current = null
    }
    setToast(null)
  }
  function showToast(detail: ErrorDetail, kind: Toast['kind'], persistent = false) {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = null
    const id = Date.now() + Math.floor(Math.random() * 1000)
    setToast({ ...detail, id, kind })
    const requiresLogin = Boolean(detail.code && AUTH_ERROR_CODES.has(detail.code))
    if (!requiresLogin && !persistent) {
      toastTimerRef.current = window.setTimeout(() => {
        setToast(current => current?.id === id ? null : current)
        toastTimerRef.current = null
      }, kind === 'error' ? 9000 : 5000)
    }
  }
  function showError(cause: unknown) { showToast(errorDetail(cause), 'error') }
  const canInteractiveLogin = app.auth.loginMode === 'app' || (!import.meta.env.DEV && !electronHost)

  function saveActiveTask(value: typeof activeTask) {
    activeTaskRef.current = value
    activeTaskIdRef.current = value?.taskId || null
    if (trackingKeys.current) writeStoredGenerationTask(taskTrackingStorage(), trackingKeys.current.activeTask, value)
    setActiveTask(value)
    if (!value && !pendingSubmissionRef.current) setTaskPlaceholder(null)
  }

  function savePendingSubmission(value: typeof pendingSubmission) {
    pendingSubmissionRef.current = value
    if (trackingKeys.current) writePendingGenerationSubmission(taskTrackingStorage(), trackingKeys.current.pendingSubmission, value)
    setPendingSubmission(value)
    if (!value && !activeTaskRef.current) setTaskPlaceholder(null)
  }

  async function submitPendingGeneration(submission: NonNullable<typeof pendingSubmission>, recovering = false) {
    if (submissionInFlightRef.current || !sessionReady || submission.userId !== currentUserIdRef.current) return
    submissionInFlightRef.current = submission.requestId
    const controller = new AbortController()
    submissionAbortRef.current = controller
    setStatus('submitting')
    setTaskPlaceholder({ phase: 'submitting', message: recovering ? '正在安全恢复上次提交…' : '正在提交到服务端…' })
    try {
      const submitted = await requestTask<GenerationTaskResult>('', {
        method: 'POST',
        headers: { 'X-Request-ID': submission.requestId, 'Idempotency-Key': submission.requestId },
        body: JSON.stringify(submission.submission),
        signal: controller.signal,
      })
      if (controller.signal.aborted || submissionAbortRef.current !== controller) return
      const taskId = submitted.task?.id
      if (!taskId) throw Object.assign(new Error('Gateway 未返回任务编号。'), { code: 'APP_RUNTIME_INVALID_TASK' })
      const payload = submission.submission.payload
      saveActiveTask({ taskId, requestId: submission.requestId, userId: submission.userId,
        model: payload.model, modelName: payload.model_name, reasoningEffort: payload.reasoning_effort })
      if (pendingSubmissionRef.current?.requestId === submission.requestId) savePendingSubmission(null)
      setStatus('tracking')
      setTaskPlaceholder({
        phase: submitted.task.status === 'queued' ? 'queued' : 'running',
        message: submitted.task.status === 'queued' ? '已提交，正在等待服务端开始…' : '服务端正在生成…',
      })
    } catch (cause) {
      if (controller.signal.aborted) return
      const error = cause as AppSdkError & { status?: number; statusCode?: number }
      const statusCode = error.statusCode || error.status
      const detail = errorDetail(cause)
      if (isSessionError(cause)) { endSession(detail); return }
      if (statusCode && statusCode >= 400 && statusCode < 500 && statusCode !== 408 && statusCode !== 429) {
        if (pendingSubmissionRef.current?.requestId === submission.requestId) savePendingSubmission(null)
        setStatus('error')
        showError({ ...detail, requestId: detail.requestId || submission.requestId })
        return
      }
      setStatus('error')
      setTaskPlaceholder({ phase: 'unconfirmed', message: '提交结果待确认，原模型和思考强度已保留。' })
      showToast({ message: '未收到提交回执。点击“继续确认原任务”将使用原请求编号。', code: detail.code, requestId: detail.requestId || submission.requestId }, 'info')
    } finally {
      if (submissionAbortRef.current === controller) {
        submissionInFlightRef.current = null
        submissionAbortRef.current = null
      }
    }
  }

  useEffect(() => () => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
    submissionAbortRef.current?.abort()
  }, [])

  function detachSession() {
    sessionRevision.current++
    submissionAbortRef.current?.abort()
    submissionInFlightRef.current = null
    submissionAbortRef.current = null
    galleryReader.current?.dispose()
    galleryReader.current = null
    latestResult.current = null
    trackingKeys.current = null
    currentUserIdRef.current = ''
    activeTaskRef.current = null
    activeTaskIdRef.current = null
    pendingSubmissionRef.current = null
    setActiveTask(null)
    setPendingSubmission(null)
    setTaskPlaceholder(null)
    setSessionScope('')
    setModels([])
    setSelectedModel('')
    setSelectedReasoning('')
    setUserName('登录信息不可用')
    setUserEmail('')
    setGallery([])
    setGalleryMore(false)
    setGalleryPage(0)
    setProfileStatus('loading')
    setModelStatus('loading')
    setGalleryStatus('loading')
  }

  function endSession(detail: ErrorDetail) {
    detachSession()
    setNeedsLogin(Boolean(canInteractiveLogin && detail.code && SESSION_ERROR_CODES.has(detail.code) && detail.code !== 'APP_ACCOUNT_CHANGED'))
    setStatus('error')
    showToast(detail, 'error', true)
  }

  useEffect(() => {
    const sessionEnded = (event: Event) => {
      const detail = (event as CustomEvent<{ appId?: string; code?: string }>).detail
      if (detail?.appId !== appManifest.id) return
      endSession({
        code: detail.code,
        message: detail.code === 'APP_ACCOUNT_CHANGED'
          ? '平台账户已切换，已暂停原账户的任务跟踪。请重新登录。'
          : '登录状态已失效，请重新登录后继续。',
      })
    }
    window.addEventListener('proxy-app:session-ended', sessionEnded)
    return () => window.removeEventListener('proxy-app:session-ended', sessionEnded)
  }, [])

  // Remove results written by older builds. The current app never reads or
  // writes gallery data from browser storage; results come only from the KV API.
  useEffect(() => {
    try {
      if (typeof localStorage === 'undefined') return
      for (let index = localStorage.length - 1; index >= 0; index -= 1) {
        const key = localStorage.key(index)
        if (key === 'pelican:gallery:v1' || key === 'pelican:gallery:deleted:v1' || key?.startsWith('pelican:results:')) localStorage.removeItem(key)
      }
    } catch { /* Old cache cleanup is best effort. */ }
  }, [])

  useEffect(() => {
    const revision = ++sessionRevision.current
    setStatus('loading')
    setUserName('读取中…')
    app.platform.createSession().then(session => {
      if (revision !== sessionRevision.current) return
      if (session.app_version !== appManifest.version) throw new AppSdkError('APP_SESSION_VERSION_MISMATCH', '应用版本已更新，请重新打开应用。')
      if (!session.account_scope) throw new AppSdkError('APP_LOGIN_REQUIRED', '请先登录平台账户。')
      setNeedsLogin(false)
      setSessionScope(session.account_scope)
      setStatus('ready')
    }).catch(cause => {
      if (revision === sessionRevision.current) endSession(errorDetail(cause))
    })
    return () => { sessionRevision.current++ }
  }, [reload])

  useEffect(() => {
    if (!sessionScope) return
    let active = true
    const revision = sessionRevision.current
    setModelStatus('loading')
    app.api.request('/models').then(value => {
      if (!active || revision !== sessionRevision.current) return
      const available = modelsOf(value).filter(isTextModel).filter((item, index, all) => modelId(item) && all.findIndex(other => modelId(other) === modelId(item)) === index)
      if (!available.length) throw new Error('当前账户没有可用的文本模型。')
      setModels(available)
      setSelectedModel(modelId(available[0]))
      setSelectedReasoning(defaultReasoningLevel(available[0]))
      setModelStatus('ready')
    }).catch(cause => {
      if (!active || revision !== sessionRevision.current) return
      if (isSessionError(cause)) { endSession(errorDetail(cause)); return }
      setModelStatus('error')
      showError(cause)
    })
    return () => { active = false }
  }, [sessionScope, modelAttempt])

  useEffect(() => {
    if (!sessionScope) return
    let active = true
    const revision = sessionRevision.current
    setProfileStatus('loading')
    app.user.getProfile().then(value => {
      if (!active || revision !== sessionRevision.current) return
      const profile = value as UserProfile
      if (!profile?.id) throw new Error('账户标识未返回。')
      currentUserIdRef.current = profile.id
      setUserName(profile.name || profile.username || profile.email || profile.id)
      setUserEmail(profile.email || '')
      const restored = restoreGenerationTracking(taskTrackingStorage(), appManifest.id, appManifest.version, sessionScope, profile.id)
      trackingKeys.current = restored.keys
      activeTaskRef.current = restored.activeTask
      activeTaskIdRef.current = restored.activeTask?.taskId || null
      setActiveTask(restored.activeTask)
      pendingSubmissionRef.current = restored.pendingSubmission
      setPendingSubmission(restored.pendingSubmission)
      if (restored.activeTask) {
        if (restored.pendingSubmission?.requestId === restored.activeTask.requestId) savePendingSubmission(null)
        setTaskPlaceholder({ phase: 'checking', message: '正在恢复服务端任务…' })
      } else if (restored.pendingSubmission) {
        setTaskPlaceholder({ phase: 'unconfirmed', message: '上次提交尚未确认，可继续查询原任务。' })
      }
      setProfileStatus('ready')
    }).catch(cause => {
      if (!active || revision !== sessionRevision.current) return
      if (isSessionError(cause)) { endSession(errorDetail(cause)); return }
      setProfileStatus('error')
      setUserName('账户暂不可用')
      showToast({ ...errorDetail(cause), message: '未能确认账户，已保留任务记录。请重新读取账户以继续。' }, 'error')
    })
    return () => { active = false }
  }, [sessionScope, profileAttempt])

  async function loadGalleryPage(reader: GalleryReader, page: number) {
    setGalleryStatus('loading')
    galleryTarget.current = page
    try {
      const result = await reader.read(page)
      if (!result || galleryReader.current !== reader || galleryTarget.current !== page) return
      setGallery(result.items)
      setGalleryMore(result.hasMore)
      setGalleryPage(page)
      setGalleryStatus('ready')
    } catch (cause) {
      if (galleryReader.current !== reader || galleryTarget.current !== page) return
      if (isSessionError(cause)) { endSession(errorDetail(cause)); return }
      setGalleryStatus('error')
      showToast(storageReadToast(cause), 'error')
    }
  }

  useEffect(() => {
    if (!sessionScope) return
    const reader = createGalleryReader(app.sharedStorage, latestResult.current)
    galleryReader.current = reader
    void loadGalleryPage(reader, 0)
    return () => {
      reader.dispose()
      if (galleryReader.current === reader) galleryReader.current = null
    }
  }, [sessionScope, galleryAttempt])

  useEffect(() => {
    if (!sessionReady || !activeTask) return
    if (activeTask.userId && activeTask.userId !== currentUserIdRef.current) return
    const controller = new AbortController()
    let active = true

    const track = async () => {
      let retryDelay = 1200
      setStatus('tracking')
      setTaskPlaceholder(current => current || { phase: 'checking', message: '正在查询服务端任务…' })

      while (active && !controller.signal.aborted) {
        try {
          const response = await requestTask<GenerationTaskResult>(`/${encodeURIComponent(activeTask.taskId)}`, { signal: controller.signal })
          if (!active || controller.signal.aborted || activeTaskIdRef.current !== activeTask.taskId) return
          const task = response.task
          if (task.status === 'queued' || task.status === 'running') {
            const progress = task.progress
            const activity = task.status === 'running' ? runtimeActivity(task) : null
            setTaskPlaceholder({
              phase: task.status,
              message: activity?.message || progress?.message || (task.status === 'queued' ? '正在等待服务端开始…' : '服务端正在生成…'),
              ...(typeof progress?.percent === 'number' && Number.isFinite(progress.percent) ? { percent: Math.max(0, Math.min(100, progress.percent)) } : {}),
              ...(activity?.runtime ? { runtime: { elapsed_ms: activity.runtime.elapsed_ms, heartbeat_age_ms: activity.runtime.heartbeat_age_ms, heartbeat_stale: activity.runtime.heartbeat_stale } } : {}),
            })
            retryDelay = 1200
            await waitForTaskPoll(controller.signal, retryDelay)
            continue
          }

          if (task.status === 'canceled') {
            if (activeTaskIdRef.current === activeTask.taskId) {
              saveActiveTask(null)
              setStatus('ready')
              showToast({ message: 'Gateway 任务已取消。', requestId: activeTask.requestId }, 'info')
            }
            return
          }
          if (task.status === 'failed') {
            if (activeTaskIdRef.current === activeTask.taskId) {
              saveActiveTask(null)
              setStatus('error')
              showError({ message: task.error?.message || 'Gateway 任务执行失败。', code: task.error?.code || 'TASK_FAILED', requestId: activeTask.requestId })
            }
            return
          }

          const completedResult = task.result
          if (!completedResult?.saved) {
            if (activeTaskIdRef.current === activeTask.taskId) {
              saveActiveTask(null)
              setStatus('error')
              showError({ message: 'Gateway 任务没有确认画廊结果。', code: 'APP_RUNTIME_EMPTY_RESULT', requestId: activeTask.requestId })
            }
            return
          }

          setStatus('saving')
          setTaskPlaceholder({ phase: 'saving', message: '生成完成，正在载入结果…', percent: 100 })
          const itemId = completedResult.item_id || activeTask.taskId
          try {
            const savedEntry = await app.sharedStorage.getEntry<GalleryItem>(`${GALLERY_PREFIX}${itemId}`)
            if (!active || activeTaskIdRef.current !== activeTask.taskId) return
            const savedItem = galleryItemFromEntry(savedEntry)
            if (savedItem?.id === itemId) {
              latestResult.current = savedItem
              setGallery(current => mergeGalleryItems([savedItem], current).slice(0, GALLERY_PAGE_SIZE))
              setGalleryAttempt(attempt => attempt + 1)
              setStatus('success')
              showToast({ message: '服务端生成完成，结果已保存。', requestId: completedResult.request_id || activeTask.requestId }, 'success')
            } else {
              setStatus('success')
              showToast({ message: '任务已完成并保存，但共享画廊暂时无法读取结果。刷新页面后重试。', requestId: completedResult.request_id || activeTask.requestId }, 'info')
            }
          } catch (cause) {
            if (!active || activeTaskIdRef.current !== activeTask.taskId) return
            const detail = errorDetail(cause)
            if (isSessionError(cause)) { endSession(detail); return }
            setStatus('success')
            showToast({ message: `任务已完成，结果已保存；暂时无法刷新画廊：${detail.message}`, code: detail.code, requestId: detail.requestId || completedResult.request_id || activeTask.requestId }, 'info')
          }
          if (activeTaskIdRef.current === activeTask.taskId) saveActiveTask(null)
          return
        } catch (cause) {
          if (!active || controller.signal.aborted) return
          const error = cause as AppSdkError & { status?: number; statusCode?: number }
          const detail = errorDetail(cause)
          if (isSessionError(cause)) { endSession(detail); return }
          if (detail.code === 'TASK_NOT_FOUND' || error.statusCode === 404 || error.status === 404) {
            if (activeTaskIdRef.current === activeTask.taskId) {
              saveActiveTask(null)
              setStatus('error')
              showError({ ...detail, message: 'Gateway 中已找不到此任务；请重新提交生成。', requestId: detail.requestId || activeTask.requestId })
            }
            return
          }
          setTaskPlaceholder({ phase: 'retrying', message: '任务仍在服务端运行；正在重试连接…' })
          try {
            await waitForTaskPoll(controller.signal, retryDelay)
          } catch {
            return
          }
          retryDelay = Math.min(retryDelay * 2, 10_000)
        }
      }
    }

    void track()
    return () => {
      active = false
      controller.abort()
    }
  }, [activeTask, sessionReady])

  async function cancelGeneration() {
    const current = activeTask
    if (!current || !sessionReady) return
    const revision = sessionRevision.current
    setStatus('canceling')
    setTaskPlaceholder({ phase: 'canceling', message: '正在请求取消任务…' })
    try {
      const response = await requestTask(`/${encodeURIComponent(current.taskId)}/cancel`, { method: 'POST' })
      if (revision !== sessionRevision.current || activeTaskIdRef.current !== current.taskId) return
      if (response.task.status === 'canceled') {
        saveActiveTask(null)
        setStatus('ready')
        showToast({ message: 'Gateway 已确认任务取消。', requestId: current.requestId }, 'info')
        return
      }
      setStatus('tracking')
      setTaskPlaceholder({ phase: 'running', message: '任务仍在执行，正在同步最新状态…' })
      showToast({ message: '任务已进入其他终态，正在同步最终结果。', requestId: current.requestId }, 'info', true)
    } catch (cause) {
      if (revision !== sessionRevision.current || activeTaskIdRef.current !== current.taskId) return
      if (isSessionError(cause)) { endSession(errorDetail(cause)); return }
      setStatus('tracking')
      setTaskPlaceholder({ phase: 'running', message: '暂时无法确认取消；仍在跟踪服务端任务…' })
      const detail = errorDetail(cause)
      showToast({ message: `暂时无法确认取消结果，仍在跟踪 Gateway 任务：${detail.message}`, code: detail.code, requestId: detail.requestId || current.requestId }, 'info', true)
    }
  }

  function generate() {
    if (!sessionReady || activeTaskIdRef.current || submissionInFlightRef.current) return
    dismissToast()
    const pending = pendingSubmissionRef.current
    if (pending) {
      void submitPendingGeneration(pending, true)
      return
    }
    if (!selectedModel || !currentUserIdRef.current) return
    const requestId = newRequestId()
    const selected = models.find(item => modelId(item) === selectedModel)
    const submission = {
      requestId,
      userId: currentUserIdRef.current,
      submission: generationTaskSubmission(selectedModel, selected?.display_name || selected?.name || selectedModel,
        selectedReasoning || defaultReasoningLevel(selected), requestId),
    }
    savePendingSubmission(submission)
    void submitPendingGeneration(submission)
  }

  async function loginPlatform() {
    if (loggingIn) return
    setLoggingIn(true)
    dismissToast()
    try {
      await app.auth.login()
      detachSession()
      setReload(value => value + 1)
    } catch (cause) {
      setStatus('error')
      showError(cause)
    } finally {
      setLoggingIn(false)
    }
  }

  const savedPayload = activeTask ? undefined : pendingSubmission?.submission.payload
  const taskModelId = activeTask ? activeTask.model || '' : savedPayload?.model || selectedModel
  const taskModelName = activeTask?.modelName || savedPayload?.model_name
    || models.find(item => modelId(item) === taskModelId)?.display_name
    || models.find(item => modelId(item) === taskModelId)?.name
    || taskModelId
  const taskRequestId = activeTask?.requestId || pendingSubmission?.requestId
  const locked = Boolean(activeTask || pendingSubmission) || loggingIn || !sessionReady
  const modelOptions = models.map(item => ({ value: modelId(item), label: item.display_name || item.name || modelId(item), description: modelId(item) }))
  if (taskModelId && !modelOptions.some(item => item.value === taskModelId)) {
    modelOptions.unshift({ value: taskModelId, label: taskModelName, description: taskModelId })
  }
  const effort = activeTask ? activeTask.reasoningEffort ?? '' : savedPayload?.reasoning_effort ?? selectedReasoning
  const efforts = reasoningLevels(models.find(item => modelId(item) === taskModelId))
  if (effort && !efforts.includes(effort)) efforts.push(effort)
  const connecting = status === 'loading' || Boolean(sessionScope && (profileStatus === 'loading' || (modelStatus === 'loading' && !activeTask && !pendingSubmission)))
  const busy = loggingIn || connecting || status === 'submitting' || status === 'canceling' || status === 'saving'
  const action = !sessionScope ? 'session' : profileStatus === 'error' ? 'profile' : activeTask ? 'cancel'
    : pendingSubmission ? 'confirm' : modelStatus === 'error' || !selectedModel ? 'models' : 'generate'
  const actionLabels = {
    session: needsLogin ? '登录平台' : '重新连接', profile: '重新读取账户', cancel: '取消任务', confirm: '继续确认原任务', models: '重新加载模型', generate: '生成动画',
  }
  const busyLabel = loggingIn ? '登录中' : status === 'submitting' ? '提交中' : status === 'canceling' ? '取消中' : status === 'saving' ? '载入结果中' : '连接中'
  function runAction() {
    if (busy) return
    dismissToast()
    switch (action) {
      case 'session':
        if (needsLogin) void loginPlatform()
        else setReload(value => value + 1)
        break
      case 'profile': setProfileAttempt(value => value + 1); break
      case 'models': setModelAttempt(value => value + 1); break
      case 'cancel': void cancelGeneration(); break
      default: generate()
    }
  }
  const galleryBusy = galleryStatus === 'loading' && Boolean(sessionScope || status === 'loading')
  function changePage(page: number) {
    if (galleryReader.current && !galleryBusy) void loadGalleryPage(galleryReader.current, page)
  }
  return <div className="app-shell">
    {toast && <div className={`toast toast-${toast.kind}`} role={toast.kind === 'error' ? 'alert' : 'status'} aria-live={toast.kind === 'error' ? 'assertive' : 'polite'}><div className="toast-icon">{toast.kind === 'error' ? <AlertCircle size={17}/> : toast.kind === 'success' ? <CheckCircle2 size={17}/> : <Info size={17}/>}</div><div className="toast-copy"><strong>{toast.message}</strong>{toast.requestId && <small>请求编号：{toast.requestId}</small>}{toast.code && <small>错误代码：{toast.code}</small>}</div>{canInteractiveLogin && toast.code && AUTH_ERROR_CODES.has(toast.code) && <button className="login-button" onClick={loginPlatform} disabled={loggingIn}>{loggingIn ? <><Loader2 size={15} className="spin"/>授权中</> : '登录平台'}</button>}<button className="toast-close" onClick={dismissToast} aria-label="关闭提示"><X size={15}/></button></div>}
    <header className="topbar"><div className="brand"><span className="brand-mark"><Feather size={20}/></span><div><strong>Pelican Probe</strong><small>LLM-GATEWAY OBSERVER</small></div></div><div className="account-chip" title="当前登录平台账户"><span className="account-avatar">{userName.slice(0, 1).toUpperCase()}</span><span className="account-chip-copy"><strong>{userName}</strong><small>{userEmail || '当前平台账户'}</small></span></div></header>
    <main className="main">
      <section className="intro">
        <div>
          <span className="eyebrow">PELICAN / HTML / SVG</span>
          <h1>鹈鹕骑车动画测试</h1>
          <p>所有模型使用同一道题目，生成的动画会进入共享画廊，供所有用户查看。</p>
        </div>
      </section>
      <section className="control-panel compact-control">
        <div className="control-row">
          <label className="model-select"><span>选择模型</span>
            <AppSelect value={taskModelId} options={modelOptions} onChange={value => {
              const next = models.find(item => modelId(item) === value)
              setSelectedModel(value)
              setSelectedReasoning(defaultReasoningLevel(next))
              dismissToast()
            }} disabled={locked || modelStatus !== 'ready'} placeholder={activeTask && !taskModelId ? '原任务未记录模型' : modelStatus === 'loading' && sessionScope ? '正在读取模型…' : '暂无可用模型'} ariaLabel="选择模型" />
          </label>
          {efforts.length > 0 && <label className="model-select model-strength"><span>思考强度</span>
            <AppSelect value={effort} options={efforts.map(level => ({ value: level, label: reasoningLabel(level), description: level }))}
              onChange={value => { setSelectedReasoning(value); dismissToast() }} disabled={locked} placeholder="默认" ariaLabel="思考强度" />
          </label>}
          <button className={`generate-button ${activeTask ? 'cancel' : ''}`} onClick={runAction} disabled={busy}
            aria-busy={busy} title={action === 'confirm' ? `确认 ${taskModelName} 的原任务，沿用请求编号 ${taskRequestId}` : actionLabels[action]}>
            {busy ? <Loader2 size={17} className="spin"/> : activeTask ? <X size={17}/> : action === 'generate' ? <Send size={17}/> : <RefreshCw size={17}/>}
            {busy ? busyLabel : actionLabels[action]}
          </button>
        </div>
      </section>
      <section className="gallery-section" aria-busy={galleryBusy}>
        <div className="gallery-heading">
          <div><span className="eyebrow">HTML / SVG</span><h2>共享画廊</h2></div>
          <div className="gallery-controls">
            {!!gallery.length && <span className="gallery-count">本页 {gallery.length} 条</span>}
            <button type="button" disabled={!sessionScope || galleryBusy} onClick={() => {
              dismissToast()
              if (galleryStatus === 'error') changePage(galleryTarget.current)
              else {
                latestResult.current = null
                setGalleryAttempt(value => value + 1)
              }
            }} aria-label={galleryStatus === 'error' ? '重试加载画廊' : '刷新画廊'}>
              <RefreshCw size={15} className={galleryBusy ? 'spin' : ''}/>{galleryStatus === 'error' ? '重试' : '刷新'}
            </button>
          </div>
        </div>
        {gallery.length || taskPlaceholder ? <div className="gallery-grid">
          {taskPlaceholder && <GalleryTaskPlaceholder task={taskPlaceholder} requestId={taskRequestId} model={taskModelName} />}
          {gallery.map(item => <GalleryCard key={item.id} item={item} />)}
        </div> : <div className="gallery-empty">
          {galleryBusy ? <Loader2 className="spin" size={22} aria-label="载入画廊"/> : <>
            <Sparkles size={22}/>
            <span>{!sessionScope ? '登录后查看共享画廊' : galleryStatus === 'error' ? '画廊暂时无法加载' : '还没有作品，生成第一段动画吧'}</span>
          </>}
        </div>}
        {(galleryPage > 0 || galleryMore) && <nav aria-label="画廊分页" className="gallery-pagination">
          <button type="button" disabled={galleryBusy || galleryPage === 0} onClick={() => changePage(galleryPage - 1)}>上一页</button>
          <span aria-live="polite">第 {galleryPage + 1} 页</span>
          <button type="button" disabled={galleryBusy || !galleryMore} onClick={() => changePage(galleryPage + 1)}>下一页</button>
        </nav>}
      </section>
      <footer><CheckCircle2 size={14}/> 任务在服务端执行，关闭页面后仍可继续。<span className="runtime-mode">Gateway → Runtime Host</span></footer>
    </main>
  </div>
}
