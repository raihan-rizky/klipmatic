'use client'

import { Copy, Film, Trash2 } from 'lucide-react'
import type { EditSpecV3, TimelineCommand } from '@klipmatic/engine'
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion'
import { Button } from '@/components/ui/button'
import type { TimelineSelection } from './TimelineEditor'
import { AssetInspector } from './AssetInspector'
import { TrackOrderControls } from './TrackOrderControls'
import { PanelHeader } from './PanelHeader'
import { TRANSITION_LABELS } from './TransitionLibrary'
import { TransitionInspector } from './TransitionInspector'
import { LayerNumericField, LayerPropertiesHeader, LayerVisibilityField } from '../hyperframes/LayerPropertyControls'
import styles from '../hyperframes/layerEditor.module.css'

const TRACK_KIND = { video: 'Video', audio: 'Audio', caption: 'Caption' } as const

export function selectionHeading(
  spec: EditSpecV3,
  selected: TimelineSelection | null,
  assetNames: Record<string, string>,
): { title: string; hint: string } {
  if (selected?.kind === 'transition') {
    const transition = spec.timeline.transitions.find(
      (item) => item.id === selected.transitionId,
    )
    return {
      title: `Transition · ${transition ? TRANSITION_LABELS[transition.type] : '?'}`,
      hint: 'Atur tipe dan durasi tanpa mengubah panjang video.',
    }
  }
  if (selected?.kind === 'joint') {
    return {
      title: 'Cut point',
      hint: 'Pilih tipe transition langsung di popover timeline.',
    }
  }
  const track = spec.timeline.tracks.find((item) => item.id === selected?.trackId)
  if (selected?.kind === 'clip' && track) {
    const clip = track.clips.find((item) => item.id === selected.clipId)
    const name = clip ? assetNames[clip.assetId] ?? clip.assetId : '?'
    return {
      title: track.type === 'caption' ? track.name : `Clip · ${name}`,
      hint: track.type === 'video' ? 'Geser di canvas untuk memindah atau resize overlay.' : '',
    }
  }
  if (track) {
    return {
      title: `Track · ${track.name}`,
      hint: 'Rename, duplikat, atau hapus layer.',
    }
  }
  return {
    title: 'Editor',
    hint: 'Pilih clip di timeline atau drop media ke preview.',
  }
}

export function LayerInspector({
  spec,
  selected,
  onCommand,
  assetNames = {},
  assetSizes = {},
  sourceDuration,
  onSelectFirstClip,
  onOpenMedia,
  playhead,
  onSeek,
  readOnly = false,
}: {
  spec: EditSpecV3
  selected: TimelineSelection | null
  onCommand: (command: TimelineCommand) => void
  assetNames?: Record<string, string>
  assetSizes?: Record<string, { width?: number | null; height?: number | null }>
  sourceDuration?: (assetId: string) => number
  onSelectFirstClip?: () => void
  onOpenMedia?: () => void
  playhead?: number
  onSeek?: (time: number) => void
  readOnly?: boolean
}) {
  const heading = selectionHeading(spec, selected, assetNames)

  if (selected?.kind === 'transition') {
    return (
      <>
        <LayerPropertiesHeader />
        <PanelHeader title={heading.title} hint={heading.hint} />
        <TransitionInspector
          spec={spec}
          transitionId={selected.transitionId}
          onCommand={onCommand}
        />
      </>
    )
  }
  if (selected?.kind === 'joint') {
    return <><LayerPropertiesHeader /><PanelHeader title={heading.title} hint={heading.hint} /></>
  }
  const track = spec.timeline.tracks.find((item) => item.id === selected?.trackId)
  if (!track) {
    return (
      <>
        <LayerPropertiesHeader />
        <PanelHeader title={heading.title} hint={heading.hint} />
        <div className="space-y-3 p-5">
          <Film className="size-6 text-muted" aria-hidden="true" />
          <div className="grid gap-2">
            {onSelectFirstClip && <Button
              type="button"
              variant="secondary"
              aria-label="Pilih clip pertama"
              onClick={() => onSelectFirstClip?.()}
            >
              Pilih clip pertama
            </Button>}
            {onOpenMedia && <Button
              type="button"
              variant="ghost"
              aria-label="Buka Media"
              onClick={() => onOpenMedia?.()}
            >
              Buka Media
            </Button>}
          </div>
        </div>
      </>
    )
  }
  const finalVideo = track.type === 'video' &&
    spec.timeline.tracks.filter((item) => item.type === 'video').length === 1
  const clip = selected?.kind === 'clip' ? track.clips.find(item => item.id === selected.clipId)
    : track.type === 'video' && track.clips.length === 1 ? track.clips[0] : undefined
  const positionable = track.type === 'video' && !!clip?.transform
  const locked = readOnly || track.locked
  const fps = spec.output.frameRate
  const sourceStart = clip ? Math.round(clip.sourceIn * fps) : 0
  const sourceEnd = clip ? Math.round(clip.sourceOut * fps) : 0
  const setTrim = (edge: 'start' | 'end', frame: number) => {
    if (!clip || locked) return
    onCommand({ type: 'trimClip', trackId: track.id, clipId: clip.id, edge, sourceTime: frame / fps })
  }

  return (
    <>
      <LayerPropertiesHeader kind={TRACK_KIND[track.type]} />
      <div className={styles.inspectorBody} key={clip ? `${track.id}:${clip.id}` : track.id}>
        <h3 className={styles.selectionName}>{heading.title}</h3>
        <TrackOrderControls tracks={spec.timeline.tracks} track={track} locked={locked} onCommand={onCommand} />
        {clip && positionable && <fieldset disabled={locked}>
          <AssetInspector trackId={track.id} clip={clip} onCommand={onCommand}
            playhead={playhead} onSeek={onSeek} frameRate={fps}
            primary={track.id === spec.timeline.primaryTrackId} source={assetSizes[clip.assetId]} output={spec.output} />
        </fieldset>}
        <LayerVisibilityField title="Visibilitas" label={`Tampilkan layer ${track.name}`}
          description={track.hidden ? 'Disembunyikan' : 'Aktif'} visible={!track.hidden} disabled={locked}
          onChange={visible => onCommand({ type: 'setTrackHidden', trackId: track.id, hidden: !visible })} />
        {clip && <fieldset className={styles.timingFields} disabled={locked}>
          <legend>Trim sumber</legend>
          <div className={styles.fields}>
            <LayerNumericField label="Awal (frame)" min={0} max={sourceEnd - 1} value={sourceStart} commitOnBlur
              onChange={frame => setTrim('start', frame)} />
            <LayerNumericField label="Akhir (frame)" min={sourceStart + 1}
              max={clip && sourceDuration ? Math.round(sourceDuration(clip.assetId) * fps) : sourceEnd}
              value={sourceEnd} commitOnBlur
              onChange={frame => setTrim('end', frame)} />
          </div>
        </fieldset>}
        {clip && track.type === 'audio' && <details className={styles.inspectorDetails}>
          <summary>Pengaturan audio</summary>
          <fieldset disabled={locked} className="min-w-0 pb-3">
            <AssetInspector trackId={track.id} clip={clip} onCommand={onCommand} positionable={positionable} />
          </fieldset>
        </details>}
        <Accordion
          type="single"
          collapsible
          defaultValue={selected?.kind === 'track' ? 'layer-settings' : undefined}
        >
          <AccordionItem value="layer-settings">
            <AccordionTrigger>Layer settings</AccordionTrigger>
            <AccordionContent className="space-y-5">
              <div>
                <label htmlFor="layer-name" className="text-sm font-bold">Nama layer</label>
                <input
                  id="layer-name"
                  value={track.name}
                  disabled={locked}
                  onChange={(event) => onCommand({ type: 'renameTrack', trackId: track.id, name: event.target.value })}
                  className="mt-2 min-h-11 w-full rounded-lg border border-border bg-background px-3"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  disabled={locked}
                  onClick={() => onCommand({
                    type: 'duplicateTrack',
                    trackId: track.id,
                    newTrackId: `${track.id}:copy`,
                    clipIds: track.clips.map((clip) => `${clip.id}:copy`),
                  })}
                >
                  <Copy className="size-4" />
                  Duplikat
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  disabled={locked || finalVideo}
                  title={finalVideo ? 'Buat video layer lain sebelum menghapus primary layer.' : undefined}
                  onClick={() => onCommand({ type: 'deleteTrack', trackId: track.id })}
                >
                  <Trash2 className="size-4" />
                  Hapus
                </Button>
              </div>
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      </div>
    </>
  )
}
