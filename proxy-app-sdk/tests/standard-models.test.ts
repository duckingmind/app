import assert from 'node:assert/strict'
import test from 'node:test'
import { createStandardModels } from '../src/standard-models.ts'

function fixture() {
  const requests: Array<{path:string;body:any}> = []
  const api = { request: async <T,>(path:string, init?:RequestInit) => {
    const body = init?.body && JSON.parse(String(init.body))
    requests.push({path,body})
    const data = path === '/estimates' ? {known:true, amount:0.03, currency:'USD', binding:{
      standard_model:body.standard_model, operation:body.operation || 'generation', model:'implementation',parameters:{},
      variant:body.selection?.mode === 'pinned' ? 'wf@release-3' : 'default-release',
    }} : path === '/media/assets/hero' ? {id:'hero',content_type:'image/png',url:'https://example.com/hero.png'}
      : path === '/images/generations' ? {id:'img1',status:'completed',data:[{asset_id:'hero'}]}
      : path === '/videos' ? {id:'vid1',status:'queued'} : {id:'vid1',status:'completed',asset_id:'movie'}
    return data as T
  }}
  return {requests,api}
}
test('compose image and video via asset IDs, no tier join or signed URL in preview', async () => {
  const {api,requests}=fixture()
  const calls = createStandardModels(api)
  const photo = await (await calls.prepare({ standard_model: 'image@1', prompt: 'product' })).submit('hero-key')
  assert.equal(photo.assets[0].asset_id, 'hero')
  const selection = { mode: 'pinned', targets: [{ model: 'implementation', workflow_id: 'release-3' }] } as const
  const run = await calls.prepare({
    standard_model: 'video@1', selection, prompt: 'zoom', output: { duration_s: 5 },
    references: [{ role: 'first_frame', asset_id: photo.assets[0].asset_id }],
  })
  assert.deepEqual(requests[2].body, {
    standard_model: 'video@1', operation: 'generation', selection,
    reference_counts: { first_frame: 1 }, output: { duration_s: 5 },
  })
  assert.equal(requests.length,3)
  const submitted=await run.submit('opening-key')
  assert.equal(requests[4].body.variant,'wf@release-3')
  assert.deepEqual(requests[4].body.input_references,[{type:'image_url',role:'first_frame',image_url:{url:'https://example.com/hero.png'}}])
  await assert.rejects(run.submit('other-key'),/Already submitted/)
  assert.equal((await calls.read(submitted)).assets[0].asset_id,'movie')
  assert.equal((await calls.recover('video@1','opening-key')).task_id,'vid1')
  assert.deepEqual(requests.map(r=>r.path),['/estimates','/images/generations','/estimates','/media/assets/hero','/videos','/videos/vid1','/videos/by-idempotency-key/opening-key'])
})

test('same client accepts dynamic references with no prior configuration', async () => {
  const { api, requests } = fixture()
  const calls = createStandardModels(api)
  for (const role of ['first_frame', 'reference_image'] as const) {
    await calls.prepare({ standard_model: 'video@1', prompt: 'zoom', references: [{ role, asset_id: 'hero' }] })
  }
  assert.deepEqual(requests.map(r => r.body.reference_counts), [{ first_frame: 1 }, { reference_image: 1 }])
  // @ts-expect-error Runtime validation must also protect plain JavaScript callers.
  await assert.rejects(calls.prepare({ standard_model: 'image@1', operation: 'cutout' }), /source_image/)
  assert.equal(requests.length, 2)
  const denied = createStandardModels({ request: async <T,>() => ({ known: false, reason_code: 'supply_unavailable' }) as T })
  await assert.rejects(denied.prepare({ standard_model: 'video@1', prompt: 'zoom' }), { code: 'supply_unavailable' })
})
