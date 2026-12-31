'use client'

import { useId } from 'react'
import { CAPTION_FONTS, DEFAULT_CAPTION_WRAP, type EditSpecV3, type TimelineCommand } from '@klipmatic/engine'
import { LayerNumericField } from '../hyperframes/LayerPropertyControls'
import styles from '../hyperframes/layerEditor.module.css'
import workspace from './clipWorkspace.module.css'

type CaptionControlsProps = {
  spec: EditSpecV3
  onCommand: (command: TimelineCommand, session?: string) => void
  onEndEdit?: () => void
  readOnly?: boolean
}

const rangeClass = 'h-7 w-full cursor-pointer accent-current focus-visible:outline-2'

export function CaptionControls({ spec, onCommand, onEndEdit, readOnly }: CaptionControlsProps) {
  const id = useId()
  const captions = spec.captions
  const wrap = captions.wrap ?? DEFAULT_CAPTION_WRAP
  const background = captions.backgroundColor.slice(0, 7)
  const alpha = captions.backgroundColor.slice(7) || 'FF'
  const opacity = Math.round(parseInt(alpha, 16) / 255 * 100)
  const change = (patch: Partial<typeof captions>, session?: string) => {
    const command = { type: 'updateCaptions', captions: patch } as const
    if (session) onCommand(command, session)
    else onCommand(command)
  }
  const customFont = !CAPTION_FONTS.some(font => font.value === captions.fontFamily)
  const percent = (value: number) => Math.round(value * 100)

  return <fieldset disabled={readOnly} className="grid gap-4 p-4">
    <legend className="sr-only">Pengaturan caption</legend>
    <label className={styles.visibilityField}>
      <span>Tampilkan caption</span>
      <input type="checkbox" checked={captions.enabled}
        onChange={event => change({ enabled: event.currentTarget.checked })} />
    </label>
    <fieldset className="grid gap-4" disabled={!captions.enabled}>
      <legend className="sr-only">Tipografi dan posisi caption</legend>
      <label className={styles.visibilityField}>
        <span>Pas otomatis ke video
          <small className="block font-normal">Ukuran dan posisi caption mengikuti area video.</small>
        </span>
        <input type="checkbox" checked={captions.fitToVideo !== false}
          onChange={event => change({ fitToVideo: event.currentTarget.checked })} />
      </label>
      <div className={styles.fields}>
        <label className={styles.label}>Font caption
          <select className={styles.field} value={captions.fontFamily}
            onChange={event => change({ fontFamily: event.currentTarget.value })}>
            {customFont && <option value={captions.fontFamily}>{captions.fontFamily}</option>}
            {CAPTION_FONTS.map(font => <option key={font.value} value={font.value}>{font.label}</option>)}
          </select>
        </label>
        <LayerNumericField label="Ukuran (px)" value={captions.fontSize} min={32} max={140} commitOnBlur
          onChange={fontSize => change({ fontSize })} />
      </div>
      <fieldset className={styles.timingFields}>
        <legend>Latar caption</legend>
        <div className={styles.fields}>
          <label className={styles.label}>Warna latar
            <input type="color" className={styles.field} value={background}
              onChange={event => change({ backgroundColor: event.currentTarget.value + alpha }, 'caption-background')}
              onBlur={onEndEdit} />
          </label>
          <LayerNumericField label="Opasitas latar (%)" value={opacity} min={0} max={100} commitOnBlur
            onChange={value => change({ backgroundColor: background + Math.round(value * 255 / 100).toString(16).padStart(2, '0') })} />
        </div>
      </fieldset>
      <div className="grid gap-2">
        <div className="flex justify-between gap-3 text-xs font-semibold">
          <label htmlFor={id + '-width'}>Lebar caption</label>
          <output htmlFor={id + '-width'} className="tabular-nums">{percent(wrap.width)}%</output>
        </div>
        <input id={id + '-width'} className={rangeClass} type="range" min={45} max={92}
          value={percent(wrap.width)} onChange={event => change({
            wrap: { ...wrap, width: event.currentTarget.valueAsNumber / 100 },
          }, 'caption-width')} onPointerUp={onEndEdit} onBlur={onEndEdit} />
        <div className={styles.fields}>
          <label className={styles.label}>Batas baris
            <select className={styles.field} value={wrap.lines}
              onChange={event => change({ wrap: { ...wrap, lines: Number(event.currentTarget.value) } })}>
              {[1, 2, 3].map(lines => <option key={lines} value={lines}>{lines} baris</option>)}
            </select>
          </label>
          <LayerNumericField label="Kata per frasa" value={captions.maxWordsPerLine} min={2} max={8}
            commitOnBlur onChange={maxWordsPerLine => change({ maxWordsPerLine })} />
        </div>
      </div>
      <fieldset className={styles.timingFields}>
        <legend>Posisi caption</legend>
        <div className={styles.fields}>
          <LayerNumericField label="X (%)" min={5} max={95} value={percent(captions.positionX)} commitOnBlur
            onChange={x => change({ positionX: x / 100 })} />
          <LayerNumericField label="Y (%)" min={5} max={95} value={percent(captions.positionY)} commitOnBlur
            onChange={y => change({ positionY: y / 100 })} />
        </div>
        <div className={styles.fields}>
          <button className={styles.button} type="button" onClick={() => change({ positionX: 0.5, positionY: 0.26 })}>Atas</button>
          <button className={styles.button} type="button" onClick={() => change({ positionX: 0.5, positionY: 0.78 })}>Bawah</button>
        </div>
      </fieldset>
      <label className={styles.visibilityField}>
        <span>Warna kata aktif</span>
        <input type="color" className={`${styles.field} ${workspace.captionColor}`} value={captions.activeColor.slice(0, 7)}
          onChange={event => change({ activeColor: event.currentTarget.value }, 'caption-color')} onBlur={onEndEdit} />
      </label>
    </fieldset>
  </fieldset>
}
