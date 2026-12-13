'use client'

import { useState } from 'react'
import { EFFECTS, LAYER_FONTS, SHAPES, type Composition, type Layer, type LayerGroup, type PendingLayer, type Presentation } from '../../../../packages/hyperframes/src/layers'
import type { LayerPrompt } from './AddLayerForm'
import { layerNames } from './LayerTimeline'
import styles from './layerEditor.module.css'

function Numeric({ label, value, min, max, step, disabled, onChange }: {
  label: string; value: number; min: number; max: number; step: number; disabled?: boolean; onChange: (value: number) => void
}) {
  return <label className={styles.label}>{label}
    <input className={styles.field} type="number" min={min} max={max} step={step} disabled={disabled}
      value={value} onChange={event => {
        const next = event.currentTarget.valueAsNumber
        if (Number.isFinite(next) && next >= min && next <= max) onChange(next)
      }} />
  </label>
}

export default function LayerInspector({ scene, layer, group, images, pending, onLayer, onGroup, onGroupShift, onMove, onRemove, onDetach, onSelect, onPrompt, onImage, busy, generationEnabled }: {
  scene: Composition; layer?: Layer; group?: LayerGroup; images: Record<string, string>
  pending: PendingLayer[]
  onLayer: (layer: Layer) => void; onGroup: (group: LayerGroup) => void; onGroupShift: (start: number) => void
  onMove: (direction: number) => void; onRemove: () => void; onDetach: () => void; onSelect: (id: string) => void
  onPrompt: (prompt: LayerPrompt) => Promise<boolean>; onImage: (file: File) => void; busy: boolean; generationEnabled: boolean
}) {
  const [prompt, setPrompt] = useState('')
  const [promptOpen, setPromptOpen] = useState(false)
  const item = layer ?? group
  if (!item) return <aside className={styles.inspector} aria-label="Properti"><h2>Properti</h2><p>Pilih lapisan di timeline.</p></aside>
  const limit = scene.output.duration * scene.output.fps
  const edit = (patch: Partial<Layer | LayerGroup>) => {
    if (layer) onLayer({ ...layer, ...patch } as Layer)
    if (group) onGroup({ ...group, ...patch } as LayerGroup)
  }
  const targets = [
    ...scene.groups.map(item => ({ id: item.id, name: item.name })),
    ...scene.layers.filter(item => item.kind !== 'effect').map(item => ({ id: item.id, name: item.name })),
  ]
  const parentGroup = scene.groups.find(item => item.id === layer?.groupId)
  const members = group ? scene.layers.filter(item => item.groupId === group.id) : []
  const groupPending = !!group && pending.some(item => item.groupId === group.id)
  const missingTarget = layer?.kind === 'effect' && layer.effect !== 'grain' && !targets.some(target => target.id === layer.targetId)
  return <aside className={styles.inspector} aria-label="Properti lapisan">
    <div className={styles.panelTop}><h2>Properti</h2><span>{layer ? layerNames[layer.kind] : 'Grup'}</span></div>
    <label className={styles.label}>Nama
      <input className={styles.field} maxLength={80} value={item.name} onChange={event => { if (event.target.value.trim()) edit({ name: event.target.value }) }} />
    </label>
    {layer?.kind === 'text' && <>
      <label className={styles.label}>Teks<textarea className={styles.field} maxLength={1200} value={layer.text} onChange={event => edit({ text: event.target.value })} /></label>
      <label className={styles.label}>Font<select className={styles.field} value={layer.font} onChange={event => edit({ font: event.target.value })}>
        {LAYER_FONTS.map(font => <option key={font}>{font}</option>)}
      </select></label>
      <div className={styles.fields}>
        <Numeric label="Ukuran" min={1} max={45} step={1} value={Math.round(layer.size * 100)} onChange={size => edit({ size: size / 100 })} />
        <label className={styles.label}>Rata<select className={styles.field} value={layer.align} onChange={event => edit({ align: event.target.value as 'left' | 'center' | 'right' })}>
          <option value="left">Kiri</option><option value="center">Tengah</option><option value="right">Kanan</option>
        </select></label>
      </div>
    </>}
    {layer && 'color' in layer && <label className={styles.label}>Warna<input className={styles.field} type="color" value={layer.color} onChange={event => edit({ color: event.target.value })} /></label>}
    {layer?.kind === 'image' && <>
      <label className={styles.label}>Gambar<select className={styles.field} value={layer.assetId ?? ''} onChange={event => edit({ assetId: event.target.value || null })}>
        <option value="">Pilih gambar</option>{Object.keys(images).map((id, index) => <option key={id} value={id}>Gambar {index + 1}</option>)}
      </select></label>
      <label className={styles.label}>Unggah gambar<input className={styles.field} disabled={busy} type="file" accept="image/png,image/jpeg,image/webp"
        onChange={event => { const file = event.currentTarget.files?.[0]; if (file) onImage(file) }} /></label>
      <label className={styles.label}>Penempatan<select className={styles.field} value={layer.fit} onChange={event => edit({ fit: event.target.value as 'cover' | 'contain' })}><option value="cover">Isi bidang</option><option value="contain">Muat seluruh gambar</option></select></label>
    </>}
    {layer?.kind === 'shape' && <label className={styles.label}>Bentuk<select className={styles.field} value={layer.shape} onChange={event => edit({ shape: event.target.value as typeof layer.shape })}>
      {SHAPES.map((shape, i) => <option key={shape} value={shape}>{['Persegi', 'Elips', 'Segitiga', 'Kisi', 'Gradasi'][i]}</option>)}
    </select></label>}
    {layer?.kind === 'effect' && <>
      <label className={styles.label}>Jenis efek<select className={styles.field} value={layer.effect} onChange={event => edit({ effect: event.target.value as typeof layer.effect })}>
        {EFFECTS.map((effect, i) => <option key={effect} value={effect}>{['Kinetic Type', 'Soft Focus', 'Analog Film', 'Gerak teks', 'Sapuan', 'Bounce In', 'Heartbeat'][i]}</option>)}
      </select></label>
      {layer.effect !== 'grain' && <label className={styles.label}>Target<select className={styles.field} value={missingTarget ? '' : layer.targetId ?? ''} onChange={event => edit({ targetId: event.target.value || null })}>
        <option value="">Pilih target</option>{targets.map(target => <option key={target.id} value={target.id}>{target.name}</option>)}
      </select></label>}
      {missingTarget && <p>Efek menunggu target.</p>}
      <Numeric label="Intensitas (%)" min={0} max={100} step={1} value={Math.round(layer.intensity * 100)} onChange={intensity => edit({ intensity: intensity / 100 })} />
    </>}
    {group && <label className={styles.label}>Tampilan<select className={styles.field} value={group.presentation} onChange={event => edit({ presentation: event.target.value as Presentation })}>
      <option value="grouped">Komposisi utuh</option><option value="separate">Lapisan terpisah</option>
    </select></label>}
    {group && <Numeric label="Geser grup ke (frame)" value={group.start} step={1} disabled={groupPending}
      min={group.start - Math.min(group.start, ...members.map(item => item.start))}
      max={group.start + limit - Math.max(group.end, ...members.map(item => item.end))} onChange={onGroupShift} />}
    {groupPending && <p>Geser grup setelah semua lapisan siap.</p>}
    <div className={styles.fields}>
      <Numeric label="Mulai (frame)" min={0} max={item.end - 1} step={1} value={item.start} onChange={start => edit({ start })} />
      <Numeric label="Akhir (frame)" min={item.start + 1} max={limit} step={1} value={item.end} onChange={end => edit({ end })} />
      <Numeric label="Posisi X (%)" min={-200} max={200} step={1} value={Math.round(item.x * 100)} onChange={x => edit({ x: x / 100 })} />
      <Numeric label="Posisi Y (%)" min={-200} max={200} step={1} value={Math.round(item.y * 100)} onChange={y => edit({ y: y / 100 })} />
      {layer && <><Numeric label="Lebar (%)" min={1} max={200} step={1} value={Math.round(layer.width * 100)} onChange={width => edit({ width: width / 100 })} />
        <Numeric label="Tinggi (%)" min={1} max={200} step={1} value={Math.round(layer.height * 100)} onChange={height => edit({ height: height / 100 })} /></>}
      {group && <Numeric label="Skala (%)" min={5} max={400} step={1} value={Math.round(group.scale * 100)} onChange={scale => edit({ scale: scale / 100 })} />}
      <Numeric label="Opasitas (%)" min={0} max={100} step={1} value={Math.round(item.opacity * 100)} onChange={opacity => edit({ opacity: opacity / 100 })} />
    </div>
    <div className={styles.actions}>
      <button type="button" className={styles.button} onClick={() => edit({ hidden: !item.hidden })}>{item.hidden ? 'Tampilkan' : 'Sembunyikan'}</button>
      <button type="button" className={styles.button} onClick={() => onMove(1)}>Naikkan</button>
      <button type="button" className={styles.button} onClick={() => onMove(-1)}>Turunkan</button>
      {parentGroup && <>
        <button type="button" className={styles.button} onClick={() => onSelect(parentGroup.id)}>Properti grup</button>
        <button type="button" className={styles.button} onClick={onDetach}>Keluarkan dari grup</button>
      </>}
      <button type="button" className={styles.button} onClick={onRemove}>Hapus</button>
    </div>
    {layer && generationEnabled && <div className={styles.promptBlock}>
      <button type="button" className={styles.button} aria-expanded={promptOpen} onClick={() => setPromptOpen(open => !open)}>Prompt lapisan</button>
      {promptOpen && <form onSubmit={event => {
        event.preventDefault()
        if (!busy && prompt.trim()) void onPrompt({ prompt, targetId: layer.id }).then(sent => {
          if (sent) setPrompt(current => current === prompt ? '' : current)
        })
      }}>
        <label className={styles.label}>Perubahan yang diminta<textarea className={styles.field} value={prompt} maxLength={4000} onChange={event => setPrompt(event.target.value)} required /></label>
        <button type="submit" className={styles.primary} disabled={busy || !prompt.trim()}>Buat versi lapisan</button>
      </form>}
    </div>}
  </aside>
}
