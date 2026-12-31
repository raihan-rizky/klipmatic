'use client'

import { useEffect, useRef } from 'react'
import {
  CLIP_VIDEO_LOOKS, createClipStyle, DEFAULT_EDIT_SPEC, drawTimelineComposite, sampleClipTransform,
  type ClipVideoLookId, type EditSpecV3,
} from '@klipmatic/engine'
import styles from './clipWorkspace.module.css'

type Props = {
  value?: ClipVideoLookId
  onChange: (value?: ClipVideoLookId) => void
  video?: HTMLVideoElement | null
  spec?: EditSpecV3
}

export function ClipLookPicker({ value, onChange, video, spec }: Props) {
  const root = useRef<HTMLDivElement>(null)
  const { output, crop } = spec ?? DEFAULT_EDIT_SPEC
  const selected = CLIP_VIDEO_LOOKS.find(look => look.id === value)
  const reframe = spec?.reframe
  const clip = spec?.timeline.tracks.find(track => track.id === spec.timeline.primaryTrackId)
    ?.clips.find(item => item.id === video?.dataset.clipId)
  useEffect(() => {
    const poster = new Image()
    function paint() {
      const media = video && video.readyState >= 2 && video.videoWidth > 0 ? video : poster
      if (media === poster && !poster.naturalWidth) return
      const shot = media === video ? clip : undefined
      root.current?.querySelectorAll('canvas').forEach((canvas, index) => {
        const look = CLIP_VIDEO_LOOKS[index]
        const context = canvas.getContext('2d')
        if (!context || !look) return
        context.setTransform(canvas.width / output.width, 0, 0, canvas.height / output.height, 0, 0)
        drawTimelineComposite(context, [{ clipId: shot?.id ?? 'swatch', assetId: shot?.assetId,
          sourceTime: video?.currentTime, transform: shot && sampleClipTransform(shot, video?.currentTime ?? shot.sourceIn),
          fit: shot?.fit, mask: shot?.mask, media, order: 0, opacity: 1, primary: true }], {
          output, crop, reframe, captions: { ...DEFAULT_EDIT_SPEC.captions, enabled: false },
        }, [], 1, undefined, {
          style: { ...createClipStyle(null, ''), lookId: look.id }, time: 1, zoom: 1, frameMotion: 0, grainPhase: 0,
          beat: { index: 0, elapsed: 1, phase: .35 }, words: new Map(),
          hook: { opacity: 0, reveal: 0, offset: 0 }, speaker: { reveal: 0 },
        })
      })
    }
    if (!video || video.readyState < 2 || !video.videoWidth) {
      poster.onload = paint
      poster.src = '/presets/photos/creative-workspace.webp'
    } else paint()
    video?.addEventListener('loadeddata', paint)
    video?.addEventListener('seeked', paint)
    return () => {
      poster.onload = null
      video?.removeEventListener('loadeddata', paint)
      video?.removeEventListener('seeked', paint)
    }
  }, [clip, crop, output, reframe, video])

  return <section aria-label="Preset video">
    <div className={styles.lookHeading}>
      <h3>Preset video</h3>
      <button type="button" aria-pressed={!value} onClick={() => onChange(undefined)}>Asli</button>
    </div>
    <div ref={root} className={styles.lookList}>
      {CLIP_VIDEO_LOOKS.map(look => <button key={look.id} type="button" aria-label={look.label} aria-description={look.description} title={look.description}
        aria-pressed={value === look.id} className={styles.lookCard} onClick={() => onChange(look.id)}>
        <span className={styles.lookPreview} aria-hidden="true">
          <canvas width={Math.round(144 * output.width / Math.max(output.width, output.height))}
            height={Math.round(144 * output.height / Math.max(output.width, output.height))} />
        </span>
        <strong>{look.label}</strong>
      </button>)}
    </div>
    {selected && <p className={styles.lookDescription}>{selected.description}</p>}
  </section>
}
