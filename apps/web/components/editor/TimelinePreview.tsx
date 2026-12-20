'use client'

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Pause, Play } from 'lucide-react'
import {
  drawTimelineComposite, visualLayerGeometry, type TimelineClip,
  evaluateTransitions,
  mapWordsToTimeline,
  type ActiveTimelineItem,
  type ClipStyle,
  type ClipStyleFrame,
  type EditSpecV3,
  type TimelineContext,
  type TranscriptWord,
  type VisualTransform,
} from '@klipmatic/engine'
import LayerCanvasSelection, { type CanvasSelectionProps } from '../hyperframes/LayerCanvasSelection'
import { createScenePlayback } from './scenePlayback'
import { Button } from '@/components/ui/button'
import type { ResolvedMediaAsset } from '@/lib/clipTypes'
import { createClipStyleSampler, type ClipStyleSampler } from '@/lib/clipStyle/runtime'
import { clipStyleMotionKey } from '@/lib/clipStyle/motion'
import {
  createTimelinePlaybackController,
  type TimelinePlaybackController,
} from './timelinePlayback'
import {
  createFrameThrottle,
  createRafSink,
  type FrameThrottle,
  type RafSink,
} from './frameScheduler'
import {
  CanvasSelectionOverlay,
  type CanvasSelection,
  type CanvasSelectionCommit,
} from './CanvasSelectionOverlay'

type TimelinePreviewProps = {
  spec: EditSpecV3
  assets: ResolvedMediaAsset[]
  words: TranscriptWord[]
  playhead: number
  playing: boolean
  auditionStyle?: ClipStyle | null
  onPlayheadChange: (outputTime: number) => void
  onPlayingChange: (playing: boolean) => void
  onStall: (message: string) => void
  sceneSelection?: {interaction:CanvasSelectionProps; clip:TimelineClip; primary:boolean}
  sceneOverride?: {assetId: string; document: import('../../../../packages/hyperframes/src/layers').Composition}
  errorBanner?: ReactNode
  onPrimaryVideoChange?: (video: HTMLVideoElement | null) => void
  canvasSelection?: CanvasSelection | null
  onCanvasCommit?: (commit: CanvasSelectionCommit) => void
  onAssetDrop?: (
    assetId: string,
    placement: { timelineStart?: number; transform?: VisualTransform },
  ) => void
}

function formatTime(value: number): string {
  const totalSeconds = Math.max(0, Math.floor(value))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}:${seconds.toString().padStart(2, '0')}`
}

export function TimelinePreview({
  spec,
  assets,
  words,
  playhead,
  playing,
  auditionStyle,
  onPlayheadChange,
  onPlayingChange,
  onStall,
  errorBanner = null,
  onPrimaryVideoChange,
  canvasSelection = null, sceneSelection, sceneOverride,
  onCanvasCommit,
  onAssetDrop,
}: TimelinePreviewProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const mediaPoolRef = useRef(
    new Map<string, HTMLMediaElement | HTMLImageElement>(),
  )
  const [scenes] = useState(createScenePlayback)
  const overrideRef = useRef(sceneOverride)
  overrideRef.current = sceneOverride
  useEffect(() => { scenes.retain(assets) }, [assets, scenes])
  useEffect(() => () => scenes.clear(), [scenes])
  const controllerRef = useRef<TimelinePlaybackController | null>(null)
  const reportedTimeRef = useRef(playhead)
  const [stalled, setStalled] = useState(false)
  const callbacksRef = useRef({
    onPlayheadChange,
    onPlayingChange,
    onStall,
    onPrimaryVideoChange,
  })
  callbacksRef.current = {
    onPlayheadChange,
    onPlayingChange,
    onStall,
    onPrimaryVideoChange,
  }

  const playingRef = useRef(playing)
  playingRef.current = playing
  const assetsRef = useRef(assets)
  assetsRef.current = assets
  const lastActiveRef = useRef<ActiveTimelineItem[]>([])
  const drawFrameRef = useRef<
    ((active: ActiveTimelineItem[], outputTime: number) => void) | null
  >(null)

  const sinkRef = useRef<RafSink | null>(null)
  if (sinkRef.current === null) {
    sinkRef.current = createRafSink((time) =>
      callbacksRef.current.onPlayheadChange(time),
    )
  }
  useEffect(() => () => sinkRef.current?.dispose(), [])

  const gateRef = useRef<FrameThrottle | null>(null)
  if (gateRef.current === null) {
    gateRef.current = createFrameThrottle(() => {
      drawFrameRef.current?.(lastActiveRef.current, reportedTimeRef.current)
    }, { minIntervalMs: 33 })
  }
  useEffect(() => () => gateRef.current?.cancel(), [])

  const transitionCacheRef = useRef<{
    spec: EditSpecV3 | null
    buckets: Map<number, ReturnType<typeof evaluateTransitions>>
  }>({ spec: null, buckets: new Map() })

  const mediaEntries = useMemo(() => {
    const byId = new Map(assets.map((asset) => [asset.id, asset]))
    return spec.timeline.tracks.flatMap((track) =>
      track.type === 'caption'
        ? []
        : track.clips.flatMap((clip) => {
            const asset = byId.get(clip.assetId)
            if (!asset || asset.scene || asset.status !== 'ready' || !asset.url) return []
            return [{
              clipId: clip.id,
              trackType: track.type,
              primary:
                track.type === 'video' &&
                track.id === spec.timeline.primaryTrackId,
              asset,
              muted: clip.muted,
            }]
          }),
    )
  }, [assets, spec])
  const timelineWords = useMemo(
    () => mapWordsToTimeline(words, spec),
    [spec, words],
  )
  const visibleStyle = auditionStyle === undefined ? spec.clipStyle : auditionStyle ?? undefined
  const motionKey = useMemo(
    () => visibleStyle ? clipStyleMotionKey(visibleStyle, spec, timelineWords) : null,
    [spec, timelineWords, visibleStyle],
  )
  const styleRequest = useRef<{ key: string; style: ClipStyle; spec: EditSpecV3; words: TranscriptWord[] } | null>(null)
  styleRequest.current = visibleStyle && motionKey ? { key: motionKey, style: visibleStyle, spec, words: timelineWords } : null
  const styleSampler = useRef<{ key: string; sampler: ClipStyleSampler } | null>(null)
  const [styleStatus, setStyleStatus] = useState<'idle' | 'loading' | 'ready' | 'failed'>('idle')
  const [styleRetry, setStyleRetry] = useState(0)
  useEffect(() => {
    const request = styleRequest.current
    if (!request) {
      setStyleStatus('idle')
      gateRef.current?.force()
      return
    }
    const abort = new AbortController()
    let instance: ClipStyleSampler | undefined
    setStyleStatus('loading')
    gateRef.current?.force()
    void createClipStyleSampler(request.style, request.spec, request.words, abort.signal).then(sampler => {
      if (abort.signal.aborted) {
        sampler.dispose()
        return
      }
      instance = sampler
      styleSampler.current = { key: request.key, sampler }
      setStyleStatus('ready')
      gateRef.current?.force()
    }).catch(() => {
      if (!abort.signal.aborted) setStyleStatus('failed')
    })
    return () => {
      abort.abort()
      if (styleSampler.current?.sampler === instance) styleSampler.current = null
      instance?.dispose()
    }
  }, [motionKey, styleRetry])
  const assetContextKey = useMemo(
    () => assets
      .map((asset) =>
        `${asset.id}:${asset.mediaType}:${asset.duration}:${asset.width}:${asset.height}:${asset.hasAudio}`,
      )
      .sort()
      .join('|'),
    [assets],
  )
  const timelineContext = useMemo<TimelineContext>(() => {
    const currentAssets = assetsRef.current
    const primary = spec.timeline.tracks.find(
      (track) => track.id === spec.timeline.primaryTrackId,
    )
    const candidateAssetId = primary?.clips[0]?.assetId ?? currentAssets[0]?.id ?? 'candidate'
    return {
      sourceId: 'preview',
      candidateAssetId,
      candidateDuration:
        currentAssets.find((asset) => asset.id === candidateAssetId)?.duration ??
        spec.timeline.duration,
      assets: Object.fromEntries(currentAssets.map((asset) => [asset.id, {
        id: asset.id,
        mediaType: asset.mediaType,
        duration: asset.duration,
        width: asset.width,
        height: asset.height,
        hasAudio: asset.hasAudio,
      }])),
    }
  }, [assetContextKey, spec.timeline.duration, spec.timeline.primaryTrackId, spec.timeline.tracks])

  function transitionsAt(outputTime: number) {
    const cache = transitionCacheRef.current
    if (cache.spec !== spec) {
      cache.spec = spec
      cache.buckets = new Map()
    }
    const bucket = Math.floor(outputTime * spec.output.frameRate)
    let value = cache.buckets.get(bucket)
    if (value === undefined) {
      if (cache.buckets.size > 600) cache.buckets.clear()
      value = evaluateTransitions(spec, bucket / spec.output.frameRate)
      cache.buckets.set(bucket, value)
    }
    return value
  }

  useEffect(() => {
    // Harus terisi sebelum controller dibuat: seek awal bisa memicu onFrame
    // secara sinkron saat paused sehingga frame pertama tidak hilang.
    drawFrameRef.current = (active, outputTime) => {
      const canvas = canvasRef.current
      if (!canvas) return
      const activeVideo = active.filter((item) => item.trackType === 'video')
      const layers = activeVideo
        .flatMap((item) => {
          const media = scenes.frames.get(item.assetId) ?? mediaPoolRef.current.get(item.clipId)
          if (media instanceof HTMLVideoElement) {
            if (
              media.seeking ||
              media.readyState < HTMLMediaElement.HAVE_CURRENT_DATA ||
              media.videoWidth === 0
            ) return []
          } else if (media instanceof HTMLImageElement) {
            if (!media.complete || media.naturalWidth === 0) return []
          } else if (!(media instanceof HTMLCanvasElement)) return []
          return [{
            clipId: item.clipId,
            media,
            order: item.order,
            transform: item.transform,
            fit: item.fit,
            opacity: 1,
            primary:
              item.trackType === 'video' &&
              item.trackId === spec.timeline.primaryTrackId,
          }]
        })
      if (layers.length === 0 && (activeVideo.length > 0 || outputTime >= spec.timeline.duration)) return
      const context = canvas.getContext('2d')
      if (!context) return
      const transitionState = transitionsAt(outputTime)
      const activeStyle = styleSampler.current
      const request = styleRequest.current
      let frame: ClipStyleFrame | undefined
      if (activeStyle && request && activeStyle.key === request.key) {
        try {
          frame = { ...activeStyle.sampler.frameAt(outputTime), style: request.style }
        } catch {
          styleSampler.current = null
          activeStyle.sampler.dispose()
          setStyleStatus('failed')
        }
      }
      drawTimelineComposite(
        context,
        layers,
        spec,
        timelineWords,
        outputTime,
        transitionState,
        frame,
      )
    }

    const ends = new Map(spec.timeline.tracks.flatMap(track => track.clips.map(clip => [clip.id, clip.sourceOut] as const)))
    const controller = createTimelinePlaybackController({
      spec,
      context: timelineContext,
      prepareFrame: assetsRef.current.some(asset => asset.scene) ? (active, run) =>
        scenes.prepare(active, assetsRef.current, run, ends, overrideRef.current) : undefined,
      mediaForClip: (item) => {
        const player = item.trackType === 'audio' && scenes.media(item.clipId)
        if (player) return player
        const media = mediaPoolRef.current.get(item.clipId)
        return media instanceof HTMLMediaElement ? media : null
      },
      onTime: (outputTime) => {
        reportedTimeRef.current = outputTime
        sinkRef.current?.push(outputTime)
      },
      onFrame: (active) => {
        lastActiveRef.current = active
        const outputTime = active[0]?.outputTime ?? reportedTimeRef.current
        if (playingRef.current) {
          drawFrameRef.current?.(active, outputTime)
        } else {
          gateRef.current?.request()
        }
      },
      onStall: (message) => {
        setStalled(true)
        callbacksRef.current.onPlayingChange(false)
        callbacksRef.current.onStall(message)
      },
    })
    controllerRef.current = controller
    void controller.seek(playhead).catch(() => undefined)
    // Kalau controller dibuat ulang saat prop playing masih true (misalnya
    // karena dependensi memo berubah identitas), transport harus mengikuti
    // status yang sedang tampil; tanpa ini playback berhenti diam-diam.
    if (playing) {
      void controller.play().catch(() => undefined)
    }

    return () => {
      controller.dispose()
      controllerRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `playing` sengaja
    // dibaca saat controller dibuat ulang supaya transport tidak berhenti;
    // perubahan playing ditangani efek terpisah di bawah.
  }, [spec, timelineContext, timelineWords])

  useEffect(() => {
    gateRef.current?.request()
  }, [visibleStyle])

  useEffect(() => {
    const controller = controllerRef.current
    if (!controller) return
    if (playing) {
      void controller.play()
        .then(() => setStalled(false))
        .catch(() => undefined)
    } else {
      controller.pause()
    }
  }, [playing])

  useEffect(() => {
    if (!playingRef.current && (sceneOverride || assetsRef.current.some(asset => asset.scene))) {
      void controllerRef.current?.seek(reportedTimeRef.current).catch(() => undefined)
    }
  }, [sceneOverride])

  async function retryPlayback(): Promise<void> {
    const controller = controllerRef.current
    if (!controller) return
    await controller.seek(reportedTimeRef.current).catch(() => undefined)
    try {
      await controller.play()
      setStalled(false)
    } catch {
      // Tetap stalled; banner tetap tampil.
    }
  }

  useEffect(() => {
    if (Math.abs(playhead - reportedTimeRef.current) <= (playing ? 0.04 : 0.00001)) return
    void controllerRef.current?.seek(playhead).catch(() => undefined)
  }, [playhead])

  useEffect(
    () => () => {
      for (const media of mediaPoolRef.current.values()) {
        if (media instanceof HTMLMediaElement) {
          media.pause()
          media.removeAttribute('src')
          media.load()
        } else {
          media.removeAttribute('src')
        }
      }
      mediaPoolRef.current.clear()
    },
    [],
  )

  function registerMedia(
    clipId: string,
    media: HTMLMediaElement | HTMLImageElement | null,
    primary: boolean,
  ): void {
    if (media) {
      mediaPoolRef.current.set(clipId, media)
    } else {
      mediaPoolRef.current.delete(clipId)
    }
    if (primary) {
      callbacksRef.current.onPrimaryVideoChange?.(
        media instanceof HTMLVideoElement ? media : null,
      )
    }
  }

  function redrawLoadedFrame(): void {
    gateRef.current?.force()
    void controllerRef.current?.seek(playhead).catch(() => undefined)
  }

  return (
    <section className="flex min-h-0 flex-col bg-black" aria-label="Video preview" data-clip-style={styleStatus}>
      <div className="flex min-h-0 flex-1 items-center justify-center p-3 sm:p-5">
        <div
          className="relative inline-flex max-h-[56vh] max-w-full"
          onDragOver={(event) => {
            if (event.dataTransfer.types.includes('application/x-klipmatic-asset')) {
              event.preventDefault()
              event.dataTransfer.dropEffect = 'copy'
            }
          }}
          onDrop={(event) => {
            const raw = event.dataTransfer.getData('application/x-klipmatic-asset')
            if (!raw) return
            event.preventDefault()
            try {
              const assetId = (JSON.parse(raw) as { assetId?: unknown }).assetId
              const canvas = canvasRef.current
              if (typeof assetId !== 'string' || !canvas) return
              const rect = canvas.getBoundingClientRect()
              const normalizedX = (event.clientX - rect.left) / Math.max(rect.width, 1)
              const normalizedY = (event.clientY - rect.top) / Math.max(rect.height, 1)
              const round = (value: number) => Math.round(value * 1_000_000) / 1_000_000
              onAssetDrop?.(assetId, {
                timelineStart: playhead,
                transform: {
                  x: round(Math.min(Math.max(normalizedX - 0.3, 0), 0.4)),
                  y: round(Math.min(Math.max(normalizedY - 0.3, 0), 0.4)),
                  width: 0.6,
                  height: 0.6,
                },
              })
            } catch {
              // Ignore drag payloads from outside Klipmatic.
            }
          }}
        >
          <canvas
            ref={canvasRef}
            width={spec.output.width}
            height={spec.output.height}
            aria-label={spec.output.width < spec.output.height ? 'Preview video vertikal' : spec.output.width > spec.output.height ? 'Preview video horizontal' : 'Preview video persegi'}
            className="max-h-[56vh] w-auto max-w-full rounded-lg bg-black shadow-2xl"
            style={{ aspectRatio: `${spec.output.width} / ${spec.output.height}` }}
          />
          {sceneSelection && (() => {
            const {interaction,clip,primary} = sceneSelection
            const {width,height} = interaction.scene.output
            const activeStyle = primary && visibleStyle && styleSampler.current
              ? {...styleSampler.current.sampler.frameAt(playhead),style:visibleStyle} : undefined
            const {crop,destination:b} = visualLayerGeometry(spec,{...clip,primary},width,height,activeStyle)
            const left = (b.x - crop.sx * b.width / crop.sw) / spec.output.width * 100
            const top = (b.y - crop.sy * b.height / crop.sh) / spec.output.height * 100
            const inset = [b.y/spec.output.height, 1-(b.x+b.width)/spec.output.width, 1-(b.y+b.height)/spec.output.height,b.x/spec.output.width]
            return <div className="pointer-events-none absolute inset-0 overflow-hidden" style={{clipPath:'inset('+inset.map(v=>Math.max(0,v*100)+'%').join(' ')+')'}}>
              <div className="pointer-events-auto absolute" style={{left:left+'%',top:top+'%',
                width:width*b.width/crop.sw/spec.output.width*100+'%',height:height*b.height/crop.sh/spec.output.height*100+'%'}}>
                <LayerCanvasSelection {...interaction} />
              </div>
            </div>
          })()}
          <CanvasSelectionOverlay
            selection={canvasSelection}
            onCommit={(commit) => onCanvasCommit?.(commit)}
          />
        </div>
      </div>

      {visibleStyle && styleStatus === 'loading' && (
        <p role="status" className="border-t border-border px-3 py-2 text-xs text-muted">Menyiapkan gaya klip…</p>
      )}
      {(stalled || errorBanner || (visibleStyle && styleStatus === 'failed')) ? (
        <div className="space-y-2 border-t border-white/10 px-3 py-2">
          {stalled ? (
            <div
              role="alert"
              className="flex items-center justify-between gap-3 rounded-lg border border-danger/60 bg-danger/10 p-3 text-sm"
            >
              <span>Video berhenti merespons.</span>
              <span className="flex shrink-0 items-center gap-1">
                <Button type="button" size="sm" variant="secondary" onClick={() => void retryPlayback()}>
                  Coba putar lagi
                </Button>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label="Tutup pesan galat"
                  onClick={() => setStalled(false)}
                >
                  ×
                </Button>
              </span>
            </div>
          ) : null}
          {visibleStyle && styleStatus === 'failed' && (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded border border-danger/60 bg-danger/10 p-2 text-sm">
              <span>Gaya klip gagal dimuat.</span>
              <Button type="button" size="sm" variant="secondary" onClick={() => setStyleRetry(value => value + 1)}>Coba gaya lagi</Button>
            </div>
          )}
          {errorBanner}
        </div>
      ) : null}

      <div className="flex items-center gap-3 border-t border-white/10 bg-surface px-3 py-2">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={playing ? 'Jeda preview' : 'Putar preview'}
          onClick={() => onPlayingChange(!playing)}
        >
          {playing ? (
            <Pause className="size-4" aria-hidden="true" />
          ) : (
            <Play className="size-4" aria-hidden="true" />
          )}
        </Button>
        <span className="min-w-20 text-xs tabular-nums text-muted">
          {formatTime(playhead)} / {formatTime(spec.timeline.duration)}
        </span>
        <input
          type="range"
          aria-label="Posisi playhead"
          min={0}
          max={spec.timeline.duration}
          step={1 / spec.output.frameRate}
          value={Math.min(playhead, spec.timeline.duration)}
          onChange={(event) => {
            const next = Number(event.currentTarget.value)
            const controller = controllerRef.current
            if (controller) {
              void controller.seek(next).catch(() => undefined)
            } else {
              callbacksRef.current.onPlayheadChange(next)
            }
          }}
          className="min-w-0 flex-1 accent-primary"
        />
      </div>

      <div hidden aria-hidden="true">
        {mediaEntries.map((entry) => {
          const testId = `asset-media-${entry.asset.id.replace(/^asset-/, '')}`
          if (entry.asset.mediaType === 'image') {
            return (
              // eslint-disable-next-line @next/next/no-img-element -- hidden decode source for canvas composition.
              <img
                key={entry.clipId}
                ref={(media) => registerMedia(entry.clipId, media, false)}
                src={entry.asset.url!}
                alt=""
                data-testid={testId}
                onLoad={redrawLoadedFrame}
              />
            )
          }
          return entry.trackType === 'video' ? (
            <video
              key={entry.clipId}
              ref={(media) => registerMedia(entry.clipId, media, entry.primary)}
              src={entry.asset.url!}
              preload="auto"
              playsInline
              muted
              tabIndex={-1}
              data-testid={testId}
              onLoadedData={redrawLoadedFrame}
              onSeeked={() => gateRef.current?.request()}
            />
          ) : (
            <audio
              key={entry.clipId}
              ref={(media) => registerMedia(entry.clipId, media, false)}
              src={entry.asset.url!}
              preload="auto"
              muted={entry.muted}
              tabIndex={-1}
              data-testid={testId}
              onLoadedData={redrawLoadedFrame}
            />
          )
        })}
      </div>
    </section>
  )
}
