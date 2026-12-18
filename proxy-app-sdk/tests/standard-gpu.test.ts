import assert from 'node:assert/strict'
import test from 'node:test'
import { createStandardModels, type StandardInput } from '@ducking-mind/proxy-app-sdk'

const expiry = () => new Date(Date.now() + 300_000).toISOString()
const source = { role: 'source_image', asset_id: 'private-source' } as const
const layers = { standard_model: 'image@1', operation: 'layer_decompose', references: [source], output: { layer_count: 3 } } as const
const up = { standard_model: 'video@1', operation: 'upscale', references: [{ role: 'source_video', asset_id: 'private-movie' }], output: { scale: 4, format: 'mp4' } } as const
const song = { standard_model: 'audio@1', operation: 'music', prompt: '铜管和声', lyrics: '🌏'.repeat(257), output: { audio_mode: 'song' } } as const
const instrumental = { standard_model: 'audio@1', operation: 'music', prompt: '安静的钢琴独奏', output: { audio_mode: 'instrumental' } } as const

function fixture(model: string, parameters: Record<string, unknown>) {
  const requests: Array<{ path: string; method: string; body: any; key: string | null }> = []
  const overrides: { binding?: Record<string,unknown>; probe?: Record<string,unknown>; quote?: Record<string,unknown>; result?: any; requireProbe?: boolean } = {}
  const task = model === 'image-layer-decompose' ? { object: 'image_task', operation: 'layer_decompose', layer_count: 3 }
    : model === 'minimax-music-3.0' ? { object: 'music_task' } : { object: 'video' }
  const client = createStandardModels({ async request<T>(path: string, init?: RequestInit) {
    const body = init?.body && JSON.parse(String(init.body))
    requests.push({ path, method: init?.method || 'GET', body, key: new Headers(init?.headers).get('Idempotency-Key') })
    if (path.startsWith('/media/assets/')) {
      const [asset, role] = path.slice('/media/assets/'.length).split('?probe=')
      return { id: asset, type: role?.slice(7), probe_id: 'probe_receipt', expires_at: expiry(), ...overrides.probe } as T
    }
    if (path === '/estimates') {
      if (overrides.requireProbe && !body.input_profile) return { known: false, reason_code: 'source_probe_required' } as T
      return { known: true, currency: 'USD', amount: 0.12, may_change: true, ...overrides.quote,
        binding: { standard_model: body.standard_model, operation: body.operation, variant: 'release-1', model, parameters: { ...parameters },
          execution: 'gpu_only', proof: 'quote_receipt', expires_at: expiry(), ...overrides.binding } } as T
    }
    return { id: 'task1', status: init?.method === 'DELETE' ? 'cancelled' : 'queued', model, ...task, ...overrides.result } as T
  } })
  return { requests, overrides, client }
}

test('layer preview, one confirmation, ordered PNG receipts and recovery', async () => {
  const { client, requests, overrides } = fixture('image-layer-decompose', { layer_count: 3, output_format: 'png' })
  const input = structuredClone(layers)
  const preparing = client.prepare(input)
  Object.assign(input.references[0], { asset_id: 'other' })
  Object.assign(input.output, { layer_count: 4 })
  const pending = await preparing
  assert.deepEqual(requests.map(r => r.path), ['/media/assets/private-source?probe=source_image', '/estimates'])
  assert.deepEqual(requests[1].body, { standard_model: 'image@1', operation: 'layer_decompose', execution: 'gpu_only',
    reference_counts: { source_image: 1 }, input_profile: { source_image: { probe_id: 'probe_receipt' } }, output: { layer_count: 3 } })
  Object.assign(pending.quote.binding!, { proof: 'other', model: 'external', variant: 'api-other' })
  pending.quote.binding!.parameters.layer_count = 4
  const created = await pending.submit('layer-key')
  assert.equal(requests[2].path, '/images/transforms')
  assert.equal(requests[2].key, 'layer-key')
  assert.deepEqual(requests[2].body, { model: 'image-layer-decompose', variant: 'release-1', output_format: 'png', layer_count: 3,
    execution: 'gpu_only', standard_binding: 'quote_receipt', input_references: [{ type: 'asset_id', asset_id: 'private-source' }] })
  await assert.rejects(pending.submit('another-key'), /Already submitted/)
  const data = [2, 0, 1].map(index => ({ index, role: 'layer', asset_id: 'layer' + index, width: 1024, height: 768,
    content_type: 'image/png', url: 'https://temporary.example/secret' }))
  overrides.result = { status: 'completed', data }
  const done = await client.read(created)
  assert.deepEqual(done.assets.map(v => v.asset_id), ['layer0', 'layer1', 'layer2'])
  assert.equal(JSON.stringify(done).includes('secret'), false)
  assert.deepEqual(await client.recover('image@1', 'layer-key'), done)
  for (const patch of [{ index: 1 }, { width: 512 }, { asset_id: 'layer1' }, { role: 'mask' }, { content_type: 'image/jpeg' }]) {
    overrides.result = { status: 'completed', data: [{ ...data[0], ...patch }, ...data.slice(1)] }
    await assert.rejects(client.read(created), /layer/)
  }
  overrides.result = { status: 'completed', layer_count: 2, data: data.slice(1) }
  await assert.rejects(client.read(created), /layer/)
  overrides.result = { status: 'completed', data: data.slice(1) }
  await assert.rejects(client.recover('image@1','layer-key'), /Incomplete/)
})

test('video upscale never fetches or submits a video URL', async () => {
  const { client, requests, overrides } = fixture('video-upscale', { scale: 4 })
  const created = await (await client.prepare(up)).submit('upscale-key')
  assert.deepEqual(requests.map(r => r.path), ['/media/assets/private-movie?probe=source_video', '/estimates', '/videos'])
  assert.deepEqual(requests[1].body.input_profile, { source_video: { probe_id: 'probe_receipt' } })
  assert.equal(requests[1].body.execution, 'gpu_only')
  assert.equal(JSON.stringify(requests[1]).includes('private-movie'), false)
  assert.deepEqual(requests[2].body, { model: 'video-upscale', variant: 'release-1', scale: 4, execution: 'gpu_only',
    standard_binding: 'quote_receipt', input_references: [{ type: 'asset_id', role: 'source_video', asset_id: 'private-movie' }] })
  overrides.result = { status: 'completed', asset_id: 'movie1' }
  assert.equal((await client.read(created)).assets[0].asset_id, 'movie1')
  overrides.result.model = 'topaz-starlight2.6'
  await assert.rejects(client.read(created), /Invalid video/)
})

test('music uses Unicode buckets, no text in estimates and the music lifecycle only', async () => {
  for (const input of [song, instrumental]) {
    const { client, requests, overrides } = fixture('minimax-music-3.0', { output_format: 'mp3', audio_mode: input.output.audio_mode })
    const prepared = await client.prepare(input)
    assert.equal(requests.length, 1)
    assert.deepEqual(requests[0].body, { standard_model: 'audio@1', operation: 'music', output: input.output, execution: 'gpu_only',
      input_profile: { prompt_length_bucket: 256, lyrics_length_bucket: input === song ? 512 : 0 } })
    const created = await prepared.submit('music-key')
    assert.equal(requests[1].path, '/music/generations')
    assert.equal(requests[1].body.prompt, input.prompt)
    assert.equal(requests[1].body.lyrics, 'lyrics' in input ? input.lyrics : undefined)
    assert.equal(requests[1].body.standard_binding, 'quote_receipt')
    assert.equal((await client.cancel(created)).status, 'cancelled')
    overrides.result = { status: 'completed', asset_id: 'audio1', data: [{ asset_id: 'audio1', format: 'mp3', content_type: 'audio/mpeg' }] }
    const done = await client.read(created)
    assert.equal(done.assets[0].asset_id, 'audio1')
    assert.deepEqual(await client.recover('audio@1', 'music-key'), done)
    assert.deepEqual(requests.slice(2).map(r => r.method + ' ' + r.path), [
      'DELETE /music/tasks/task1', 'GET /music/tasks/task1', 'GET /music/by-idempotency-key/music-key',
    ])
    overrides.result.data[0].format = 'wav'
    await assert.rejects(client.read(created), /MP3/)
  }
})

test('strict quotes fail closed on legacy gateways, unverified assets or changed bindings', async () => {
  for (const patch of [{ execution: undefined }, { proof: undefined }, { proof: '' }, { expires_at: '2020-01-01T00:00:00Z' },
    { model: 'topaz-starlight2.6' }, { variant: 'api-external' }, { variant: 'wf@api-foreign' },
    { parameters: { scale: 3 } }, { parameters: { scale: 4, provider: 'x' } }]) {
    const { client, requests, overrides } = fixture('video-upscale', { scale: 4 })
    overrides.binding = patch
    await assert.rejects(client.prepare(up), { code: 'invalid_standard_binding' })
    assert.deepEqual(requests.map(r => r.method), ['GET', 'POST'])
  }
  for (const probe of [{ id: 'wrong' }, { type: 'image' }, { probe_id: null }, { expires_at: '' }]) {
    const { client, requests, overrides } = fixture('video-upscale', { scale: 4 })
    overrides.probe = probe
    await assert.rejects(client.prepare(up), { code: 'source_probe_required' })
    assert.equal(requests.length, 1)
  }
  const { client, requests, overrides } = fixture('image-cutout', { return_mask: true })
  overrides.requireProbe = true
  const prepared = await client.prepare({ standard_model: 'image@1', operation: 'cutout', references: [source], output: { return_mask: true } })
  await prepared.submit('policy-key')
  assert.deepEqual(requests.map(r => r.path), ['/estimates', '/media/assets/private-source?probe=source_image', '/estimates', '/images/transforms'])
  assert.equal(requests[3].body.execution, 'gpu_only')
})

test('malformed JavaScript requests stop before probing or quoting', async () => {
  const { client, requests } = fixture('x', {})
  for (const input of [
    { ...up, prompt: 'no' }, { ...up, references: [source] }, { ...up, output: { scale: 1 } }, { ...up, output: { format: 'mov' } },
    { ...up, execution: 'api' }, { ...up, selection: { mode: 'pinned', targets: [{ model: 'topaz-starlight2.6' }] } },
    { ...layers, output: { layer_count: 5 } }, { ...layers, output: { format: 'jpeg' } }, { ...layers, references: [] },
    { ...song, lyrics: ' ' }, { ...song, lyrics: '歌'.repeat(3501) }, { ...song, operation: 'generation' }, { ...song, references: [source] },
    { ...song, output: { audio_mode: 'song', format: 'wav' } }, { ...instrumental, prompt: 'a'.repeat(2001) },
    { ...instrumental, lyrics: 'unexpected' }, { ...instrumental, prompt: undefined }, { ...song, prompt: '\uD800' },
  ]) await assert.rejects(client.prepare(input as StandardInput))
  assert.equal(requests.length, 0)
})

test('an application can require GPU-only execution for every call through its client', async () => {
  const requests: unknown[] = []
  const options = { execution: 'gpu_only' as const }
  const client = createStandardModels({ async request<T>(_path: string, init?: RequestInit) {
    requests.push(JSON.parse(String(init?.body)))
    return { known: false, reason_code: 'no_compatible_implementation' } as T
  } }, options)
  Object.assign(options, { execution: undefined })
  await assert.rejects(client.prepare({ standard_model: 'image@1', prompt: 'test' }), { code: 'no_compatible_implementation' })
  assert.deepEqual(requests, [{ standard_model: 'image@1', operation: 'generation', execution: 'gpu_only' }])
  await assert.rejects(client.prepare({ standard_model: 'video@1', execution: 'api', prompt: 'test' } as unknown as StandardInput))
  assert.equal(requests.length, 1)
})

test('existing operations honor explicit GPU scope and never downgrade to mixed supply', async () => {
  const { client, requests, overrides } = fixture('minimax-h3', { duration: 5, generate_audio: false })
  const input = { standard_model: 'video@1', execution: 'gpu_only', prompt: 'quiet', output: { duration_s: 5, audio: 'silent' } } as const
  overrides.binding = { proof: undefined, execution: undefined, expires_at: undefined }
  await assert.rejects(client.prepare(input), { code: 'invalid_standard_binding' })
  overrides.binding = {}
  const prepared = await client.prepare(input)
  await prepared.submit('h3-key')
  assert.equal(requests[2].body.standard_binding, 'quote_receipt')
  assert.ok(requests.every(r => r.body.execution === 'gpu_only'))
  const image = fixture('gpt-image-2', {})
  await assert.rejects(image.client.prepare({ standard_model: 'image@1', execution: 'gpu_only', prompt: 'hello' }), { code: 'invalid_standard_binding' })
})

const nativeModel = 'flux2-klein-4b'
const nativeParams = { size: '1024x1024', output_format: 'png', n: 1 }
const nativeText = { standard_model: 'image@1', operation: 'generation', execution: 'gpu_only', prompt: '绿釉陶杯' } as const
const nativeEdit = { ...nativeText, operation: 'edit', references: [{ role: 'reference_image', asset_id: 'private-source' }] } as const

test('strict generation and edit use signed JSON, preserve operation and validate the single PNG', async () => {
  for (const input of [nativeText, nativeEdit]) {
    const { client, requests, overrides } = fixture(nativeModel, nativeParams)
    const edit = input.operation === 'edit'
    const selection = { mode: 'pinned', targets: [{ model: nativeModel, workflow_id: 'release-1' }] } as const
    overrides.result = { operation: input.operation, object: 'image_task' }
    const prepared = await client.prepare({ ...input, selection })
    const preview = requests.at(-1)!
    assert.deepEqual(preview.body, { standard_model: 'image@1', operation: input.operation, execution: 'gpu_only', selection,
      ...(edit ? { reference_counts: { reference_image: 1 }, input_profile: { source_image: { probe_id: 'probe_receipt' } } } : {}) })
    Object.assign(prepared.quote.binding!, { proof: 'changed', model: 'changed' })
    const submitted = await prepared.submit('image-key')
    assert.deepEqual(requests.map(r => r.path), edit
      ? ['/media/assets/private-source?probe=source_image', '/estimates', '/images/edits']
      : ['/estimates', '/images/generations'])
    assert.deepEqual(requests.at(-1)!.body, { ...nativeParams, prompt: input.prompt, model: nativeModel, variant: 'release-1',
      execution: 'gpu_only', standard_binding: 'quote_receipt',
      ...(edit ? { input_references: [{ type: 'asset_id', role: 'reference_image', asset_id: 'private-source' }] } : {}) })
    assert.equal(submitted.operation, input.operation)
    const item = { asset_id: 'receipt', width: 1024, height: 1024, content_type: 'image/png', url: 'https://temporary.invalid/signed' }
    overrides.result = { ...overrides.result, status: 'completed', data: [item] }
    const done = await client.read(submitted)
    assert.deepEqual(done.assets, [{ asset_id: 'receipt', width: 1024, height: 1024, content_type: 'image/png', format: 'png' }])
    assert.deepEqual(await client.recover('image@1', 'image-key'), done)
    for (const change of [{ model: 'other' }, { operation: edit ? 'generation' : 'edit' }, { object: 'video' },
      { data: [item, item] }, { data: [{ ...item, width: 512 }] }, { data: [{ ...item, content_type: 'image/webp' }] }]) {
      overrides.result = { operation: input.operation, object: 'image_task', status: 'completed', data: [item], ...change }
      await assert.rejects(client.read(submitted), /Invalid GPU/)
    }
    await assert.rejects(prepared.submit('other-key'), /Already submitted/)
    assert.equal(requests.filter(r => r.method === 'POST').length, 2)
  }
})

test('server-required image edits upgrade once, without the compatibility asset download', async () => {
  const { client, requests, overrides } = fixture(nativeModel, nativeParams)
  overrides.requireProbe = true
  overrides.result = { operation: 'edit', object: 'image_task' }
  const pending = await client.prepare({ ...nativeEdit, execution: undefined, operation: undefined })
  await pending.submit('edit-key')
  assert.deepEqual(requests.map(r => r.path), ['/estimates', '/media/assets/private-source?probe=source_image', '/estimates', '/images/edits'])
  assert.equal(requests[3].body.input_references[0].role, 'reference_image')
  assert.equal(requests[3].body.image_inputs, undefined)
  overrides.requireProbe = false
  await assert.rejects(client.prepare({ ...nativeEdit, execution: undefined }), { code: 'invalid_standard_binding' })
  overrides.binding = { execution: undefined, proof: undefined, expires_at: undefined }
  await assert.rejects(client.prepare({ ...nativeText, execution: undefined }), { code: 'invalid_standard_binding' })
})

test('GPU images reject unsupported geometry, bad Unicode, non-native variants and incomplete confirmations', async () => {
  const { client, requests, overrides } = fixture(nativeModel, nativeParams)
  for (const patch of [{ output: { count: 2 } }, { output: { format: 'jpeg' } }, { output: { size: 'auto' } },
    { output: { resolution_tier: '2k' } }, { output: { aspect_ratio: '16:9' } }, { prompt: '🐦'.repeat(513) },
    { prompt: '\uD800' }, { references: [...nativeEdit.references, ...nativeEdit.references] },
    { selection: { mode: 'pinned', targets: [{ model: nativeModel, variant: 'api-1' }] } }]) {
    await assert.rejects(client.prepare({ ...nativeEdit, ...patch } as StandardInput))
  }
  assert.equal(requests.length, 0)
  await client.prepare({ ...nativeText, prompt: '🐦'.repeat(512), output: { resolution_tier: '1k', aspect_ratio: '1:1' } })
  for (const binding of [{ proof: '' }, { variant: 'api-image' }, { variant: 'wf@release-1' }, { model: 'other' },
    { parameters: { ...nativeParams, n: 2 } }, { parameters: { ...nativeParams, provider: 'api' } }]) {
    overrides.binding = binding
    await assert.rejects(client.prepare(nativeText), { code: 'invalid_standard_binding' })
  }
  assert.ok(requests.every(r => r.path === '/estimates'))
})
