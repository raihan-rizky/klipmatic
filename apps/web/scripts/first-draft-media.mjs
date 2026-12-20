import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { BufferSource, Input, MP4 } from 'mediabunny'

function ffmpeg(args, maxBuffer = 16 * 1024 * 1024) {
  return execFileSync(process.env.FFMPEG || 'ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-xerror', ...args],
    { maxBuffer, windowsHide: true })
}

function decodedInk(pixels, layer, width, height) {
  const [r, g, b] = layer.color.match(/\w\w/g).map(value => parseInt(value, 16))
  let left = width, top = height, right = -1, bottom = -1, count = 0
  for (let y = Math.max(0, Math.floor(layer.y * height)); y < Math.min(height, (layer.y + layer.height) * height); y++) {
    for (let x = Math.max(0, Math.floor(layer.x * width)); x < Math.min(width, (layer.x + layer.width) * width); x++) {
      const i = (y * width + x) * 3
      if (Math.max(Math.abs(pixels[i] - r), Math.abs(pixels[i + 1] - g), Math.abs(pixels[i + 2] - b)) > 28) continue
      left = Math.min(left, x); right = Math.max(right, x)
      top = Math.min(top, y); bottom = Math.max(bottom, y); count++
    }
  }
  return count ? { left, top, width: right - left + 1, height: bottom - top + 1, count } : null
}

function pcm(file) {
  const data = ffmpeg(['-i', file, '-vn', '-af', 'pan=mono|c0=c0', '-ar', '24000', '-f', 'f32le', 'pipe:1'])
  return new Float32Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.length))
}

function verifyPops(file, sounds, fps) {
  const reference = pcm(fileURLToPath(new URL('../public/presets/sfx/pop.wav', import.meta.url)))
  const audio = pcm(file)
  return sounds.map(sound => {
    assert.equal(sound.soundId, 'builtin:sfx:pop')
    assert.equal(sound.volume, .30)
    const at = Math.round(sound.start / fps * 24000)
    let correlation = 0, offset = 0, amplitude = 0
    for (let pos = Math.max(0, at - 1200); pos <= Math.min(audio.length - reference.length, at + 1200); pos++) {
      let ab = 0, aa = 0, bb = 0, peak = 0
      for (let j = 0; j < reference.length; j += 2) {
        const a = audio[pos + j], b = reference[j]
        ab += a * b; aa += a * a; bb += b * b
        peak = Math.max(peak, Math.abs(a))
      }
      const value = ab / Math.sqrt(aa * bb)
      if (value > correlation) { correlation = value; offset = pos; amplitude = peak }
    }
    const peakDb = 20 * Math.log10(amplitude)
    assert.ok(correlation > .94 && peakDb > -32 && peakDb < -7, 'Decoded soft pop differs from the bundled sample')
    return { seconds: offset / 24000, correlation, peakDb }
  })
}

function pixelsAt(file, frame, output) {
  const pixels = ffmpeg(['-ss', String(frame / output.fps), '-i', file, '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'])
  assert.equal(pixels.length, output.width * output.height * 3)
  return pixels
}

function compareKopiArtwork(file, doc, scenes) {
  const [opening, middle, close] = scenes
  const drawings = group => doc.layers.filter(layer => layer.groupId === group.id && layer.kind === 'shape' && !layer.link)
  const box = (group, index, part) => group.samples.at(index).bounds[part.id]
  const rising = (group, part) => {
    const seen = group.samples.map(sample => sample.bounds[part.id]).filter(Boolean)
    return seen.length > 1 && seen.at(-1).y < seen[0].y - 1
  }
  const rgb = color => color.match(/\w\w/g).map(v => parseInt(v, 16))
  const sun = drawings(opening).find(part => {
    const [r, g, b] = rgb(part.color)
    return r > 165 && g > b + 30 && r > g + 25 && rising(opening, part)
  })
  assert.ok(sun, 'Opening shot needs a rising orange sun')
  const curvedStrokes = part => (part.drawing ?? []).filter(path => path.stroke > 0 &&
    path.commands.some(([op]) => op === 'Q' || op === 'C')).flatMap(path => path.commands.filter(([op]) => op === 'M'))
  const steam = drawings(middle).filter(part => rising(middle, part) && curvedStrokes(part).length)
  assert.ok(steam.reduce((n, part) => n + curvedStrokes(part).length, 0) >= 2, 'Two curved steam strokes must rise')
  const carried = []
  for (const part of drawings(close)) {
    const suffix = part.id.slice(close.id.length)
    const old = drawings(middle).find(layer => layer.id === middle.id + suffix)
    if (!old) continue
    assert.equal(part.color, old.color)
    assert.deepEqual(part.drawing, old.drawing)
    assert.equal(part.shape, old.shape)
    const previous = box(middle, -1, old), next = box(close, 0, part)
    assert.ok(previous && next && ['x', 'y', 'width', 'height'].every(key => Math.abs(previous[key] - next[key]) <= 1),
      'Cup changes pose across the cut: ' + part.name)
    assert.ok(rising(close, part), 'Closing cup must rise as an assembly')
    carried.push(part)
  }
  assert.ok(carried.length >= 2, 'Expected independent cup parts on both sides of the cut')
  const cream = color => {
    const [r, g, b] = rgb(color)
    return r > 185 && g > 165 && b > 115 && r >= g && g >= b && r - b >= 9
  }
  const bowl = carried.filter(part => cream(part.color)).sort((a, b) => b.width * b.height - a.width * a.height)[0]
  assert.ok(bowl, 'Expected cream cup artwork')
  const travel = []
  for (const [group, parts] of [[opening, [sun]], [middle, steam], [close, [bowl]]]) {
    const title = doc.layers.find(l => l.groupId === group.id && l.kind === 'text')
    assert.ok(cream(title.color), 'Expected cream lettering')
    const [r, g, b] = rgb(doc.layers.find(l => l.groupId === group.id && l.kind === 'background').color)
    assert.ok(b > r && b >= g && b < 125, 'Expected a midnight-blue background')
    const samples = group.samples.filter(s => s.frame >= group.start + 24 && s.frame <= group.end - 12)
    const readings = [samples[0], samples.at(-1)].map(sample => {
      const { width, height } = doc.output
      const pixels = pixelsAt(file, sample.frame, doc.output)
      return parts.map(part => {
        const bounds = sample.bounds[part.id]
        assert.ok(bounds, 'Missing visible artwork: ' + part.name)
        const ink = decodedInk(pixels, { color: part.drawing?.[0]?.color ?? part.color, x: bounds.x / width,
          y: bounds.y / height, width: bounds.width / width, height: bounds.height / height }, width, height)
        assert.ok(ink, 'Missing artwork in decoded frame: ' + part.name)
        return ink.top
      })
    })
    parts.forEach((part, i) => {
      const upPixels = readings[0][i] - readings[1][i]
      assert.ok(upPixels > 1, 'Expected visible upward motion in decoded MP4: ' + part.name)
      travel.push({ part: part.name, upPixels, first: samples[0].frame, last: samples.at(-1).frame })
    })
  }
  return { carried: carried.map(part => part.name), steam: steam.map(layer => layer.name), travel }
}

function eclipseCrossing(file, doc, scenes) {
  const view = scenes.find(scene => scene.id === 'scene-disk')
  const sun = doc.layers.find(layer => layer.id === 'scene-disk-sun')
  const moon = doc.layers.find(layer => layer.id === 'scene-disk-moon')
  const x = Math.round((sun.x + sun.width / 2) * doc.output.width)
  const y = Math.round((sun.y + sun.height / 2) * doc.output.height)
  // Decode the one output pixel at the solar center throughout the shot.
  const pixels = ffmpeg(['-i', file, '-an', '-vf', 'format=rgb24,crop=1:1:' + x + ':' + y, '-f', 'rawvideo', 'pipe:1'])
  const near = (frame, color) => color.match(/\w\w/g).every((c, i) => Math.abs(parseInt(c, 16) - pixels[3 * frame + i]) < 24)
  assert.ok(near(view.start, sun.color) && near(view.end - 1, sun.color), 'Sun must be uncovered at each end of the Earth view')
  const covered = []
  for (let frame = view.start; frame < view.end; frame++) if (near(frame, moon.color)) covered.push(frame)
  assert.ok(covered.length > 2 && covered.at(-1) - covered[0] === covered.length - 1, 'Expected one lunar transit across the solar center')
  return { firstCoveredFrame: covered[0], lastCoveredFrame: covered.at(-1), center: [x, y] }
}

export async function inspectMedia(file, doc, scenes, example, sheet) {
  const benchmark = example === 'kopi-pagi'
  const bytes = await readFile(file)
  const input = new Input({ source: new BufferSource(bytes), formats: [MP4] })
  try {
    const video = await input.getPrimaryVideoTrack()
    const audio = await input.getPrimaryAudioTrack()
    const { width, height, duration, fps } = doc.output
    assert.equal(video.displayWidth, width); assert.equal(video.displayHeight, height)
    assert.equal(await video.getCodec(), 'avc')
    const stats = await video.computePacketStats()
    assert.equal(stats.packetCount, fps * duration)
    assert.ok(Math.abs(await video.computeDuration() - await video.getFirstTimestamp() - duration) < 1 / fps)
    assert.ok(Math.abs(stats.averagePacketRate - fps) < .1)
    const decoded = ffmpeg(['-progress', 'pipe:1', '-i', file, '-map', '0:v:0', '-f', 'null', '-']).toString()
    assert.equal(Number([...decoded.matchAll(/^frame=(\d+)/gm)].at(-1)?.[1]), fps * duration)
    const sounds = doc.layers.filter(layer => layer.kind === 'sound' && !layer.hidden)
    assert.equal(Boolean(audio), sounds.length > 0)
    const titles = []
    for (const layer of doc.layers.filter(layer => layer.kind === 'text' && !layer.hidden)) {
      const group = scenes.find(scene => scene.id === layer.groupId)
      const settled = Math.min(layer.end - 1, layer.start + Math.ceil(.8 * fps))
      const sample = Math.min(layer.end - 1, layer.start + 2 * fps)
      const last = Math.max(sample, layer.end - Math.ceil(.4 * fps))
      const ink = []
      for (const frame of new Set([settled, sample, last])) {
        const pixels = pixelsAt(file, frame, doc.output)
        const bounds = decodedInk(pixels, layer, width, height)
        assert.ok(bounds, 'Missing decoded title ink: ' + layer.text)
        ink.push({ frame, ...bounds })
      }
      if (benchmark) {
        assert.equal(layer.start, group.start); assert.equal(layer.end, group.end)
        assert.ok(last - settled >= 3 * fps && ink.every(box => Math.abs(box.width - ink[0].width) <= 3 &&
          Math.abs(box.top - ink[0].top) <= 3 && Math.abs(box.left + box.width / 2 - width / 2) < 8),
          'Settled lettering must be centered and held for reading')
        for (const sample of group.samples) {
          for (const part of doc.layers.filter(item => item.kind === 'shape' && item.groupId === group.id)) {
            const art = sample.bounds[part.id]
            if (art) assert.ok(art.y + art.height <= ink[0].top || art.y >= ink[0].top + ink[0].height ||
              art.x + art.width <= ink[0].left || art.x >= ink[0].left + ink[0].width, 'Title intersects ' + part.name)
          }
        }
      }
      titles.push({ text: layer.text, ink })
    }
    let cup, pops
    if (benchmark) {
      assert.deepEqual([width, height, fps, duration], [1080, 1920, 30, 15])
      assert.deepEqual(scenes.map(s => [s.start, s.end]), [[0,150],[150,300],[300,450]])
      assert.deepEqual(titles.map(t => t.text), ['Selamat pagi','Kopi Pagi','Seduh harimu'])
      const brand = titles[1].ink.find(box => box.frame === 210)
      assert.ok(brand && brand.width >= 594 && brand.width <= 756, 'Brand ink at 7 seconds: ' + brand?.width)
      assert.equal(doc.sceneTransitions?.length, 2)
      assert.ok(doc.sceneTransitions.every(cut => ['wipe', 'fade-through-color'].includes(cut.style) && cut.durationFrames > 0))
      assert.ok(sounds.length > 0)
      cup = compareKopiArtwork(file, doc, scenes)
      pops = verifyPops(file, sounds, fps)
    }
    const eclipse = example === 'solar-eclipse' ? eclipseCrossing(file, doc, scenes) : undefined
    const frames = scenes.map(scene => Math.min(scene.end - 1, scene.start + 2 * fps))
    if (eclipse) frames.push(Math.round((eclipse.firstCoveredFrame + eclipse.lastCoveredFrame) / 2), scenes.at(-1).end - 1)
    ffmpeg(['-y', '-i', file, '-vf', 'select=' + frames.map(n => 'eq(n\\,' + n + ')').join('+') +
      ',scale=360:-2,tile=' + frames.length + 'x1', '-frames:v', '1', '-q:v', '2', sheet])
    return { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), width, height,
      frames: stats.packetCount, duration, fps, titles, cup, pops, eclipse, scenes }
  } finally { input.dispose() }
}
