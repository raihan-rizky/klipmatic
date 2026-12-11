import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'

const endpoint = process.env.HYPERFRAMES_RENDERER_URL ?? 'http://127.0.0.1:59020'
const outputDir = resolve(process.env.SMOKE_OUTPUT_DIR ?? '.superpowers/sdd/2026-12-12-hyperframes-projects/render-evidence')
const source = await readFile(new URL('./fixtures/composition/index.html', import.meta.url), 'utf8')
const bundle = { version: 1, files: { 'index.html': source }, assets: [], output: { width: 1080, height: 1920, fps: 30, duration: 10 } }
await mkdir(outputDir, { recursive: true })
for (const stage of ['validate', 'render']) {
  const started = Date.now()
  const response = await fetch(endpoint + '/render', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ stage, bundle }), signal: AbortSignal.timeout(630_000) })
  const result = await response.json()
  if (!response.ok) throw new Error(JSON.stringify({ status: response.status, ...result }))
  await writeFile(resolve(outputDir, `${stage}-poster.png`), Buffer.from(result.poster.base64, 'base64'))
  if (result.video) await writeFile(resolve(outputDir, 'fixture.mp4'), Buffer.from(result.video.base64, 'base64'))
  const evidence = { stage, durationMs: Date.now() - started, sourceHash: result.sourceHash, probe: result.probe, bytes: result.video?.bytes, sha256: result.video?.sha256 }
  await writeFile(resolve(outputDir, `${stage}.json`), JSON.stringify(evidence, null, 2))
  console.log(evidence)
}
