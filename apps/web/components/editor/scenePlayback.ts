import type { ActiveTimelineItem } from '@klipmatic/engine'
import type { Composition } from '../../../../packages/hyperframes/src/layers'
import type { ResolvedMediaAsset } from '@/lib/clipTypes'
import { openScenePlacement } from '@/lib/scenePlacementMedia'
import type { PlaybackMedia } from './timelinePlayback'

function cuePlayer(context: AudioContext, buffer: AudioBuffer, end: number): PlaybackMedia {
  let source: AudioBufferSourceNode | null = null
  let offset = 0,
    since = 0
  const stop = () => {
    if (source) {
      offset += context.currentTime - since
      source.stop()
      source.disconnect()
      source = null
    }
  }
  const start = () => {
    if (source || offset >= end) return
    source = context.createBufferSource()
    source.buffer = buffer
    source.connect(context.destination)
    since = context.currentTime
    source.start(since, Math.max(0, offset), Math.max(0, end - offset))
  }
  return {
    muted: false,
    get currentTime() {
      return offset + (source ? context.currentTime - since : 0)
    },
    set currentTime(value: number) {
      const resume = !!source
      stop()
      offset = value
      if (resume) start()
    },
    get paused() {
      return source === null
    },
    async play() {
      if (context.state === 'suspended') await context.resume()
      if (!this.muted) start()
    },
    pause: stop,
  }
}

export function createScenePlayback() {
  const sessions = new Map<
    string,
    { doc: Composition; abort: AbortController; opening: ReturnType<typeof openScenePlacement> }
  >()
  const frames = new Map<string, HTMLCanvasElement>()
  const audio = new Map<string, { media: PlaybackMedia; asset: string; end: number }>()
  let context: AudioContext | undefined
  let version = 0
  function release(id: string) {
    const session = sessions.get(id)
    session?.abort.abort()
    void session?.opening.then(
      (source) => source.close(),
      () => {},
    )
    for (const [clip, player] of audio)
      if (player.asset === id) {
        player.media.pause()
        audio.delete(clip)
      }
    sessions.delete(id)
    frames.delete(id)
  }
  return {
    frames,
    media: (clip: string) => audio.get(clip)?.media,
    retain(assets: ResolvedMediaAsset[]) {
      for (const [id, session] of sessions)
        if (!assets.some((asset) => asset.id === id && asset.scene?.document === session.doc)) release(id)
    },
    async prepare(
      active: ActiveTimelineItem[],
      assets: ResolvedMediaAsset[],
      playing: boolean,
      ends: Map<string, number>,
      override?: { assetId: string; document: Composition },
    ) {
      const ticket = ++version
      for (const item of active) {
        const scene = assets.find((asset) => asset.id === item.assetId)?.scene
        if (!scene) continue
        let session = sessions.get(item.assetId)
        if (!session || session.doc !== scene.document) {
          if (session) release(item.assetId)
          const abort = new AbortController()
          session = {
            doc: scene.document,
            abort,
            opening: openScenePlacement(scene.document, scene.images, abort.signal),
          }
          sessions.set(item.assetId, session)
        }
        try {
          const source = await session.opening
          if (ticket !== version || session.abort.signal.aborted) return
          if (item.trackType === 'video') {
            const frame = await source.frameAt(
              item.sourceTime,
              override?.assetId === item.assetId ? override.document : scene.document,
            )
            if (ticket === version) frames.set(item.assetId, frame)
          } else if (item.trackType === 'audio' && !item.muted && playing) {
            const end = ends.get(item.clipId)!
            const player = audio.get(item.clipId)
            if (player && player.end === end) continue
            player?.media.pause()
            const buffer = await source.audio()
            if (!buffer || ticket !== version || session.abort.signal.aborted) continue
            context ??= new AudioContext()
            const media = cuePlayer(context, buffer, end)
            media.currentTime = item.sourceTime
            audio.set(item.clipId, { media, asset: item.assetId, end })
          }
        } catch (cause) {
          if (session.abort.signal.aborted || ticket !== version) return
          release(item.assetId)
          throw new Error('Generated scene: ' + (cause instanceof Error ? cause.message : 'Media unavailable.'))
        }
      }
    },
    clear() {
      version++
      for (const id of [...sessions.keys()]) release(id)
      if (context) void context.close().catch(() => {})
      context = undefined
    },
  }
}
