import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { test } from 'vitest'
import { referenceLimits, REVIEW_TILE_SIZE as side, reviewPixels } from '../scripts/style-examples/review-pixels'

const execute = promisify(execFile)
const ffmpeg = process.env.FFMPEG || 'ffmpeg'
const hasFfmpeg = spawnSync(ffmpeg, ['-version'], { stdio: 'ignore', windowsHide: true }).status === 0
const references = new URL('../assets/generation-references/', import.meta.url)

async function readFilm(id, tiles) {
  const width = side * tiles
  const { stdout } = await execute(ffmpeg, [
    '-v', 'error', '-threads', '1', '-filter_threads', '1', '-i', fileURLToPath(new URL(id + '.jpg', references)),
    '-vf', 'scale=' + width + ':' + side * 2, '-frames:v', '1', '-pix_fmt', 'rgba', '-c:v', 'rawvideo',
    '-threads', '1', '-f', 'rawvideo', 'pipe:1',
  ], { encoding: 'buffer', windowsHide: true })
  assert.equal(stdout.byteLength, width * side * 8, id)
  return [0, 1].map(row => Array.from({ length: tiles }, (_, tile) => {
    const data = new Uint8ClampedArray(side * side * 4)
    for (let y = 0; y < side; y++) {
      const offset = ((row * side + y) * width + tile * side) * 4
      data.set(stdout.subarray(offset, offset + side * 4), y * side * 4)
    }
    return { width: side, height: side, data }
  }))
}

function smallAccent(frame, index) {
  const data = frame.data.slice()
  for (let y = 110; y < 113; y++) {
    for (let x = 25 + index * 9; x < 29 + index * 9; x++) {
      const offset = (y * side + x) * 4
      data.set([255 - data[offset], 255 - data[offset + 1], 255 - data[offset + 2], 255], offset)
    }
  }
  return { ...frame, data }
}

function flatFill(index) {
  const data = new Uint8ClampedArray(side * side * 4)
  for (let offset = 0; offset < data.length; offset += 4) data.set([30 + index * 30, 81, 151, 255], offset)
  return { width: side, height: side, data }
}

test.skipIf(!hasFfmpeg)('all reference films pass their pixel review and reject tiny accents and flat color changes', async () => {
  const catalog = JSON.parse(await readFile(new URL('index.json', references), 'utf8'))
  const entries = Object.entries(catalog)
  assert.equal(entries.length, 134)
  const failures = []
  for (let offset = 0; offset < entries.length; offset += 4) {
    const reviewed = await Promise.allSettled(entries.slice(offset, offset + 4).map(async ([id, entry]) => {
      const [staging, action] = await readFilm(id, entry.frameIndices.length)
      const limits = referenceLimits(staging, action, id === 'doorless-swiss-kinetic' ? .025 : 0)
      assert.ok(reviewPixels(action, limits).movingPairs.length, id + ' genuine motion')
      const still = staging[Math.floor(staging.length / 2)]
      assert.equal(reviewPixels(action.map((_, index) => smallAccent(still, index)), limits).movingPairs.length, 0,
        id + ' tiny moving accent')
      assert.equal(reviewPixels(action.map((_, index) => flatFill(index)), limits).failure, 'sparse-shot', id + ' flat color')
    }))
    failures.push(...reviewed.filter(result => result.status === 'rejected').map(result => String(result.reason)))
  }
  assert.deepEqual(failures, [])
}, 120_000)
