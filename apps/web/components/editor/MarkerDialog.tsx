'use client'

import { useState } from 'react'
import type { TimelineCommand, TimelineMarker } from '@klipmatic/engine'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'

export function MarkerDialog({ markers, initial, time, onSeek, onCommand, onClose }: {
  markers: TimelineMarker[]; initial?: TimelineMarker; time: number
  onSeek: (time: number) => void; onCommand: (command: TimelineCommand) => void; onClose: () => void
}) {
  const [editing, setEditing] = useState(initial)
  const [name, setName] = useState(initial?.name ?? 'Penanda ' + (markers.length + 1))
  const at = editing?.time ?? time
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="max-w-sm" aria-describedby={undefined}>
      <DialogTitle>{editing ? 'Edit penanda' : 'Tambah penanda'}</DialogTitle>
      <form className="grid gap-3" onSubmit={event => {
        event.preventDefault()
        if (!name.trim()) return
        onCommand({ type: 'setMarker', marker: { id: editing?.id ?? crypto.randomUUID(), time: at, name: name.trim() } })
        onClose()
      }}>
        <label className="grid gap-1 text-sm font-semibold">Nama penanda · {at.toFixed(2)} dtk
          <input autoFocus maxLength={80} value={name} onFocus={e => e.currentTarget.select()}
            onChange={e => setName(e.currentTarget.value)} className="min-h-11 rounded border border-border bg-background px-3" />
        </label>
        <div className="flex items-center justify-between gap-2">
          {editing && <Button type="button" variant="ghost" onClick={() => {
            onCommand({ type: 'deleteMarker', id: editing.id }); onClose()
          }}>Hapus</Button>}
          <Button type="submit" className="ms-auto" disabled={!name.trim()}>Simpan penanda</Button>
        </div>
      </form>
      {markers.length > 0 && <ul aria-label="Penanda timeline" className="max-h-44 overflow-y-auto border-t border-border">
        {markers.map(marker => <li key={marker.id}><button type="button" className="flex min-h-9 w-full items-center gap-3 text-left text-sm"
          onClick={() => { setEditing(marker); setName(marker.name); onSeek(marker.time) }}>
          <time className="shrink-0 tabular-nums text-muted">{marker.time.toFixed(2)}</time><span className="truncate">{marker.name}</span>
        </button></li>)}
      </ul>}
    </DialogContent>
  </Dialog>
}
