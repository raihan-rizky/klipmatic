'use client'

import { CAPTION_FONTS, type ClipStyle, type ClipStyleFrame, type EditSpecV3, type TranscriptWord } from '@klipmatic/engine'
import { prepareCanvasFont } from '../../../../packages/hyperframes/src/layer-canvas-media'
import { createClipStyleMotion, type ClipMotionTimeline } from './motion'

export interface ClipStyleSampler {
  frameAt(time: number): ClipStyleFrame
  dispose(): void
}

type RuntimeWindow = Window & {
  gsap?: Parameters<typeof createClipStyleMotion>[0]
  __timelines?: Record<string, ClipMotionTimeline>
  __hf?: { seek?: (seconds: number) => void }
  __player?: { seek?: (seconds: number) => void }
  __renderReady?: boolean
  __hfStartupError?: unknown
}

const runtimePath = '/hyperframes-clip-runtime/'
const compositionId = 'klipmatic-clip-style'
const loadError = 'Gaya klip gagal dimuat.'
let fontsReady: Promise<void> | undefined

export async function prepareCaptionFont(value: string) {
  const font = CAPTION_FONTS.find(item => item.value === value)
  if (font && 'weight' in font) {
    try { await prepareCanvasFont(font.label, font.weight) }
    catch { throw new Error(`Font caption ${font.label} belum bisa dimuat. Coba lagi atau pilih font lain.`) }
  }
}

function loadFonts(): Promise<void> {
  fontsReady ??= Promise.all([
    new FontFace('Klipmatic Clip Inter', 'url(/hyperframes-fonts/Inter-700.woff2)', { weight: '700' }).load(),
    new FontFace('Klipmatic Clip Playfair', 'url(/hyperframes-fonts/PlayfairDisplay-700.woff2)', { weight: '700' }).load(),
  ]).then(fonts => {
    fonts.forEach(font => document.fonts.add(font))
  }).catch((error: unknown) => {
    fontsReady = undefined
    throw error
  })
  return fontsReady
}

function loadScript(doc: Document, filename: string, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const script = doc.createElement('script')
    const timer = window.setTimeout(() => finish(new Error(loadError)), 10000)
    const abort = () => finish(signal?.reason ?? new Error(loadError))
    function finish(error?: unknown) {
      window.clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      script.onload = script.onerror = null
      if (error) {
        script.remove()
        reject(error)
      } else resolve()
    }
    script.src = new URL(runtimePath + filename, window.location.origin).href
    script.onload = () => finish()
    script.onerror = () => finish(new Error(loadError))
    if (signal?.aborted) abort()
    else {
      signal?.addEventListener('abort', abort, { once: true })
      doc.head.append(script)
    }
  })
}

async function waitForRuntime(realm: RuntimeWindow, signal?: AbortSignal): Promise<(seconds: number) => void> {
  const deadline = Date.now() + 8000
  for (;;) {
    signal?.throwIfAborted()
    if (realm.__hfStartupError || Date.now() >= deadline) throw new Error(loadError)
    if (realm.__renderReady) {
      if (realm.__hf?.seek) return realm.__hf.seek.bind(realm.__hf)
      if (realm.__player?.seek) return realm.__player.seek.bind(realm.__player)
    }
    await new Promise<void>(resolve => window.setTimeout(resolve, 25))
  }
}

export async function createClipStyleSampler(
  style: ClipStyle,
  spec: EditSpecV3,
  words: TranscriptWord[],
  signal?: AbortSignal,
): Promise<ClipStyleSampler> {
  signal?.throwIfAborted()
  const host = document.createElement('iframe')
  host.title = 'HyperFrames clip style'
  host.setAttribute('aria-hidden', 'true')
  host.tabIndex = -1
  Object.assign(host.style, { position: 'fixed', left: '-10000px', top: '0', width: '1px', height: '1px', border: '0', pointerEvents: 'none' })
  document.body.append(host)
  let motion: ReturnType<typeof createClipStyleMotion> | undefined
  const dispose = () => {
    motion?.timeline.kill()
    host.remove()
  }
  try {
    const realm = host.contentWindow as RuntimeWindow | null
    const doc = host.contentDocument
    if (!realm || !doc) throw new Error(loadError)
    const composition = doc.createElement('main')
    composition.dataset.compositionId = compositionId
    composition.dataset.start = '0'
    composition.dataset.duration = String(spec.timeline.duration)
    composition.dataset.width = String(spec.output.width)
    composition.dataset.height = String(spec.output.height)
    composition.dataset.fps = String(spec.output.frameRate)
    doc.body.append(composition)
    await Promise.all([loadFonts(), loadScript(doc, 'gsap.js', signal)])
    if (!realm.gsap) throw new Error(loadError)
    const program = createClipStyleMotion(realm.gsap, style, spec, words)
    motion = program
    realm.__timelines = { [compositionId]: program.timeline }
    await loadScript(doc, 'hyperframes.js', signal)
    const seek = await waitForRuntime(realm, signal)
    const frameRate = spec.output.frameRate
    return {
      frameAt(time) {
        const requested = Math.max(0, Math.min(spec.timeline.duration, time))
        const outputTime = Math.floor(requested * frameRate + 0.00001) / frameRate
        seek(outputTime)
        if (Math.abs(program.timeline.time() - outputTime) > 0.00001) {
          program.timeline.seek(outputTime, true)
        }
        return program.readFrame(outputTime)
      },
      dispose,
    }
  } catch (error) {
    dispose()
    throw error
  }
}
