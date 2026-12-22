'use client'

import { ScanFace } from 'lucide-react'
import type { EditSpecV3, TimelineCommand } from '@klipmatic/engine'
import { Button } from '@/components/ui/button'

type CropControlsProps = {
  spec: EditSpecV3
  onCommand: (command: TimelineCommand) => void
  onAutoFocus: () => void
  reframeSuggestion?: NonNullable<EditSpecV3['reframe']>
  trackingPending?: boolean
}

const RANGE_CLASS =
  'h-11 w-full cursor-pointer accent-primary outline-none focus-visible:ring-2 focus-visible:ring-primary'

export function CropControls({ spec, onCommand, onAutoFocus, reframeSuggestion, trackingPending }: CropControlsProps) {
  const track = reframeSuggestion ?? spec.reframe
  return (
    <fieldset className="space-y-5">
      <legend className="text-lg font-black tracking-normal">Crop video</legend>
      {track ? (
        <div role="group" aria-label="Cara membingkai video" className="grid grid-cols-2 gap-2">
          <Button type="button" variant={spec.reframe ? 'primary' : 'secondary'} aria-pressed={Boolean(spec.reframe)}
            className="min-h-11 whitespace-normal" onClick={() => onCommand({ type: 'setReframe', reframe: track })}>
            Ikuti wajah
          </Button>
          <Button type="button" variant={spec.reframe ? 'secondary' : 'primary'} aria-pressed={!spec.reframe}
            className="min-h-11 whitespace-normal" onClick={() => onCommand({ type: 'setReframe' })}>
            Atur sendiri
          </Button>
        </div>
      ) : trackingPending ? <p role="status" className="text-sm leading-6 text-muted">Mencari posisi wajah sepanjang klip.</p> : null}

      {!spec.reframe && <div className="space-y-2">
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="focus-x" className="text-sm font-bold">Fokus horizontal</label>
          <span className="font-mono text-xs text-muted">{Math.round(spec.crop.focusX * 100)}%</span>
        </div>
        <input
          id="focus-x"
          className={RANGE_CLASS}
          type="range"
          min="0"
          max="1"
          step="0.01"
          value={spec.crop.focusX}
          onChange={(event) =>
            onCommand({
              type: 'updateCrop',
              crop: { focusX: Number(event.currentTarget.value) },
            })
          }
        />
      </div>}

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="zoom" className="text-sm font-bold">Zoom</label>
          <span className="font-mono text-xs text-muted">{spec.crop.zoom.toFixed(2)}×</span>
        </div>
        <input
          id="zoom"
          className={RANGE_CLASS}
          type="range"
          min="1"
          max="3"
          step="0.05"
          value={spec.crop.zoom}
          onChange={(event) =>
            onCommand({
              type: 'updateCrop',
              crop: { zoom: Number(event.currentTarget.value) },
            })
          }
        />
      </div>

      {!track && !trackingPending && <Button type="button" variant="secondary" className="min-h-11 w-full" onClick={onAutoFocus}>
        <ScanFace className="size-4" aria-hidden="true" />
        Deteksi wajah
      </Button>}
    </fieldset>
  )
}
