import test from 'node:test'
import assert from 'node:assert/strict'
import { glb } from './model3d-fixture.ts'
import { createMeshViewer, inspectMeshGeometry, inspectMeshTexture } from '../examples/model3d/viewer.js'

test('geometry receipts reject embedded textures even without a WebGL context', () => {
  assert.deepEqual(inspectMeshGeometry(glb(false)), { vertices: 3, triangles: 1 })
  assert.throws(() => inspectMeshGeometry(glb(true)), /geometry-only/)
  assert.throws(() => inspectMeshGeometry(glb(false, d => { d.buffers[0].uri = 'remote.bin' })))
})

test('textured receipts can be inspected without WebGL and exclude GLB padding', () => {
  const bytes = glb(true)
  const entry = inspectMeshTexture(bytes)
  assert.equal(entry.png.buffer, bytes)
  assert.equal(entry.textureSize, 512)
  assert.equal(entry.vertices, 3)
  assert.equal(entry.triangles, 1)
  assert.equal(Buffer.from(entry.png.subarray(-12)).toString('hex'), '0000000049454e44ae426082')
  assert.throws(() => inspectMeshTexture(glb(false)))
  assert.throws(() => inspectMeshTexture(glb(true, d => { d.images[0].uri = 'https://invalid.example' })))
})

function viewer(t: any) {
  const bitmapQueue: ((image: any) => void)[] = []
  let closed = 0, frame: (() => void) | undefined
  const globals: Record<string, any> = {
    devicePixelRatio: 1,
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: (fn: () => void) => { frame = fn; return 1 },
    cancelAnimationFrame: () => { frame = undefined },
    createImageBitmap: () => new Promise(resolve => bitmapQueue.push(resolve)),
  }
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true })
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : Reflect.deleteProperty(globalThis, key))
  }
  const canvas: any = { clientWidth: 640, clientHeight: 480, addEventListener() {},
    toBlob(fn: (b: Blob) => void) { fn(new Blob([String(this.width)], { type: 'image/png' })) } }
  const gl = new Proxy<any>({
    NO_ERROR: 0, getError: () => 0, getShaderParameter: () => true, getProgramParameter: () => true,
    getParameter: () => 4096, createTexture: () => ({}),
    get drawingBufferWidth() { return canvas.width }, get drawingBufferHeight() { return canvas.height },
  }, { get: (obj, key) => key in obj ? obj[key] : () => undefined })
  canvas.getContext = () => gl
  const result = createMeshViewer(canvas)
  t.after(() => result.destroy())
  return { result, canvas, resolveBitmap: () => bitmapQueue.shift()!({ width: 512, height: 512, close() { closed++ } }),
    closed: () => closed, animating: () => !!frame }
}

test('v1 stays synchronous, colored meshes decode locally and snapshots restore the viewport', async t => {
  const v = viewer(t)
  const stats = { vertices: 3, triangles: 1 }
  assert.deepEqual(v.result.setMesh(glb(false)), stats)
  assert.throws(() => v.result.setMesh(glb(true)), /loadMesh/)
  const pending = v.result.loadMesh(glb(true))
  v.resolveBitmap()
  assert.deepEqual(await pending, { ...stats, textureSize: 512 })
  assert.equal(v.closed(), 1)
  v.result.setMode('clay')
  assert.throws(() => v.result.setMode('invalid'))
  const png = await v.result.snapshot()
  assert.equal(png.type, 'image/png')
  assert.equal(await png.text(), '2048')
  assert.deepEqual([v.canvas.width, v.canvas.height], [640, 480])
  await assert.rejects(v.result.snapshot(9000))
  v.result.setAutoRotate(true)
  assert(v.animating())
  v.result.setAutoRotate(false)
  assert(!v.animating())
  assert.deepEqual(await v.result.loadMesh(glb(false)), { ...stats, textureSize: 0 })
})

test('external, malformed and oversized mesh data cannot reach texture decoding', async t => {
  const v = viewer(t)
  const bad = [
    (d: any) => { d.buffers[0].uri = 'remote.bin' },
    (d: any) => { d.images[0].uri = 'remote.png' },
    (d: any) => { d.materials[0].pbrMetallicRoughness.roughnessFactor = 2 },
    (d: any) => { d.accessors[3].count = 1_000_001 },
    (d: any) => { d.bufferViews[4].byteOffset -= 4 },
    (d: any) => { d.extensions = {} },
    (d: any) => { d.accessors[1].sparse = {} },
  ]
  for (const change of bad) await assert.rejects(v.result.loadMesh(glb(true, change)))
  const broken = glb(true)
  const data = new DataView(broken)
  data.setFloat32(data.getUint32(12, true) + 28 + 84, NaN, true)
  await assert.rejects(v.result.loadMesh(broken))
  const oversized = glb(true)
  const raw = Buffer.from(oversized)
  raw.writeUInt32BE(16384, raw.indexOf('IHDR') + 4)
  await assert.rejects(v.result.loadMesh(oversized))
  assert.equal(v.closed(), 0)
})

test('a late texture cannot replace a new selection or revive a disposed viewer', async t => {
  const v = viewer(t)
  const superseded = v.result.loadMesh(glb(true))
  v.result.setMesh(glb(false))
  v.resolveBitmap()
  await assert.rejects(superseded, { name: 'AbortError' })
  const controller = new AbortController()
  const cancelled = v.result.loadMesh(glb(true), controller.signal)
  controller.abort()
  v.resolveBitmap()
  await assert.rejects(cancelled, { name: 'AbortError' })
  const last = v.result.loadMesh(glb(true))
  v.result.setAutoRotate(true)
  v.result.destroy()
  v.resolveBitmap()
  await assert.rejects(last, { name: 'AbortError' })
  assert.equal(v.closed(), 3)
  assert(!v.animating())
  await assert.rejects(v.result.snapshot())
})
