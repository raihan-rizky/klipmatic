'use client'

import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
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
  type TimelinePlaybackState,
} from './timelinePlayback'
import {
  createFrameThrottle,
  type FrameThrottle,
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
  onStall?: (message: string) => void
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

function playbackStatusText(state: TimelinePlaybackState, firstFrame: boolean): string | null {
  if (!firstFrame && state !== 'failed') return 'Memuat frame pertama…'
  if (state === 'buffering') return 'Memuat lanjutan video…'
  if (state === 'starting') return 'Memulai pemutaran…'
  if (state === 'seeking') return 'Memuat frame yang dipilih…'
  return null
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
  const publishedTimeRef = useRef(playhead)
  const [transportState, setTransportState] = useState<TimelinePlaybackState>('paused')
  const transportStateRef = useRef<TimelinePlaybackState>('paused')
  const [firstFrame, setFirstFrame] = useState(false)
  const [stalled, setStalled] = useState<string | null>(null)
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
  const lastFrameRef = useRef<{ items: ActiveTimelineItem[]; time: number } | null>(null)
  const hasPaintedRef = useRef(false)
  const drawFrameRef = useRef<
    ((active: ActiveTimelineItem[], outputTime: number) => void) | null
  >(null)

  const playheadNotifier = useRef<FrameThrottle | null>(null)
  if (playheadNotifier.current === null) {
    playheadNotifier.current = createFrameThrottle(() => {
      const time = reportedTimeRef.current
      publishedTimeRef.current = time
      callbacksRef.current.onPlayheadChange(time)
    }, { minIntervalMs: 50 })
  }
  useEffect(() => () => playheadNotifier.current?.cancel(), [])

  const gateRef = useRef<FrameThrottle | null>(null)
  if (gateRef.current === null) {
    gateRef.current = createFrameThrottle(() => {
      const frame = lastFrameRef.current
      if (frame) drawFrameRef.current?.(frame.items, frame.time)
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
              asset,
              muted: clip.muted,
            }]
          }),
    )
  }, [assets, spec])
  const mediaSourceKey = useMemo(
    () => JSON.stringify(mediaEntries.map(({ clipId, asset }) => [clipId, asset.url])),
    [mediaEntries],
  )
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
    transportStateRef.current = 'paused'
    setTransportState('paused')
    lastFrameRef.current = null
    drawFrameRef.current = (active, outputTime) => {
      const canvas = canvasRef.current
      if (!canvas) return
      const activeVideo = active.filter((item) => item.trackType === 'video')
      const layers = []
      for (const item of activeVideo) {
        const media = scenes.frames.get(item.assetId) ?? mediaPoolRef.current.get(item.clipId)
        if (media instanceof HTMLVideoElement) {
          if (media.seeking || media.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !media.videoWidth) return
        } else if (media instanceof HTMLImageElement) {
          if (!media.complete || !media.naturalWidth) continue
        } else if (!(media instanceof HTMLCanvasElement)) continue
        layers.push({
          clipId: item.clipId,
          assetId: item.assetId,
          sourceTime: item.sourceTime,
          media,
          order: item.order,
          transform: item.transform,
          fit: item.fit,
          opacity: 1,
          primary: item.trackId === spec.timeline.primaryTrackId,
        })
      }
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
      if (!hasPaintedRef.current) {
        hasPaintedRef.current = true
        setFirstFrame(true)
      }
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
        if (transportStateRef.current === 'playing' && outputTime < spec.timeline.duration) {
          playheadNotifier.current?.request()
        } else {
          playheadNotifier.current?.force()
        }
      },
      onFrame: (active) => {
        const outputTime = active[0]?.outputTime ?? reportedTimeRef.current
        lastFrameRef.current = { items: active, time: outputTime }
        const primary = active.find(item => item.trackType === 'video' &&
          item.trackId === spec.timeline.primaryTrackId && !item.transitionParticipant)
        const media = primary ? mediaPoolRef.current.get(primary.clipId) : undefined
        callbacksRef.current.onPrimaryVideoChange?.(media instanceof HTMLVideoElement ? media : null)
        if (playingRef.current) {
          drawFrameRef.current?.(active, outputTime)
        } else {
          gateRef.current?.request()
        }
      },
      onStall: (message) => {
        setStalled(message)
        callbacksRef.current.onPlayingChange(false)
        callbacksRef.current.onStall?.(message)
      },
      onStateChange: (state) => {
        transportStateRef.current = state
        setTransportState(state)
      },
      onEnded: () => callbacksRef.current.onPlayingChange(false),
    })
    controllerRef.current = controller
    void controller.seek(playhead).catch(() => undefined)
    // Spec changes rebuild the controller while the current Play intent remains active.
    if (playing) {
      void controller.play().catch(() => undefined)
    }

    return () => {
      controller.dispose()
      controllerRef.current = null
      callbacksRef.current.onPrimaryVideoChange?.(null)
      playheadNotifier.current?.cancel()
      gateRef.current?.cancel()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `playing` sengaja
    // dibaca saat controller dibuat ulang supaya transport tidak berhenti;
    // perubahan playing ditangani efek terpisah di bawah.
  }, [spec, timelineContext, timelineWords, mediaSourceKey])

  useEffect(() => {
    gateRef.current?.request()
  }, [visibleStyle])

  useEffect(() => {
    const controller = controllerRef.current
    if (!controller) return
    if (playing) {
      setStalled(null)
      for (const media of mediaPoolRef.current.values()) {
        if (media instanceof HTMLMediaElement && media.error) media.load()
      }
      void controller.play().catch(() => undefined)
    } else {
      controller.pause()
    }
  }, [playing])

  useEffect(() => {
    if (!playingRef.current && (sceneOverride || assetsRef.current.some(asset => asset.scene))) {
      void controllerRef.current?.seek(reportedTimeRef.current).catch(() => undefined)
    }
  }, [sceneOverride])

  useEffect(() => {
    if (playhead === reportedTimeRef.current || playhead === publishedTimeRef.current) return
    playheadNotifier.current?.cancel()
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
  ): void {
    if (media) {
      mediaPoolRef.current.set(clipId, media)
    } else {
      mediaPoolRef.current.delete(clipId)
    }
  }

  const playbackStatus = playbackStatusText(transportState, firstFrame)

  return (
    <section data-clip-player data-clip-portrait={spec.output.width < spec.output.height || undefined}
      className="flex min-h-0 flex-col bg-black" aria-label="Video preview" data-clip-style={styleStatus} data-playback={transportState}>
      <div data-clip-monitor className="flex min-h-0 flex-1 items-center justify-center p-3 sm:p-5">
        <div
          data-clip-frame
          className="relative inline-flex max-h-[44svh] max-w-full sm:max-h-[56vh]"
          style={{ '--clip-preview-ratio': spec.output.width / spec.output.height } as CSSProperties}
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
            className="max-h-[44svh] w-auto max-w-full rounded-lg bg-black sm:max-h-[56vh]"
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
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-danger/60 bg-danger/10 p-3 text-sm"
            >
              <span>{stalled}</span>
              <span className="flex shrink-0 items-center gap-1">
                <Button type="button" size="sm" variant="secondary" className="min-h-11" onClick={() => onPlayingChange(true)}>
                  Coba putar lagi
                </Button>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="size-11"
                  aria-label="Tutup pesan galat"
                  onClick={() => setStalled(null)}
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

      {playbackStatus ? (
        <p role="status" className="border-t border-white/10 px-3 py-2 text-xs text-foreground">
          {playbackStatus}
        </p>
      ) : null}

      <div data-clip-preview-controls className="flex items-center gap-3 border-t border-white/10 bg-surface px-3 py-2">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-11 shrink-0 sm:size-10"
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
          className="min-h-11 min-w-0 flex-1 cursor-pointer accent-primary sm:min-h-0"
        />
      </div>

      <div className="sr-only" aria-hidden="true">
        {mediaEntries.map((entry) => {
          const testId = `asset-media-${entry.asset.id.replace(/^asset-/, '')}`
          if (entry.asset.mediaType === 'image') {
            return (
              // eslint-disable-next-line @next/next/no-img-element -- hidden decode source for canvas composition.
              <img
                key={entry.clipId}
                ref={(media) => registerMedia(entry.clipId, media)}
                src={entry.asset.url!}
                alt=""
                data-testid={testId}
                onLoad={() => gateRef.current?.request()}
              />
            )
          }
          return entry.trackType === 'video' ? (
            <video
              key={entry.clipId}
              ref={(media) => registerMedia(entry.clipId, media)}
              src={entry.asset.url!}
              preload="none"
              playsInline
              muted
              tabIndex={-1}
              data-testid={testId}
              onSeeked={() => gateRef.current?.request()}
            />
          ) : (
            <audio
              key={entry.clipId}
              ref={(media) => registerMedia(entry.clipId, media)}
              src={entry.asset.url!}
              preload="none"
              muted={entry.muted}
              tabIndex={-1}
              data-testid={testId}
            />
          )
        })}
      </div>
    </section>
  )
}
