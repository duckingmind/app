export type MeshViewer = {
  setMesh(bytes: ArrayBuffer): { vertices: number; triangles: number }
  loadMesh(bytes: ArrayBuffer, signal?: AbortSignal): Promise<{ vertices: number; triangles: number; textureSize: number }>
  setMode(mode: 'color' | 'clay'): void
  snapshot(side?: 512 | 1024 | 2048 | 4096): Promise<Blob>
  setAutoRotate(active: boolean): void
  reset(): void
  rotate(dx: number, dy: number): void
  magnify(factor: number): void
  destroy(): void
}
export function createMeshViewer(canvas: HTMLCanvasElement): MeshViewer
export function inspectMeshGeometry(bytes: ArrayBuffer): { vertices: number; triangles: number }
export function inspectMeshTexture(bytes: ArrayBuffer): {
  png: Uint8Array<ArrayBuffer>
  textureSize: number
  vertices: number
  triangles: number
}
