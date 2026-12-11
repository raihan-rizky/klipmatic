import { readFile, writeFile } from 'node:fs/promises'
import { runComposition } from '../src/runtime'

try {
  const html = await readFile(process.argv[2]!, 'utf8')
  const stage = process.argv[3] === 'render' ? 'render' : 'validate'
  const started = Date.now()
  const result = await runComposition({ stage, bundle: { version: 1, files: { 'index.html': html }, assets: [], output: { width: 1080, height: 1920, fps: 30, duration: 10 } } }, { diagnostic: (event, detail) => console.log(event, detail.slice(0, 1000)) })
  await writeFile('/tmp/hyperframes-fixture.png', Buffer.from(result.poster.base64, 'base64'))
  if (result.video) await writeFile('/tmp/hyperframes-fixture.mp4', Buffer.from(result.video.base64, 'base64'))
  console.log(JSON.stringify({ stage, sourceHash: result.sourceHash, probe: result.probe, bytes: result.video?.bytes, durationMs: Date.now() - started }))
} catch (error) {
  console.error((error as Error).stack)
  process.exitCode = 1
}
