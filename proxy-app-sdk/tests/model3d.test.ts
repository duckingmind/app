import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createStandardModels, type Model3DInput, type StandardTask } from '../src/standard-models.ts'
import { glb } from './model3d-fixture.ts'

const input: Model3DInput = { standard_model: 'model3d@1', references: [{ role: 'reference_image', asset_id: 'private-image' }] }
const parameters = { representation: 'mesh', appearance: 'geometry', output_format: 'glb' }
const binding = { standard_model: 'model3d@1', model: 'model3d-generation', operation: 'generation', variant: 'release-1', parameters }
const bytes = new Uint8Array(glb(false, undefined, 482, 960))
const mesh = {
  asset_id: 'output', asset_type: 'model3d', role: 'mesh', content_type: 'model/gltf-binary',
  size_bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
  metadata: { format: 'glb', representation: 'mesh', appearance: 'geometry', scale_source: 'normalized', vertices: 482, triangles: 960, closed_surface: true, mesh_components: 1 },
}
const completed = { id: 'task-3d', standard_model: 'model3d@1', object: 'model3d_task', model: binding.model, status: 'completed', assets: [mesh] }

function fixture(bound: unknown = binding, receipt: unknown = completed, assetSize = bytes.length) {
  const requests: {path: string; body?: any; init?: RequestInit}[] = []
  const models = createStandardModels({ async request<T>(path: string, init?: RequestInit) {
    requests.push({ path, init, body: init?.body && JSON.parse(String(init.body)) })
    if (path === '/estimates') return { known: true, amount: .04, currency: 'CNY', binding: bound } as T
    if (path === '/models3d/generations') return { ...completed, status: 'queued', can_cancel: true, assets: [] } as T
    if (init?.method === 'DELETE') return { ...completed, status: 'cancelled', assets: [] } as T
    if (path === '/media/assets/output') return { id: 'output', type: 'model3d', content_type: mesh.content_type,
      size_bytes: assetSize, url: 'https://storage.example/output.glb' } as T
    return receipt as T
  } })
  return { models, requests }
}

test('3D quotes contain only the shape, submission binds a single user asset, reads and cancellation are scoped', async () => {
  const { models, requests } = fixture()
  const original = structuredClone(input)
  const pending = await models.prepare(original)
  assert.deepEqual(requests[0].body, { standard_model: 'model3d@1', operation: 'generation',
    reference_counts: { reference_image: 1 }, output: { representation: 'mesh', appearance: 'geometry', format: 'glb' } })
  assert.equal(JSON.stringify(requests).includes('private-image'), false)
  original.references[0].asset_id = 'later-change'
  const created = await pending.submit('order-1')
  assert.equal(created.can_cancel, true)
  assert.deepEqual(requests[1].body, { ...parameters, model: binding.model, variant: binding.variant,
    input_references: [{ type: 'asset_id', role: 'reference_image', asset_id: 'private-image' }] })
  assert.equal(new Headers(requests[1].init?.headers).get('Idempotency-Key'), 'order-1')
  await assert.rejects(pending.submit('another'), /Already submitted/)
  assert.equal((await models.read(created)).assets[0].asset_id, 'output')
  assert.equal((await models.recover('model3d@1', 'order-1')).task_id, created.task_id)
  assert.equal((await models.cancel(created)).status, 'cancelled')
  assert.equal(requests.at(-1)?.init?.method, 'DELETE')
  assert.deepEqual(requests.map(r => r.path), ['/estimates', '/models3d/generations', '/models3d/tasks/task-3d',
    '/models3d/by-idempotency-key/order-1', '/models3d/tasks/task-3d'])
})

test('3D rejects extra media, prompts, remote providers, invalid choices and altered receipts', async () => {
  const { models, requests } = fixture()
  for (const patch of [{ prompt: 'test' }, { operation: 'edit' }, { provider: 'example' }, { references: [] },
    { references: [...input.references, ...input.references] }, { references: [{ ...input.references[0], url: 'https://private' }] },
    { output: { format: 'obj' } }, { output: { appearance: 'textured' } },
    { selection: { mode: 'pinned', targets: [{ model: binding.model, variant: 'api-1' }] } }]) {
    await assert.rejects(models.prepare({ ...input, ...patch } as Model3DInput))
  }
  assert.equal(requests.length, 0)
  for (const patch of [{ variant: 'api-123' }, { model: 'other' }, { parameters: { ...parameters, provider: 'api' } }]) {
    await assert.rejects(fixture({ ...binding, ...patch }).models.prepare(input))
  }
  await assert.rejects(models.prepare({ ...input, selection: { mode: 'pinned', targets: [{ model: binding.model, workflow_id: 'release-2' }] } }))
  for (const alteration of [{ closed_surface: false }, { mesh_components: 0 }, { vertices: 3, triangles: 1 }, { triangles: 1000000 }]) {
    const receipt = { ...completed, assets: [{ ...mesh, metadata: { ...mesh.metadata, ...alteration } }] }
    await assert.rejects(fixture(binding, receipt).models.recover('model3d@1', 'key'), /Invalid 3D mesh/)
  }
  for (const state of [{ status: 'queued', can_cancel: false }, { status: 'queued' }, { status: 'in_progress', can_cancel: true }]) {
    const busy = await fixture(binding, { ...completed, ...state, assets: [] }).models.recover('model3d@1', 'key')
    assert.equal(busy.can_cancel, false)
  }
  for (const patch of [{ assets: [] }, { assets: [mesh, mesh] }, { assets: [{ ...mesh, sha256: 'bad' }] }, { model: 'video' }]) {
    await assert.rejects(fixture(binding, { ...completed, ...patch }).models.recover('model3d@1', 'key'))
  }
})

test('mesh download refreshes the URL, excludes credentials and checks both size and hash', async t => {
  const { models } = fixture()
  const task: StandardTask = await models.recover('model3d@1', 'key')
  let body = bytes
  const original = globalThis.fetch
  t.after(() => { globalThis.fetch = original })
  globalThis.fetch = async (url, init) => {
    assert.equal(url, 'https://storage.example/output.glb')
    assert.equal(init?.credentials, 'omit')
    assert.equal(init?.redirect, 'error')
    return new Response(body)
  }
  assert.deepEqual(new Uint8Array(await models.downloadMesh(task)), bytes)
  body = new Uint8Array(bytes.length + 1)
  await assert.rejects(models.downloadMesh(task), /declared size/)
  body = new Uint8Array(bytes.length)
  await assert.rejects(models.downloadMesh(task), /integrity/)
})

test('model3d@1 validates actual geometry even when the declared hash and size match', async t => {
  const original = globalThis.fetch
  t.after(() => { globalThis.fetch = original })
  for (const [file, reason] of [
    [glb(true, undefined, 482, 960), /geometry-only/],
    [glb(false, undefined, 483, 960), /differs from receipt/],
    [glb(false, undefined, 482, 961), /differs from receipt/],
    [glb(false, d => { d.buffers[0].uri = 'external.bin' }, 482, 960), /Wring GLB/],
  ] as const) {
    const receipt = { ...mesh, size_bytes: file.byteLength, sha256: createHash('sha256').update(new Uint8Array(file)).digest('hex') }
    const { models } = fixture(binding, { ...completed, assets: [receipt] }, file.byteLength)
    const task = await models.recover('model3d@1', 'key')
    globalThis.fetch = async () => new Response(file)
    await assert.rejects(models.downloadMesh(task), reason)
  }
})
