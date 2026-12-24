'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from './ui/button'
import { Input } from './ui/input'
import {
  costs, durations, permissions, policyError, resources, sharedFields, tierFields, timeoutFields,
  type OperatorState, type Settings, type Tier,
} from '@/lib/generation/policy'

const number = new Intl.NumberFormat('id-ID')
const date = (iso: string) => new Date(iso).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short' }) + ' WIB'
const grid = 'grid gap-x-6 gap-y-3 sm:grid-cols-2'
const group = 'space-y-3 border-t border-border py-5'
const label = 'block text-sm font-bold'
const summary = 'min-h-11 cursor-pointer py-3 font-bold focus-visible:outline-primary'

function Toggle({ title, checked, change }: { title: string; checked: boolean; change: (value: boolean) => void }) {
  return <label className="flex min-h-11 items-center gap-2 text-sm">
    <input type="checkbox" className="size-5 accent-primary" checked={checked} onChange={event => change(event.target.checked)} />
    {title}
  </label>
}

function Numbers<K extends string>({ fields, values, change }: {
  fields: Record<K, readonly [string, number, number]>
  values: Record<NoInfer<K>, number>
  change: (key: NoInfer<K>, value: number) => void
}) {
  return <div className={grid}>
    {(Object.keys(fields) as K[]).map(key => {
      const [title, min, max] = fields[key]
      return <label key={key} className={label}>{title}
        <Input className="mt-1 min-h-11" required type="number" min={min} max={max} step={1}
          value={Number.isNaN(values[key]) ? '' : values[key]} onChange={event => change(key, event.target.valueAsNumber)} />
        <span className="text-xs font-normal text-muted">{number.format(min)} hingga {number.format(max)}</span>
      </label>
    })}
  </div>
}

function TierControls({ title, tier, change }: { title: string; tier: Tier; change: (next: Tier) => void }) {
  const update = (patch: Partial<Tier>) => change({ ...tier, ...patch })
  return <fieldset className={group}>
    <legend className="font-bold">{title}</legend>
    <Numbers fields={tierFields} values={tier} change={(key, value) => update({ [key]: value })} />
    <div className={grid}>
      <label className={label}>Edit dengan prompt per video
        <Input type="number" className="mt-1 min-h-11" min={1} max={1000000} required disabled={tier.edits === null}
          value={tier.edits === null || Number.isNaN(tier.edits) ? '' : tier.edits} onChange={event => update({ edits: event.target.valueAsNumber })} />
      </label>
      <Toggle title="Tanpa batas jumlah edit" checked={tier.edits === null} change={on => update({ edits: on ? null : 1 })} />
      <fieldset><legend className={label}>Durasi yang tersedia</legend>
        <div className="flex flex-wrap gap-3">{durations.map(d => <Toggle key={d} title={d + ' detik'} checked={tier.durations.includes(d)}
          change={on => update({ durations: on ? [...tier.durations, d].sort((a,b) => a-b) : tier.durations.filter(n => n !== d) })} />)}</div>
      </fieldset>
      <label className={label}>Durasi awal
        <select className="mt-1 block min-h-11 w-full rounded border border-border bg-surface px-3" value={tier.duration}
          onChange={event => update({ duration: Number(event.target.value) as Tier['duration'] })}>
          {durations.map(d => <option key={d} value={d} disabled={!tier.durations.includes(d)}>{d} detik</option>)}
        </select>
      </label>
    </div>
    <div className="grid grid-cols-2 sm:grid-cols-3">
      {(Object.keys(permissions) as (keyof typeof permissions)[]).map(key =>
        <Toggle key={key} title={permissions[key]} checked={tier[key]} change={checked => update({ [key]: checked })} />)}
    </div>
  </fieldset>
}

function changes(before: Settings, after: Settings) {
  const labels: Record<string, string> = { ...permissions, alerts: 'Peringatan', zone: 'Zona waktu', duration: 'Durasi awal',
    durations: 'Pilihan durasi', edits: 'Jumlah edit' }
  for (const [key, [title]] of Object.entries({ ...tierFields, ...resources, ...sharedFields, ...timeoutFields, ...costs })) labels[key] = title
  const format = (value: unknown) => value === null ? 'tanpa batas' : typeof value === 'boolean' ? value ? 'aktif' : 'jeda' : String(value)
  const list: string[] = []
  function compare(a: Record<string, unknown>, b: Record<string, unknown>, prefix: string) {
    for (const [key, value] of Object.entries(b)) {
      if (key === 'guest' || key === 'registered') compare(before[key], after[key], key === 'guest' ? 'Tamu · ' : 'Terdaftar · ')
      else if (JSON.stringify(a[key]) !== JSON.stringify(value)) list.push(prefix + labels[key] + ' ' + format(a[key]) + ' → ' + format(value))
    }
  }
  compare(before, after, '')
  return list
}

export function OperatorControls() {
  const [live, setLive] = useState<OperatorState>()
  const [draft, setDraft] = useState<Settings>()
  const [conflict, setConflict] = useState<OperatorState>()
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [denied, setDenied] = useState(false)
  const sequence = useRef(0)
  const version = useRef<number | undefined>(undefined)
  version.current = live?.version
  const load = useCallback(async (body?: { ack: string } | { version: number; settings: Settings }) => {
    const seq = ++sequence.current
    setBusy(true)
    setMessage('')
    try {
      const response = await fetch('/api/operator', {
        cache: 'no-store', method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
      })
      const result = await response.json()
      if (seq !== sequence.current) return
      if (response.status === 403) {
        setDenied(true)
        setLive(undefined)
        setDraft(undefined)
        setConflict(undefined)
        return
      }
      if (!response.ok) {
        setMessage(result.error)
        if (result.current) setConflict(result.current)
        return
      }
      if (version.current && version.current !== result.version && !(body && 'settings' in body)) {
        setConflict(result)
        return
      }
      setLive(result)
      if (body && 'settings' in body) {
        setDraft(result.settings)
        setConflict(undefined)
        setMessage('Pengaturan tersimpan.')
      } else setDraft(previous => previous ?? result.settings)
    } catch {
      if (seq === sequence.current) setMessage('Koneksi terputus. Muat ulang untuk memeriksa status.')
    } finally {
      if (seq === sequence.current) setBusy(false)
    }
  }, [])

  useEffect(() => {
    void load()
    function verify() { if (!document.hidden) void load() }
    function changed(event: StorageEvent) {
      if (!event.key || event.key.includes('klipmatic-auth')) void load()
    }
    window.addEventListener('storage', changed)
    window.addEventListener('pageshow', verify)
    document.addEventListener('visibilitychange', verify)
    return () => {
      sequence.current++
      window.removeEventListener('storage', changed)
      window.removeEventListener('pageshow', verify)
      document.removeEventListener('visibilitychange', verify)
    }
  }, [load])

  if (denied) return null
  if (!live || !draft) return <div role="status" className="mt-6">{message || 'Memuat kontrol operator…'}
    {message && <Button onClick={() => void load()}>Coba lagi</Button>}</div>
  const update = (patch: Partial<Settings>) => setDraft({ ...draft, ...patch })
  const change = (key: string, value: number) => update({ [key]: value })
  const available = Math.max(0, draft.cap - live.completed - live.held)
  const problem = policyError(draft)
  const pending = changes(live.settings, draft)
  return <form id="operator" className="mt-10 min-w-0 text-sm" onSubmit={event => {
    event.preventDefault()
    if (!problem && !busy && !conflict) void load({ version: live.version, settings: draft })
  }}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-2xl font-black">Kontrol operator</h2>
      <Button type="button" variant="ghost" disabled={busy} onClick={() => void load()}>Perbarui data</Button>
    </div>
    <p className="my-3 text-base"><strong>{live.completed} dari {live.settings.cap} video selesai</strong> · {live.held} diproses · {Math.max(0, live.settings.cap-live.completed-live.held)} tersedia</p>
    {live.alerts.map(alert => <div key={alert.id} role="status" className="my-3 flex flex-wrap items-center justify-between gap-3 border-l-2 border-primary bg-surface p-3">
      <p>{alert.completed >= alert.cap ? 'Kuota penuh. ' : ''}{alert.completed} dari {alert.cap} video selesai sejak {date(alert.period)}. Ambang {alert.threshold}.</p>
      <Button type="button" disabled={busy} onClick={() => void load({ ack: alert.id })}>Tandai dibaca</Button>
    </div>)}
    <p className="mb-2 text-muted">{live.operatorVideos} video operator di luar kuota publik</p>
    <p>Key pribadi · {live.personalVideos} video · {live.personalCalls} panggilan · {live.personalTokens} token · {live.personalEstimated} estimasi · {live.personalRefused} ditolak</p>
    <p className="mb-4 leading-6 text-muted">{live.calls} permintaan AI, termasuk {live.edits} edit · {number.format(live.tokens)} token · {live.estimated} estimasi · {live.refused} ditolak</p>
    <fieldset disabled={busy} className="min-w-0">
      <fieldset className={group}>
        <legend className="font-bold">Kapasitas bersama</legend>
        <div className="flex flex-wrap gap-x-5">
          <Toggle title="Generasi video" checked={draft.generate} change={generate => update({ generate })} />
          <Toggle title="Edit dengan prompt" checked={draft.edit} change={edit => update({ edit })} />
          <Toggle title="Peringatan" checked={draft.alerts} change={alerts => update({ alerts })} />
        </div>
        {!live.enabled && <p role="status">Server sedang menjeda semua generasi AI.</p>}
        <Numbers fields={sharedFields} values={draft} change={change} />
        {(['openai_compat','gemini','anthropic_compat'] as const).map(provider => <Toggle key={provider} title={'Key pribadi · ' + provider} checked={draft[provider]} change={value => update({ [provider]: value })} />)}
        <label className={label}>Zona waktu (IANA)
          <Input className="mt-1 min-h-11" value={draft.zone} required onChange={event => update({ zone: event.target.value })} />
        </label>
        <p className="text-muted">Jadwal baru berlaku setelah reset {date(live.ends)}.</p>
      </fieldset>
      <fieldset className={group}>
        <legend className="font-bold">Batas waktu generasi</legend>
        <Numbers fields={timeoutFields} values={draft} change={change} />
        <p className="text-muted">Batas generasi berlaku mulai percobaan berikutnya. Batas respons berlaku mulai permintaan model berikutnya.</p>
      </fieldset>
      <TierControls title="Tamu" tier={draft.guest} change={guest => update({ guest })} />
      <TierControls title="Pengguna terdaftar" tier={draft.registered} change={registered => update({ registered })} />
      <details className="border-t border-border pb-3">
        <summary className={summary}>Penyimpanan dan kapasitas server</summary>
        <p className="my-3">{Math.ceil(live.storage/1048576)} MiB digunakan · {live.workers} pekerja aktif · Maksimal {Math.min(live.workers, live.settings.concurrency)} pekerjaan sekarang</p>
        <Numbers fields={resources} values={draft} change={change} />
      </details>
      <details className="border-t border-border pb-3">
        <summary className={summary}>Estimasi biaya bulanan · Rp{number.format(draft.vps + draft.ai + draft.proxy)}</summary>
        <p className="my-3">Trafik proksi sumber yang terukur bulan ini · {number.format(live.proxyBytes)} byte</p>
        <Numbers fields={costs} values={draft} change={change} />
        {draft.cap > draft.included && <p>{draft.cap-draft.included} video di atas paket acuan. Biaya tambahan belum diketahui.</p>}
      </details>
      {pending.length > 0 && <div className="py-3" role="status">
        <p className="font-bold">{pending.length} perubahan · {available} tempat tersisa setelah disimpan</p>
        <ul>{pending.map(item => <li key={item}>{item}</li>)}</ul>
      </div>}
      {conflict && <div role="alert"><p>Pengaturan terbaru</p>
        {changes(live.settings, conflict.settings).map(item => <p key={item}>{item}</p>)}
        <Button type="button" onClick={() => { setLive(conflict); setConflict(undefined); setMessage('Periksa perubahan sebelum menyimpan.') }}>Tinjau draf saya</Button>
      </div>}
      <p role="status" className="min-h-6">{problem || message}</p>
      <div className="flex flex-wrap gap-2">
        <Button className="min-h-11" type="submit" disabled={!!problem || !pending.length || !!conflict}>Simpan pengaturan</Button>
        <Button className="min-h-11" variant="ghost" type="button" onClick={() => {
          const latest = conflict ?? live
          setLive(latest)
          setDraft(latest.settings)
          setConflict(undefined)
          setMessage('')
        }}>Batalkan perubahan</Button>
      </div>
    </fieldset>
    <details className="mt-5 border-t border-border">
      <summary className={summary}>Riwayat perubahan · {date(live.updated)}</summary>
      {live.history.map(item => <details key={item.version}>
        <summary className={summary}>{date(item.changed)} · Versi {item.version}</summary>
        {changes(item.before, item.after).map(line => <p key={line}>{line}</p>)}
      </details>)}
    </details>
  </form>
}
