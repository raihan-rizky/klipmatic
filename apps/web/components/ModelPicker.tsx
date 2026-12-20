'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import type { Provider } from '@/lib/apiKeyConfig'

export type ModelCredential = { keyId?: string; owner?:string; provider?: Provider; baseUrl?: string; secret?: string }
type Choice = {id:string; label:string}
export async function keyRequest(data: ModelCredential & {action?:string; model?:string; cursor?:string; styleReview?:boolean}) {
  const response = await fetch('/api/keys/models',{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})
  const body = await response.json()
  if (!response.ok) throw new Error(body.error?.message || 'Provider unavailable.')
  return body
}

export function ModelPicker({credential,model,onChange,indonesian=false}: {
  credential: ModelCredential; model:string; onChange:(id:string)=>void; indonesian?:boolean
}) {
  const id = useId()
  const sequence = useRef(0)
  const [choices,setChoices] = useState<Choice[]>([])
  const [cursor,setCursor] = useState<string>()
  const [message,setMessage] = useState('')
  const [busy,setBusy] = useState(false)
  const {keyId,provider,baseUrl,secret,owner} = credential
  useEffect(() => {
    setChoices([]); setCursor(undefined); setMessage(''); setBusy(false)
    return () => { sequence.current++ }
  },[keyId,provider,baseUrl,secret,owner])
  async function load(more=false) {
    const ticket = ++sequence.current
    setBusy(true); setMessage('')
    try {
      const page = await keyRequest({...credential,cursor:more ? cursor : undefined})
      if (sequence.current !== ticket) return
      setChoices(old => Array.from(new Map<string,Choice>([...(more ? old : []),...page.models].map(m => [m.id,m])).values()))
      setCursor(page.nextCursor || undefined)
      setMessage(page.models.length ? (indonesian ? 'Pilih model atau ketik ID.' : 'Choose a model or enter its ID.') : (indonesian ? 'Tidak ada model. Masukkan ID.' : 'No models listed. Enter an ID.'))
    } catch (e) {
      if (sequence.current === ticket) setMessage(e instanceof Error ? e.message : 'Could not fetch models.')
    } finally { if (sequence.current === ticket) setBusy(false) }
  }
  return <div className="space-y-2">
    <label htmlFor={id} className="block text-sm font-bold">Model ID</label>
    <input className="w-full rounded border bg-background p-2" id={id} list={id+'-models'} value={model} maxLength={256} onChange={e => onChange(e.target.value)} required />
    <datalist id={id+'-models'}>{choices.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}</datalist>
    <button type="button" className="min-h-11 underline" disabled={busy || !(keyId || secret)} onClick={() => void load()}>{indonesian ? 'Ambil daftar model' : 'Fetch models'}</button>
    {cursor && <button type="button" className="ml-3 min-h-11 underline" disabled={busy} onClick={() => void load(true)}>{indonesian ? 'Muat lainnya' : 'Load more'}</button>}
    {choices.length > 0 && <label className="block">{indonesian ? 'Model tersedia' : 'Available models'}
      <select className="block w-full" value={choices.some(m => m.id === model) ? model : ''} onChange={e => onChange(e.target.value)}>
        <option value="" disabled>{indonesian ? 'Pilih model' : 'Select model'}</option>
        {choices.map(m => <option key={m.id} value={m.id}>{m.label === m.id ? m.id : m.label + ' · ' + m.id}</option>)}
      </select><small>{indonesian ? 'Dukungan generasi video belum diuji.' : 'Scene generation support is unverified.'}</small></label>}
    <p role="status">{busy ? (indonesian ? 'Memuat…' : 'Loading…') : message}</p>
  </div>
}

export function SavedModelPicker({id,initial}:{id:string;initial:string}) {
  const router = useRouter()
  const [model,setModel] = useState(initial)
  const [message,setMessage] = useState('')
  return <div><ModelPicker credential={{keyId:id}} model={model} onChange={setModel} indonesian />
    <button type="button" disabled={!model.trim()} onClick={async () => {
      try {
        const response = await fetch('/api/keys/'+id,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({model})})
        setMessage(response.ok ? 'Model disimpan.' : 'Model gagal disimpan.')
        if (response.ok) router.refresh()
      } catch { setMessage('Model gagal disimpan.') }
    }}>Simpan model default</button><span role="status">{message}</span></div>
}
