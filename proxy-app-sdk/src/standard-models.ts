import type { ApplicationMediaAssetApi } from './media-assets.js'

export type StandardTarget = { model: string; variant?: string; workflow_id?: never } |
  { model: string; workflow_id: string; variant?: never }
export type StandardSelection = { mode: 'auto' } | { mode: 'pinned' | 'curated'; targets: readonly StandardTarget[] }
export type StandardExecution = 'gpu_only'
export type StandardRole = 'first_frame' | 'last_frame' | 'reference_image' | 'reference_audio' | 'reference_video' | 'source_image' | 'source_video'
export type StandardReference = { role: StandardRole; asset_id: string }
type Reference<Role extends StandardRole> = { role: Role; asset_id: string }
type Options = { selection?: StandardSelection; execution?: StandardExecution }
type ImageOutput = { count?: number; format?: 'png' | 'jpeg' | 'webp' } & (
  | { size?: string; aspect_ratio?: never; resolution_tier?: never }
  | { size?: never; aspect_ratio?: string; resolution_tier?: string }
)

export type StandardImageInput = Options & { standard_model: 'image@1' } & (
  | { operation?: 'generation'; prompt: string; references?: readonly []; output?: ImageOutput }
  | { operation?: 'edit'; prompt: string; references: readonly Reference<'reference_image'>[]; output?: ImageOutput }
  | { operation: 'cutout'; prompt?: never; references: readonly [Reference<'source_image'>]; output?: { format?: 'png'; return_mask?: boolean } }
  | { operation: 'upscale'; prompt?: never; references: readonly [Reference<'source_image'>]; output?: { format?: 'png'; scale?: 4 } }
  | { operation: 'layer_decompose'; prompt?: never; references: readonly [Reference<'source_image'>]; output?: { format?: 'png'; layer_count?: 2 | 3 | 4 } }
)

export type StandardVideoInput = Options & { standard_model: 'video@1' } & (
  | { operation?: 'generation'; prompt: string
      references?: readonly Reference<Exclude<StandardRole, 'source_image' | 'source_video'>>[]
      output?: { duration_s?: number; resolution?: string; aspect_ratio?: string; audio?: 'silent' | 'generated'; format?: 'mp4' | 'mov' } }
  | { operation: 'upscale'; prompt?: never; references: readonly [Reference<'source_video'>]; output?: { scale?: 2 | 3 | 4; format?: 'mp4' } }
)

export type StandardAudioInput = Options & { standard_model: 'audio@1'; operation: 'music'; references?: readonly [] } & (
  | { output: { audio_mode: 'song'; format?: 'mp3' }; prompt?: string; lyrics: string }
  | { output: { audio_mode: 'instrumental'; format?: 'mp3' }; prompt: string; lyrics?: never }
)

export type Model3DInput = Options & {
  standard_model: 'model3d@1'
  operation?: 'generation'
  references: readonly [{ role: 'reference_image'; asset_id: string }]
  output?: { representation?: 'mesh'; appearance?: 'geometry'; format?: 'glb' }
  prompt?: never
}
export type Model3DAsset = StandardAsset & {
  asset_id: string; role: 'mesh'; asset_type: 'model3d'; content_type: 'model/gltf-binary'
  sha256: string; size_bytes: number
  metadata: { format: 'glb'; representation: 'mesh'; appearance: 'geometry'; scale_source: 'normalized'; vertices: number; triangles: number; closed_surface: true; mesh_components: number }
}
export type StandardInput = Model3DInput | StandardImageInput | StandardVideoInput | StandardAudioInput
export type StandardBinding = {
  standard_model: StandardInput['standard_model']; model: string; variant: string
  operation: string; parameters: Record<string, unknown>
  execution?: StandardExecution; proof?: string; expires_at?: string
}
export type StandardQuote = {
  known: boolean; amount: number | null; currency?: string; reason_code?: string; may_change: boolean
  binding?: StandardBinding
}
export type StandardAsset = {
  asset_id: string; role?: string; index?: number; width?: number; height?: number
  format?: string; content_type?: string
}
export type StandardTask = {
  task_id: string; standard_model: StandardInput['standard_model']; status: string; can_cancel?: boolean; model?: string
  operation?: StandardInput['operation']; layer_count?: number
  assets: (StandardAsset | Model3DAsset)[]; error?: unknown
}

type MediaResponse = {
  id?: string; task_id?: string; status?: string; error?: unknown; asset_id?: string; can_cancel?: boolean
  operation?: StandardInput['operation']; layer_count?: number
  data?: Partial<StandardAsset>[]
  standard_model?: string; model?: string; object?: string; assets?: Model3DAsset[]
}
type TaskIntent = Pick<StandardTask, 'operation' | 'layer_count' | 'model'>
type TaskKey = Pick<StandardTask, 'standard_model' | 'task_id'> & TaskIntent

function identifier(value: string) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(value)) throw new Error('Invalid task, asset or submission ID')
  return value
}
const meshOutput = { format: 'glb', representation: 'mesh', appearance: 'geometry' } as const
const meshParameters = { output_format: 'glb', representation: 'mesh', appearance: 'geometry' } as const
const isRelease = (id: unknown): id is string => validKey(id) && !/^api-/i.test(id)

function meshAsset(a: Model3DAsset) {
  const meta = a?.metadata
  if (!a || a.asset_type !== 'model3d' || a.role !== 'mesh' || a.content_type !== 'model/gltf-binary' ||
      !Number.isSafeInteger(a.size_bytes) || a.size_bytes < 32 || a.size_bytes > 32 * 1024 * 1024 ||
      !/^[a-f0-9]{64}$/.test(a.sha256) || meta?.appearance !== 'geometry' || meta.format !== 'glb' ||
      meta.representation !== 'mesh' || meta.scale_source !== 'normalized' ||
      meta.closed_surface !== true || !Number.isSafeInteger(meta.mesh_components) || meta.mesh_components < 1 || meta.mesh_components > 64 ||
      !Number.isSafeInteger(meta.vertices) || meta.vertices < 256 || meta.vertices > 800000 ||
      !Number.isSafeInteger(meta.triangles) || meta.triangles < 512 || meta.triangles > 1000000 ||
      a.size_bytes < 28 + 24 * meta.vertices + 12 * meta.triangles) {
    throw new Error('Invalid 3D mesh receipt')
  }
  identifier(a.asset_id)
  return a
}

function task(standard_model: StandardInput['standard_model'], res: MediaResponse, intent: TaskIntent = {}): StandardTask {
  if (standard_model === 'model3d@1') {
    const task_id = identifier(res.id || '')
    if (res.standard_model !== standard_model || res.model !== 'model3d-generation' ||
        res.object !== 'model3d_task' || !res.status || (res.status === 'completed' &&
        (!Array.isArray(res.assets) || res.assets.length !== 1))) {
      throw Object.assign(new Error('Invalid 3D task or missing durable mesh'), { task_id })
    }
    const assets = res.status === 'completed' ? [meshAsset(res.assets![0])] : []
    const can_cancel = res.status === 'queued' && res.can_cancel === true
    return { task_id, standard_model, status: res.status, assets, error: res.error, can_cancel }
  }
  const task_id = identifier(res.task_id || res.id || '')
  const invalid = (message: string): never => { throw Object.assign(new Error(message), { task_id }) }
  const status = res.status || (res.data?.length || res.asset_id ? 'completed' : 'unknown')
  if (standard_model === 'image@1' && (intent.model === nativeImageModel || res.model === nativeImageModel)) {
    const operation = res.operation
    if (res.model !== nativeImageModel || res.object !== 'image_task' || !res.status ||
        (operation !== 'generation' && operation !== 'edit') || intent.operation && operation !== intent.operation) {
      return invalid('Invalid GPU image task')
    }
    const assets: StandardAsset[] = []
    if (status === 'completed') {
      const image = res.data?.[0]
      if (!Array.isArray(res.data) || res.data.length !== 1 || !image?.asset_id ||
          image.width !== 1024 || image.height !== 1024 || image.content_type !== 'image/png') {
        return invalid('Invalid GPU image receipt')
      }
      assets.push({ asset_id: identifier(image.asset_id), width: 1024, height: 1024, format: 'png', content_type: 'image/png' })
    }
    return { standard_model, model: nativeImageModel, operation, task_id, status, assets, error: res.error }
  }
  if (standard_model === 'audio@1') {
    if (res.object !== 'music_task' || res.model !== 'minimax-music-3.0' || !res.status) invalid('Invalid music task')
    const assets: StandardAsset[] = []
    if (status === 'completed') {
      const item = res.data?.[0]
      if (res.data?.length !== 1 || !item?.asset_id || res.asset_id !== item.asset_id ||
          item.format !== 'mp3' || !['audio/mpeg', 'audio/mp3'].includes(item.content_type || '')) return invalid('Invalid MP3 receipt')
      assets.push({ asset_id: identifier(item.asset_id), role: 'music', format: 'mp3', content_type: item.content_type })
    }
    return { standard_model, operation: 'music', task_id, status, assets, error: res.error }
  }
  if (standard_model === 'image@1' && (intent.operation === 'layer_decompose' || res.operation === 'layer_decompose' || res.model === 'image-layer-decompose')) {
    const count = intent.layer_count ?? res.layer_count
    if (res.model !== 'image-layer-decompose' || res.operation !== 'layer_decompose' || !res.status ||
        (res.layer_count !== undefined && res.layer_count !== count) || ![2, 3, 4].includes(count ?? 0)) return invalid('Invalid layer task')
    const assets: StandardAsset[] = []
    if (status === 'completed') {
      if (!Array.isArray(res.data) || res.data.length !== count) return invalid('Incomplete image layers')
      const ids = new Set<string>()
      for (const [index, item] of [...res.data].sort((a,b) => (a.index ?? -1) - (b.index ?? -1)).entries()) {
        if (!item.asset_id || ids.has(item.asset_id) || item.role !== 'layer' || item.index !== index ||
            !Number.isSafeInteger(item.width) || !Number.isSafeInteger(item.height) || (item.width ?? 0) < 1 || (item.height ?? 0) < 1 ||
            (index && (item.width !== assets[0].width || item.height !== assets[0].height)) ||
            item.content_type !== 'image/png') return invalid('Invalid image layer receipt')
        ids.add(item.asset_id)
        assets.push({ asset_id: identifier(item.asset_id), role: 'layer', index, width: item.width, height: item.height, content_type: 'image/png' })
      }
    }
    return { standard_model, operation: 'layer_decompose', layer_count: count, task_id, status, assets, error: res.error }
  }
  const upscale = standard_model === 'video@1' && (intent.operation === 'upscale' || res.model === 'video-upscale')
  if (upscale && (res.model !== 'video-upscale' || res.object !== 'video' || !res.status)) invalid('Invalid video upscale task')
  const assets = standard_model === 'video@1' ? (res.asset_id ? [{ asset_id: identifier(res.asset_id) }] : []) :
    (res.data || []).flatMap(i => i.asset_id ? [{ asset_id: identifier(i.asset_id), role: i.role }] : [])
  if (status === 'completed' && !assets.length) invalid('Missing durable output asset')
  return { standard_model, task_id, status, assets, error: res.error, ...(upscale ? { operation: 'upscale' as const } : {}) }
}

const validKey = (key: unknown): key is string =>
  typeof key === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(key)

function validateSelection(selection: StandardSelection | undefined, mesh: boolean) {
  if (selection === undefined) return
  if (!selection || Object.keys(selection).some(k => k !== 'mode' && k !== 'targets')) {
    throw new Error('Invalid standard selection')
  }
  if (selection.mode === 'auto') {
    if ('targets' in selection) throw new Error('auto does not accept targets')
    return
  }
  if (!['curated', 'pinned'].includes(selection.mode) || !Array.isArray(selection.targets) ||
      !selection.targets.length || selection.targets.length > (selection.mode === 'pinned' ? 1 : 8)) {
    throw new Error('Expected one pinned target or 1–8 curated targets')
  }
  const seen = new Set<string>()
  for (const target of selection.targets) {
    if (!target || Object.keys(target).some(k => !['model', 'variant', 'workflow_id'].includes(k)) ||
        !validKey(target.model) || (target.variant !== undefined && !validKey(target.variant)) ||
        (target.workflow_id !== undefined && (!validKey(target.workflow_id) || target.variant !== undefined))) {
      throw new Error('Invalid standard target')
    }
    if (mesh && (target.model !== 'model3d-generation' ||
        (target.variant !== undefined && !isRelease(target.variant)) ||
        (target.workflow_id !== undefined && !isRelease(target.workflow_id)))) throw new Error('Invalid 3D workflow selection')
    const id = JSON.stringify([target.model, target.variant, target.workflow_id])
    if (seen.has(id)) throw new Error('Duplicate standard target')
    seen.add(id)
  }
}

type Preview = {
  standard_model: StandardInput['standard_model']
  operation: NonNullable<StandardInput['operation']>
  selection?: StandardSelection
  output?: Record<string, unknown>
  reference_counts?: Partial<Record<StandardRole, number>>
  execution?: StandardExecution
  input_profile?: { prompt_length_bucket: number; lyrics_length_bucket: number } |
    Partial<Record<'source_image' | 'source_video', { probe_id: string }>>
}

function lengthBucket(text: string | undefined, limit: number) {
  if (text === undefined) return 0
  if (typeof text !== 'string' || !text.trim() || text.length > 2 * limit || /[\uD800-\uDFFF]/u.test(text)) {
    throw new Error('Expected nonempty Unicode music text')
  }
  const n = Array.from(text).length
  if (n > limit) throw new Error('Music text exceeds the character limit')
  let bucket = 256
  while (bucket < n) bucket *= 2
  return bucket
}

const nativeImageModel = 'flux2-klein-4b'
const gpuProducts: Record<string, string> = {
  'image@1/generation': nativeImageModel,
  'image@1/edit': nativeImageModel,
  'image@1/cutout': 'image-cutout',
  'image@1/upscale': 'image-upscale',
  'image@1/layer_decompose': 'image-layer-decompose',
  'video@1/generation': 'minimax-h3',
  'video@1/upscale': 'video-upscale',
  'audio@1/music': 'minimax-music-3.0',
  'model3d@1/generation': 'model3d-generation',
}

function nativeImageRequest(request: Preview) {
  return request.standard_model === 'image@1' && (request.operation === 'generation' || request.operation === 'edit')
}

function checkNativeImage(request: Preview, prompt?: string) {
  const allowed: Record<string, unknown> = { count: 1, format: 'png', size: '1024x1024', resolution_tier: '1k', aspect_ratio: '1:1' }
  if (!prompt?.trim() || prompt.length > 1024 || /[\uD800-\uDFFF]/u.test(prompt) || Array.from(prompt).length > 512 ||
      (request.operation === 'edit' && request.reference_counts?.reference_image !== 1) ||
      Object.entries(request.output ?? {}).some(([key, value]) => value !== undefined && value !== allowed[key])) {
    throw new Error('GPU images require a 1–512 character prompt, one 1024x1024 PNG and exactly one reference for edits')
  }
}

// Build a fresh workload preview. Never forward prompts, lyrics, asset IDs,
// arbitrary JavaScript properties or media URLs to the estimate endpoint.
function preview(input: StandardInput): Preview {
  const { standard_model, selection, output, references = [] } = input
  const allowed = ['standard_model', 'operation', 'selection', 'references', 'output', 'prompt', 'execution']
  if (standard_model === 'audio@1') allowed.push('lyrics')
  if (!['image@1', 'video@1', 'model3d@1', 'audio@1'].includes(standard_model) ||
      Object.keys(input).some(k => !allowed.includes(k)) || !Array.isArray(references) ||
      input.execution !== undefined && input.execution !== 'gpu_only') throw new Error('Invalid standard model request')
  const counts: Partial<Record<StandardRole, number>> = Object.create(null)
  for (const ref of references as readonly StandardReference[]) {
    if (!ref || typeof ref.role !== 'string' || Object.keys(ref).some(k => k !== 'role' && k !== 'asset_id')) throw new Error('Expected role and asset_id')
    identifier(ref.asset_id)
    counts[ref.role] = (counts[ref.role] || 0) + 1
  }
  const operation = input.operation ?? (standard_model === 'image@1' && counts.reference_image ? 'edit' : 'generation')
  validateSelection(selection, standard_model === 'model3d@1')
  if (output !== undefined && (!output || typeof output !== 'object' || Array.isArray(output))) throw new Error('Invalid standard output')
  const videoUpscale = standard_model === 'video@1' && operation === 'upscale'
  const gpu = input.execution === 'gpu_only' || operation === 'music' || operation === 'layer_decompose' || videoUpscale
  if (!gpu && selection && selection.mode !== 'auto' && selection.targets.some(t => t.model === nativeImageModel)) {
    throw new Error('The native image model requires gpu_only')
  }
  if (gpu && selection && selection.mode !== 'auto') {
    const product = gpuProducts[standard_model + '/' + operation]
    if (selection.targets.some(t => t.model !== product || !isRelease(t.workflow_id ?? t.variant ?? 'default'))) {
      throw new Error('Invalid GPU workflow selection')
    }
  }
  const request: Preview = { standard_model, operation, selection, output, reference_counts: references.length ? counts : undefined }
  if (gpu) request.execution = 'gpu_only'
  if (standard_model === 'model3d@1') {
    if (operation !== 'generation' || input.prompt !== undefined || references.length !== 1 || counts.reference_image !== 1 ||
        Object.entries(output ?? {}).some(([k, v]) => meshOutput[k as keyof typeof meshOutput] !== v)) {
      throw new Error('Expected one reference_image and a geometry-only GLB')
    }
    request.output = meshOutput
    return request
  }
  if (input.standard_model === 'audio@1') {
    const mode = input.output?.audio_mode
    const prompt = lengthBucket(input.prompt, 2000)
    const lyrics = lengthBucket(input.lyrics, 3500)
    if (operation !== 'music' || references.length || !['song', 'instrumental'].includes(mode) ||
        Object.keys(output ?? {}).some(k => k !== 'format' && k !== 'audio_mode') ||
        (output?.format !== undefined && output.format !== 'mp3') ||
        (mode === 'song' ? !lyrics : !prompt || !!lyrics)) throw new Error('Expected lyrics for a song or a prompt without lyrics for instrumental music')
    request.input_profile = { prompt_length_bucket: prompt, lyrics_length_bucket: lyrics }
    return request
  }

  const transform = operation === 'cutout' || operation === 'upscale' || operation === 'layer_decompose'
  if (videoUpscale) {
    if (references.length !== 1 || counts.source_video !== 1 || input.prompt !== undefined) throw new Error('Video upscale requires one source_video without a prompt')
  } else if (standard_model === 'video@1') {
    if (operation !== 'generation') throw new Error('Unsupported video operation')
    const frames = (counts.first_frame || 0) + (counts.last_frame || 0)
    if (frames ? counts.first_frame !== 1 || (counts.last_frame || 0) > 1 || frames !== references.length
      : Object.entries(counts).some(([role, n]) => !['reference_image', 'reference_audio', 'reference_video'].includes(role) || n > 64)) {
      throw new Error('Expected first_frame with optional last_frame, or ordinary video references')
    }
  } else if (transform) {
    if (counts.source_image !== 1 || references.length !== 1) throw new Error('Image transforms require one source_image')
    if (input.prompt !== undefined) throw new Error('Image transforms do not take a prompt')
  } else if (operation === 'edit') {
    if (!references.length || references.length > 16 || counts.reference_image !== references.length) {
      throw new Error('Image edits require 1–16 reference_image assets')
    }
  } else if (operation !== 'generation' || references.length) {
    throw new Error('Image generation does not accept references')
  }
  if (!transform && (typeof input.prompt !== 'string' || !input.prompt.trim())) throw new Error('A prompt is required')

  const fields = operation === 'upscale' ? ['format', 'scale']
    : operation === 'layer_decompose' ? ['format', 'layer_count']
    : standard_model === 'video@1' ? ['format', 'duration_s', 'audio', 'resolution', 'aspect_ratio']
    : operation === 'cutout' ? ['format', 'return_mask']
    : ['format', 'count', 'size', 'resolution_tier', 'aspect_ratio']
  for (const [key, value] of Object.entries(output ?? {})) {
    if (value === undefined) continue
    const formats = videoUpscale ? ['mp4'] : transform ? ['png'] : standard_model === 'video@1' ? ['mp4', 'mov'] : ['png', 'jpeg', 'webp']
    const valid = key === 'format' ? formats.includes(value)
      : key === 'layer_count' || (key === 'scale' && videoUpscale) ? [2, 3, 4].includes(value)
      : key === 'scale' ? value === 4
      : key === 'return_mask' ? typeof value === 'boolean'
      : key === 'audio' ? value === 'silent' || value === 'generated'
      : key === 'duration_s' || key === 'count' ? Number.isInteger(value) && value >= 1 && value <= (key === 'count' ? 128 : 86400)
      : typeof value === 'string' && value.length > 0 && value.length <= 128 && value.trim() === value
    if (!fields.includes(key) || !valid) throw new Error('Invalid standard output field: ' + key)
  }
  if (output && 'size' in output && output.size && (output.aspect_ratio || output.resolution_tier)) {
    throw new Error('size conflicts with aspect_ratio or resolution_tier')
  }
  if (gpu && nativeImageRequest(request)) checkNativeImage(request, input.prompt)
  return request
}

function expectedGPUParameters(request: Preview): Record<string, unknown> {
  if (nativeImageRequest(request)) return { n: 1, size: '1024x1024', output_format: 'png' }
  const out = request.output ?? {}
  if (request.operation === 'music') return { audio_mode: out.audio_mode, output_format: 'mp3' }
  if (request.operation === 'layer_decompose') return { layer_count: out.layer_count ?? 3, output_format: 'png' }
  if (request.operation === 'upscale' && request.standard_model === 'video@1') return { scale: out.scale ?? 2 }
  const params: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(out)) {
    if (key === 'audio') params.generate_audio = value === 'generated'
    else params[key === 'format' ? 'output_format' : key === 'duration_s' ? 'duration' : key] = value
  }
  return params
}

function validateGPUQuote(request: Preview, quote: StandardQuote, binding: StandardBinding) {
  if (binding.model !== nativeImageModel && !request.execution && binding.execution === undefined && binding.proof === undefined && binding.expires_at === undefined) return
  const expected = expectedGPUParameters(request)
  const product = gpuProducts[request.standard_model + '/' + request.operation]
  if (binding.execution !== 'gpu_only' || quote.currency !== 'USD' || product !== binding.model ||
      !isRelease(product === nativeImageModel ? binding.variant : binding.variant.replace(/^wf@/, '')) || typeof binding.proof !== 'string' ||
      !/^[A-Za-z0-9_-]{1,16384}$/.test(binding.proof) || typeof binding.expires_at !== 'string' ||
      !(Date.parse(binding.expires_at) > Date.now()) || Object.keys(binding.parameters).length !== Object.keys(expected).length ||
      Object.entries(expected).some(([k, v]) => binding.parameters[k] !== v)) {
    throw Object.assign(new Error('Invalid GPU quote or expired confirmation'), { code: 'invalid_standard_binding' })
  }
  return { execution: binding.execution, standard_binding: binding.proof, expires: Date.parse(binding.expires_at) }
}

async function probeSource(api: ApplicationMediaAssetApi, request: Preview, ref: StandardReference, signal?: AbortSignal) {
  const { role, asset_id } = ref
  if (role !== 'source_image' && role !== 'source_video') throw new Error('Invalid source role')
  const probe = await api.request<{ id: string; type: string; probe_id: string; expires_at: string }>(
    '/media/assets/' + identifier(asset_id) + '?probe=' + role, { signal })
  if (probe?.id !== asset_id || probe.type !== role.slice(7) || typeof probe.probe_id !== 'string' ||
      !/^[A-Za-z0-9_-]{1,4096}$/.test(probe.probe_id) || !(Date.parse(probe.expires_at) > Date.now())) {
    throw Object.assign(new Error('Source inspection is unavailable'), { code: 'source_probe_required' })
  }
  request.execution = 'gpu_only'
  request.input_profile = { [role]: { probe_id: probe.probe_id } }
}

async function readAsset(api: ApplicationMediaAssetApi, ref: StandardReference, signal?: AbortSignal) {
  const asset = await api.request<{ id: string; url?: string; content_type: string; size_bytes: number }>(`/media/assets/${identifier(ref.asset_id)}`, {signal})
  const type = ref.role === 'reference_audio' ? 'audio' : ref.role === 'reference_video' ? 'video' : 'image'
  if (asset.id !== ref.asset_id || !asset.content_type?.startsWith(type + '/') || !asset.url) throw new Error(`Unavailable or incompatible asset for ${ref.role}`)
  return { type, url: asset.url, contentType: asset.content_type, bytes: asset.size_bytes }
}

async function mediaFields(api: ApplicationMediaAssetApi, operation: StandardInput['operation'], refs: readonly StandardReference[], signal?: AbortSignal) {
  if (operation === 'upscale' && refs[0]?.role === 'source_video') {
    return { input_references: [{ type: 'asset_id', role: 'source_video', asset_id: refs[0].asset_id }] }
  }
  if (operation === 'cutout' || operation === 'upscale' || operation === 'layer_decompose') {
    return { input_references: [{ type: 'asset_id', asset_id: refs[0].asset_id }] }
  }
  if (!refs.length) return {}
  if (operation === 'edit') {
    // Existing App Session image-edits API accepts image_inputs, not URLs.
    const image_inputs = []
    let total = 0
    for (const ref of refs) {
      const asset = await readAsset(api, ref, signal)
      if (!['image/png','image/jpeg','image/webp'].includes(asset.contentType) || !(asset.bytes > 0) || (total += asset.bytes) > 10 * 1024 * 1024) throw new Error('Expected JPEG/PNG/WebP inputs totaling at most 10 MiB')
      const response = await fetch(asset.url, { signal, credentials:'omit', redirect:'error', referrerPolicy:'no-referrer' })
      if (!response.ok) throw new Error('Cannot read reference image')
      const bytes = new Uint8Array(await response.arrayBuffer())
      if (bytes.length !== asset.bytes) throw new Error('Reference image size changed')
      let text = ''
      for (let i=0; i<bytes.length; i+=8192) text += String.fromCharCode(...bytes.subarray(i, i+8192))
      image_inputs.push({ content_type:asset.contentType, data_base64:btoa(text) })
    }
    return { image_inputs }
  }
  const input_references = await Promise.all(refs.map(async ref => {
    const asset = await readAsset(api, ref, signal)
    const type = `${asset.type}_url`
    return { type, [type]:{url:asset.url}, ...(['first_frame','last_frame'].includes(ref.role) ? {role:ref.role} : {}) }
  }))
  return { input_references }
}

/** Optional helper for existing media APIs. The caller supplies a fresh request
 * on each invocation; neither publishing nor loading the app registers models. */
export function createStandardModels(api: ApplicationMediaAssetApi, options: { execution?: StandardExecution } = {}) {
  const execution = options.execution
  if (Object.keys(options).some(k => k !== 'execution') || execution !== undefined && execution !== 'gpu_only') {
    throw new Error('Invalid standard execution policy')
  }
  return {
    async prepare(input: StandardInput, signal?: AbortSignal) {
      // Snapshot every field before the first asset probe or network request.
      const request = JSON.parse(JSON.stringify(preview(execution && input.execution === undefined ? { ...input, execution } : input))) as Preview
      const refs = (input.references || []).map(ref => ({ ...ref }))
      const prompt = input.prompt
      const lyrics = input.standard_model === 'audio@1' ? input.lyrics : undefined
      const targets = request.selection && request.selection.mode !== 'auto' ? request.selection.targets : undefined
      const edit = request.standard_model === 'image@1' && request.operation === 'edit'
      const source = edit && refs.length === 1 ? { ...refs[0], role: 'source_image' as const }
        : refs.find(ref => ref.role === 'source_image' || ref.role === 'source_video')
      if (request.execution && source) await probeSource(api, request, source, signal)
      const estimate = () => api.request<StandardQuote>('/estimates', {
        method: 'POST', signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
      })
      let quote = await estimate()
      // A server policy can strengthen a legacy transformation. Only a read-only
      // preview may be repeated, and only to upgrade its execution constraint.
      if (!request.execution && source && quote?.known === false && quote.reason_code === 'source_probe_required') {
        if (edit) checkNativeImage(request, prompt)
        await probeSource(api, request, source, signal)
        quote = await estimate()
      }
      const { standard_model, operation } = request
      const binding = quote?.binding
      if (quote?.known !== true || typeof quote.amount !== 'number' || !Number.isFinite(quote.amount) || quote.amount < 0 ||
          typeof quote.currency !== 'string' || !quote.currency.trim() ||
          !binding || binding.standard_model !== standard_model || binding.operation !== operation ||
          typeof binding.model !== 'string' || !binding.model.trim() ||
          typeof binding.variant !== 'string' || !binding.variant.trim() ||
          !binding.parameters || typeof binding.parameters !== 'object' || Array.isArray(binding.parameters) ||
          (targets && !targets.some(target => {
            const variant = target.workflow_id
              ? (standard_model === 'model3d@1' || target.model === nativeImageModel ? target.workflow_id : 'wf@' + target.workflow_id)
              : target.variant
            return target.model === binding.model && (variant === undefined || variant === binding.variant)
          }))) {
        throw Object.assign(new Error('Standard model preview unavailable'), {
          code: quote?.reason_code || 'invalid_standard_binding',
        })
      }
      if (standard_model === 'model3d@1') {
        const params = binding.parameters
        if (binding.model !== 'model3d-generation' || !isRelease(binding.variant) ||
            Object.keys(params).length !== 3 || Object.entries(meshParameters).some(([k, v]) => params[k] !== v)) {
          throw Object.assign(new Error('Invalid 3D estimate binding'), { code: 'invalid_standard_binding' })
        }
      }
      const gpu = validateGPUQuote(request, quote, binding)
      const native = binding.model === nativeImageModel
      if (native) {
        checkNativeImage(request, prompt)
        if (edit && !request.input_profile) throw Object.assign(new Error('Missing GPU image probe'), { code: 'invalid_standard_binding' })
      }
      const path = standard_model === 'model3d@1' ? '/models3d/generations'
        : standard_model === 'audio@1' ? '/music/generations'
        : standard_model === 'video@1' ? '/videos'
        : operation === 'generation' ? '/images/generations'
        : operation === 'edit' ? '/images/edits' : '/images/transforms'
      const payload = { ...binding.parameters, model: binding.model, variant: binding.variant, prompt, lyrics,
        ...(gpu ? { execution: gpu.execution, standard_binding: gpu.standard_binding } : {}) }
      const intent: TaskIntent = { operation, model: binding.model, layer_count: operation === 'layer_decompose' ? Number(binding.parameters.layer_count) : undefined }
      let submitted = false
      return {
        quote,
        async submit(idempotencyKey: string, signal?: AbortSignal) {
          identifier(idempotencyKey)
          if (submitted) throw new Error('Already submitted; recover by idempotency key')
          if (gpu && Date.now() >= gpu.expires) throw Object.assign(new Error('GPU quote expired'), { code: 'requote_required' })
          submitted = true
          const fields = standard_model === 'model3d@1' || (native && edit)
            ? { input_references: [{ type: 'asset_id', role: 'reference_image', asset_id: refs[0].asset_id }] }
            : await mediaFields(api, operation, refs, signal)
          const res = await api.request<MediaResponse>(path, {
            method: 'POST', signal,
            headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey, Prefer: 'respond-async' },
            body: JSON.stringify({ ...payload, ...fields }),
          })
          return task(standard_model, res, intent)
        },
      }
    },
    async read(state: TaskKey, signal?: AbortSignal) {
      const path = state.standard_model === 'model3d@1' ? '/models3d/tasks/'
        : state.standard_model === 'audio@1' ? '/music/tasks/'
        : state.standard_model === 'video@1' ? '/videos/' : '/images/tasks/'
      return task(state.standard_model, await api.request<MediaResponse>(path + identifier(state.task_id), { signal }), state)
    },
    async cancel(state: TaskKey, signal?: AbortSignal) {
      if (!['model3d@1', 'video@1', 'audio@1'].includes(state.standard_model)) throw new Error('Unsupported cancellation')
      const path = state.standard_model === 'model3d@1' ? '/models3d/tasks/' : state.standard_model === 'audio@1' ? '/music/tasks/' : '/videos/'
      return task(state.standard_model, await api.request<MediaResponse>(path + identifier(state.task_id), { method: 'DELETE', signal }), state)
    },
    async downloadMesh(done: StandardTask, signal?: AbortSignal) {
      if (done.standard_model !== 'model3d@1' || done.status !== 'completed' || done.assets.length !== 1) throw new Error('Expected a completed 3D task')
      const mesh = meshAsset(done.assets[0] as Model3DAsset)
      // Resolve the short-lived URL only when the user opens or downloads the mesh.
      const info = await api.request<{ id: string; type: string; content_type: string; size_bytes: number; url: string }>(
        '/media/assets/' + mesh.asset_id, { signal })
      if (info.id !== mesh.asset_id || info.type !== 'model3d' || info.content_type !== mesh.content_type ||
          info.size_bytes !== mesh.size_bytes || !info.url || new URL(info.url).protocol !== 'https:') throw new Error('Incompatible mesh asset')
      const response = await fetch(info.url, { signal, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' })
      if (!response.ok || !response.body) throw new Error('Cannot read mesh asset')
      const bytes = new Uint8Array(mesh.size_bytes)
      const reader = response.body.getReader()
      let offset = 0
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          if (offset + value.length > bytes.length) throw new Error('Mesh exceeds declared size')
          bytes.set(value, offset)
          offset += value.length
        }
      } finally { await reader.cancel().catch(() => {}) }
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
      if (offset !== bytes.length || Array.from(hash, b => b.toString(16).padStart(2, '0')).join('') !== mesh.sha256) {
        throw new Error('Mesh integrity check failed')
      }
      // Load the bundled layout reader only for 3D. It never creates a WebGL context.
      signal?.throwIfAborted()
      const { inspectMeshGeometry } = await import('../examples/model3d/viewer.js')
      signal?.throwIfAborted()
      const actual = inspectMeshGeometry(bytes.buffer)
      if (actual.vertices !== mesh.metadata.vertices || actual.triangles !== mesh.metadata.triangles) {
        throw new Error('Mesh geometry differs from receipt')
      }
      return bytes.buffer
    },
    async recover(standard: StandardInput['standard_model'], key: string, signal?: AbortSignal) {
      const path = standard === 'model3d@1' ? '/models3d/by-idempotency-key/'
        : standard === 'audio@1' ? '/music/by-idempotency-key/'
        : standard === 'video@1' ? '/videos/by-idempotency-key/' : '/images/by-idempotency-key/'
      return task(standard, await api.request<MediaResponse>(path + identifier(key), { signal }))
    },
  }
}
