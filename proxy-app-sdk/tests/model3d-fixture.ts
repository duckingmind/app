import { crc32, deflateSync } from 'node:zlib'

function u32(n: number) {
  const bytes = Buffer.alloc(4)
  bytes.writeUInt32BE(n)
  return bytes
}
function chunk(name: string, data: Buffer) {
  const raw = Buffer.concat([Buffer.from(name), data])
  return Buffer.concat([u32(data.length), raw, u32(crc32(raw))])
}

// Small, in-memory viewer fixture. Topology checks for full production meshes
// are exercised separately by the producer and the signed-delivery tests.
export function glb(color: boolean, change?: (doc: any) => void, vertices = 3, triangles = 1) {
  const arrays = [
    Buffer.from(new Float32Array([-.5, 0, 0, .5, 0, 0, 0, .5, 0]).buffer),
    Buffer.from(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]).buffer),
    Buffer.from(new Uint32Array([0, 1, 2]).buffer),
  ]
  if (color) {
    arrays.push(Buffer.from(new Float32Array([0, 0, 1, 0, .5, 1]).buffer))
    arrays.push(Buffer.concat([
      Buffer.from('89504e470d0a1a0a', 'hex'),
      chunk('IHDR', Buffer.concat([u32(512), u32(512), Buffer.from([8, 2, 0, 0, 0])])),
      chunk('IDAT', deflateSync(Buffer.alloc(512 * (512 * 3 + 1)))),
      chunk('IEND', Buffer.alloc(0)),
    ]))
  }
  const counts = [vertices, vertices, triangles * 3, vertices]
  const strides = [12, 12, 4, 8]
  // Extend the preview triangle to exercise the SDK's production count bounds.
  for (const [i, count] of counts.entries()) {
    if (i < arrays.length) arrays[i] = Buffer.alloc(count * strides[i]).fill(arrays[i])
  }
  const binary = Buffer.concat(arrays)
  const doc: any = {
    asset: { version: '2.0', generator: 'Wring' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    buffers: [{ byteLength: binary.length }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, mode: 4 }] }],
    bufferViews: arrays.map((a, i) => ({ buffer: 0, byteLength: a.length,
      byteOffset: arrays.slice(0, i).reduce((n, b) => n + b.length, 0) })),
    accessors: ['VEC3', 'VEC3', 'SCALAR', 'VEC2'].slice(0, color ? 4 : 3).map((type, i) => ({
      type, bufferView: i, count: counts[i], componentType: i === 2 ? 5125 : 5126,
    })),
  }
  if (color) {
    const primitive = doc.meshes[0].primitives[0]
    primitive.attributes.TEXCOORD_0 = 3
    primitive.material = 0
    doc.images = [{ bufferView: 4, mimeType: 'image/png' }]
    doc.textures = [{ source: 0, sampler: 0 }]
    doc.samplers = [{ wrapS: 33071, wrapT: 33071, minFilter: 9987, magFilter: 9729 }]
    doc.materials = [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 }, roughnessFactor: .5, metallicFactor: 0 } }]
  }
  change?.(doc)
  const header = Buffer.from(JSON.stringify(doc))
  const padded = (n: number) => Math.ceil(n / 4) * 4
  const offset = 28 + padded(header.length)
  const bytes = new ArrayBuffer(offset + padded(binary.length))
  const out = Buffer.from(bytes)
  out.write('glTF')
  out.writeUInt32LE(2, 4)
  out.writeUInt32LE(out.length, 8)
  out.writeUInt32LE(offset - 28, 12)
  out.write('JSON', 16)
  out.fill(32, 20, offset - 8)
  header.copy(out, 20)
  out.writeUInt32LE(out.length - offset, offset - 8)
  out.write('BIN', offset - 4)
  binary.copy(out, offset)
  return bytes
}
