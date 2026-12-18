import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { createStandardModels, type StandardInput } from '@ducking-mind/proxy-app-sdk'
import { mountModel3D } from '@ducking-mind/proxy-app-sdk/examples/model3d'
import examples from '@ducking-mind/proxy-app-sdk/examples/standard-estimates.json' with { type: 'json' }

const operations = [
  ['image', '/images/generations', 'photo-model', { n: 1, output_format: 'png' }],
  ['edit', '/images/edits', 'edit-model', { output_format: 'png' }],
  ['cutout', '/images/transforms', 'image-cutout', { return_mask: true, output_format: 'png' }],
  ['upscale', '/images/transforms', 'image-upscale', { scale: 4, output_format: 'png' }],
  ['layers', '/images/transforms', 'image-layer-decompose', { layer_count: 3, output_format: 'png' }],
  ['videoUpscale', '/videos', 'video-upscale', { scale: 2 }],
  ['music', '/music/generations', 'minimax-music-3.0', { audio_mode: 'instrumental', output_format: 'mp3' }],
  ['video', '/videos', 'video-model', { duration: 5, aspect_ratio: '9:16', generate_audio: false, output_format: 'mp4' }],
  ['mesh', '/models3d/generations', 'model3d-generation', { output_format: 'glb', appearance: 'geometry', representation: 'mesh' }],
] as const

test('the package entry points expose the nine documented estimates and their submission paths', async (t) => {
  assert.equal(typeof mountModel3D, 'function')
  assert.deepEqual(Object.keys(examples).sort(), operations.map(([key]) => key).sort())
  const originalFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = originalFetch })
  globalThis.fetch = async url => {
    assert.equal(url, 'https://assets.example.test/reference.png')
    return new Response(new Uint8Array([1, 2, 3]))
  }

  for (const [key, endpoint, model, parameters] of operations) {
    const sample = structuredClone(examples[key])
    const roleToProbe = key === 'layers' ? 'source_image' : key === 'videoUpscale' ? 'source_video' : undefined
    const strict = 'execution' in sample
    const expiry = new Date(Date.now() + 300_000).toISOString()
    const probePath = '/media/assets/source?probe=' + roleToProbe
    if (roleToProbe) {
      const profile = (sample as { input_profile: Record<string, {probe_id: string}> }).input_profile
      assert.equal(profile[roleToProbe].probe_id, '<' + roleToProbe + '.probe_id>')
      profile[roleToProbe].probe_id = 'test_probe'
    }
    const { standard_model, operation } = sample
    const paths: string[] = []
    const models = createStandardModels({
      async request<T>(path: string, init?: RequestInit) {
        paths.push(path)
        if (roleToProbe && path === probePath) {
          return { id: 'source', type: roleToProbe.slice(7), probe_id: 'test_probe', expires_at: expiry } as T
        }
        if (path === '/estimates') {
          assert.deepEqual(JSON.parse(String(init?.body)), sample)
          return { known: true, amount: 0, currency: strict ? 'USD' : 'CNY', may_change: true,
            binding: { standard_model, operation, model, parameters, variant: 'release-1',
              ...(strict ? { execution: 'gpu_only', proof: 'fixture_proof', expires_at: expiry } : {}) } } as T
        }
        if (path === '/media/assets/source') {
          assert.ok(key === 'edit' || key === 'video')
          return { id: 'source', content_type: 'image/png', size_bytes: 3, url: 'https://assets.example.test/reference.png' } as T
        }
        assert.equal(path, endpoint)
        assert.equal(new Headers(init?.headers).get('Idempotency-Key'), 'example-' + key)
        assert.equal(new Headers(init?.headers).get('Prefer'), 'respond-async')
        const body = JSON.parse(String(init?.body))
        const prompt = ['image', 'edit', 'video', 'music'].includes(key) ? { prompt: 'Private input' } : {}
        const fields = key === 'mesh' ? { input_references: [{ type: 'asset_id', role: 'reference_image', asset_id: 'source' }] }
          : key === 'edit' ? { image_inputs: [{ content_type: 'image/png', data_base64: 'AQID' }] }
          : key === 'video' ? { input_references: [{ type: 'image_url', role: 'first_frame', image_url: { url: 'https://assets.example.test/reference.png' } }] }
          : key === 'videoUpscale' ? { input_references: [{ type: 'asset_id', role: 'source_video', asset_id: 'source' }] }
          : key === 'image' || key === 'music' ? {} : { input_references: [{ type: 'asset_id', asset_id: 'source' }] }
        assert.deepEqual(body, { model, variant: 'release-1', ...parameters, ...prompt, ...fields,
          ...(strict ? { execution: 'gpu_only', standard_binding: 'fixture_proof' } : {}) })
        return { id: 'task-' + key, status: 'queued', model, standard_model, operation,
          object: key === 'music' ? 'music_task' : key === 'videoUpscale' ? 'video' : key === 'layers' ? 'image_task' : 'model3d_task' } as T
      },
    })
    const role = 'reference_counts' in sample ? Object.keys(sample.reference_counts)[0] : null
    const prepared = await models.prepare({
      standard_model, operation, output: sample.output,
      ...(['image', 'edit', 'video', 'music'].includes(key) ? { prompt: 'Private input' } : {}),
      ...(role ? { references: [{ role, asset_id: 'source' }] } : {}),
    } as StandardInput)
    assert.deepEqual(paths, roleToProbe ? [probePath, '/estimates'] : ['/estimates'], 'preparation only probes the source and requests a quote')
    assert.equal(prepared.quote.amount, 0)
    assert.equal((await prepared.submit('example-' + key)).task_id, 'task-' + key)
    await assert.rejects(prepared.submit('another-key'), /Already submitted/)
    assert.equal(paths.filter(path => path === endpoint).length, 1)
  }
})

test('rejects unsupported combinations before contacting the Gateway', async () => {
  const sent: string[] = []
  const models = createStandardModels({ async request<T>(path: string) { sent.push(path); return {} as T } })
  const ref = { role: 'reference_image', asset_id: 'input' }
  const first = { ...ref, role: 'first_frame' }
  const photo = { standard_model: 'image@1', prompt: 'test' }
  const video = { standard_model: 'video@1', prompt: 'test' }
  for (const input of [
    { ...photo, standard_model: 'audio@1' }, { ...photo, operation: 'layer_decompose' },
    { ...photo, operation: 'generation', references: [ref] }, { ...photo, operation: 'edit' },
    { ...photo, references: Array(17).fill(ref) }, { ...photo, references: [first] },
    { ...photo, output: { size: '1024x1024', aspect_ratio: '1:1' } }, { ...photo, output: { prompt: 'private' } },
    { ...photo, selection: { mode: 'pinned', targets: [] } },
    { ...photo, selection: { mode: 'curated', targets: [{ model: 'a' }, { model: 'a' }] } },
    { ...photo, selection: { mode: 'pinned', targets: [{ model: 'a', workflow_id: 'b', variant: 'c' }] } },
    { ...photo, operation: 'cutout', references: [{ ...ref, role: 'source_image' }] },
    { standard_model: 'image@1', operation: 'upscale', references: [{ ...ref, role: 'source_image' }], output: { scale: 2 } },
    { ...video, operation: 'upscale' }, { ...video, references: [first, ref] },
    { ...video, references: [{ ...ref, role: 'last_frame' }] }, { ...video, output: { audio: 'yes' } },
    { ...video, output: { duration_s: -1 } }, { ...video, references: [first, first] },
  ]) await assert.rejects(models.prepare(input as StandardInput))
  assert.deepEqual(sent, [])
})

test('unusable quotes and mismatched pinned targets cannot create a task', async () => {
  const input = { standard_model: 'video@1', prompt: 'test', selection: {
    mode: 'pinned', targets: [{ model: 'video-model', workflow_id: 'release-1' }],
  } } as const
  const binding = { standard_model: input.standard_model, operation: 'generation', model: 'video-model', variant: 'wf@release-1', parameters: {} }
  for (const patch of [
    { amount: null }, { amount: -1 }, { amount: Infinity }, { currency: ' ' }, { known: false },
    { binding: null }, { binding: { ...binding, model: 'other' } }, { binding: { ...binding, variant: 'wf@release-2' } },
    { binding: { ...binding, parameters: null } }, { binding: { ...binding, operation: 'upscale' } },
  ]) {
    const paths: string[] = []
    const models = createStandardModels({ async request<T>(path: string) {
      paths.push(path)
      return { known: true, amount: 0.03, currency: 'CNY', binding, ...patch } as T
    } })
    await assert.rejects(models.prepare(input), { code: 'invalid_standard_binding' })
    assert.deepEqual(paths, ['/estimates'])
  }
})
