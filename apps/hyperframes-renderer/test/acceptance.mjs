import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
import { fixture } from './fixture.mjs'

const endpoint = process.env.HYPERFRAMES_RENDERER_URL
if (!endpoint) throw new Error('Set HYPERFRAMES_RENDERER_URL to an isolated test renderer.')
const directory = resolve(process.env.SMOKE_OUTPUT_DIR ?? '.superpowers/sdd/2026-12-12-hyperframes-projects/render-evidence')
await mkdir(directory, { recursive: true })
const evidence = []
for (const [label, width, height, duration] of [['landscape',1920,1080,10],['square',1080,1080,15],['portrait30',1080,1920,30]]) {
  const started = Date.now()
  const response = await fetch(endpoint+'/render',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({stage:'render',bundle:fixture(width,height,duration)}),signal:AbortSignal.timeout(630000)})
  const result = await response.json()
  assert.equal(response.status,200,JSON.stringify(result))
  assert.deepEqual(result.probe,{width,height,fps:30,duration,codec:'h264',pixelFormat:'yuv420p',hasAudio:false})
  assert(result.resolvedStyle.fontFamilies.some(font=>font.includes('Inter')))
  await writeFile(resolve(directory,label+'.mp4'),Buffer.from(result.video.base64,'base64'))
  await writeFile(resolve(directory,label+'.png'),Buffer.from(result.poster.base64,'base64'))
  evidence.push({label,durationMs:Date.now()-started,probe:result.probe,sha256:result.video.sha256,bytes:result.video.bytes,resolvedStyle:result.resolvedStyle})
  console.log(evidence.at(-1))
  await writeFile(resolve(directory,'acceptance.json'),JSON.stringify(evidence,null,2))
}
const denied=fixture(1080,1080,10)
denied.files['index.html']=denied.files['index.html'].replace('</body>','<script>fetch("https://example.com/").catch(()=>{})</script></body>')
const response=await fetch(endpoint+'/render',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({stage:'validate',bundle:denied}),signal:AbortSignal.timeout(60000)})
assert.equal(response.status,422)
console.log({deniedExternalResource:true,status:response.status})
