'use client'

import { useCallback, useEffect, useRef } from 'react'
import type { LayerSoundSegment } from '../../../../packages/hyperframes/src/layer-audio'
import { loadLayerAudio } from '@/lib/hyperframes/layerAudio'

export function useLayerSoundPlayback() {
  const context = useRef<AudioContext | null>(null)
  useEffect(() => () => {
    const current = context.current
    context.current = null
    if (current) void current.close().catch(() => {})
  }, [])

  const unlock = useCallback(() => {
    if (!context.current && typeof AudioContext !== 'undefined') {
      try { context.current = new AudioContext() } catch { return }
    }
    if (context.current?.state === 'suspended') void context.current.resume().catch(() => {})
  }, [])

  const play = useCallback(async (segments: LayerSoundSegment[], duration: number, start: number, end: number, signal: AbortSignal) => {
    const audio = context.current
    if (!audio) throw new Error('This browser could not start sound preview.')
    const buffer = await loadLayerAudio(segments, duration, signal)
    signal.throwIfAborted()
    if (!buffer || audio.state !== 'running') throw new Error('This browser could not start sound preview.')
    const source = audio.createBufferSource()
    source.buffer = buffer
    source.connect(audio.destination)
    const time = audio.currentTime
    source.start(time, start, end - start)
    const stop = () => { source.stop(); source.disconnect() }
    signal.addEventListener('abort', stop, { once: true })
    return () => audio.currentTime - time
  }, [])
  return { unlock, play }
}
