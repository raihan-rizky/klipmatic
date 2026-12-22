'use client'

import { useEffect, useRef, useState } from 'react'
import type { PublicApiKey } from '@/lib/apiKeys'
import { ModelPicker, keyRequest } from '../ModelPicker'
import { PRESETS, type Provider } from '@/lib/apiKeyConfig'

export function PersonalVideoButton({label,onConfirm,disabled=false,styleReview=false}:{label:string;onConfirm:(id:string)=>void;disabled?:boolean;styleReview?:boolean}) {
  const [open,setOpen] = useState(false)
  return <><button type="button" className="min-h-11 px-2 underline" disabled={disabled} onClick={() => setOpen(true)}>{label}</button>
    {open && <KeyDialog styleReview={styleReview} onClose={() => setOpen(false)} onConfirm={id => {setOpen(false);onConfirm(id)}} />}</>
}

function KeyDialog({onClose,onConfirm,styleReview}:{onClose:()=>void;onConfirm:(id:string)=>void;styleReview:boolean}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const pending = useRef(false)
  const [keys,setKeys] = useState<PublicApiKey[]>([])
  const [owner,setOwner] = useState('')
  const [keyId,setKeyId] = useState('')
  const [provider,setProvider] = useState<Provider>('openai_compat')
  const [baseUrl,setBase] = useState(PRESETS[0]!.baseUrl)
  const [secret,setSecret] = useState('')
  const [model,setModel] = useState('')
  const [error,setError] = useState('')
  const [busy,setBusy] = useState(false)
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    const abort = new AbortController()
    async function prepare() {
      const begin = async () => {
        const response = await fetch('/api/generation',{method:'POST',signal:abort.signal})
        const session = await response.json()
        if (!response.ok || !session.owner) throw new Error(session.error?.message || 'Could not start a session.')
        return session.owner as string
      }
      const current = navigator.locks ? await navigator.locks.request('klipmatic-guest',begin) : await begin()
      if (abort.signal.aborted) return
      setOwner(current)
      const res = await fetch('/api/keys',{cache:'no-store',signal:abort.signal})
      if (res.ok) { const data = await res.json(); if (!abort.signal.aborted) setKeys(data.keys) }
    }
    void prepare().catch(cause => { if (!abort.signal.aborted) setError(cause.message || 'Could not load keys.') })
    return () => {abort.abort();node.close()}
  },[])
  const credential = keyId ? {keyId,owner} : {provider,baseUrl,secret,owner}
  const chosen = keys.find(k => k.id === keyId)
  const destination = (chosen?.provider ?? provider) === 'gemini' ? 'Google Gemini' : (chosen ? chosen.baseUrl : baseUrl) || 'Anthropic'
  return <dialog ref={dialog} aria-label="Use my API key" className="m-auto w-[min(94vw,28rem)] rounded border bg-surface p-5 text-foreground backdrop:bg-black/60"
    onCancel={e => {e.preventDefault();if (!pending.current) onClose()}}>
    <div className="grid gap-3"><h2 className="font-bold">Use my API key</h2>
    {keys.length>0 && <label>API key<select className="block w-full" value={keyId} onChange={e => {setKeyId(e.target.value);setModel(keys.find(k=>k.id===e.target.value)?.model ?? '');setSecret('')}}>
      <option value="">One-time key</option>{keys.map(k=><option key={k.id} value={k.id}>{k.label}</option>)}</select></label>}
    {!keyId && <><label>Provider<select className="block w-full" value={provider} onChange={e=>{setProvider(e.target.value as Provider);setBase('');setSecret('');setModel('')}}>
      <option value="openai_compat">OpenAI-compatible</option><option value="gemini">Google Gemini</option><option value="anthropic_compat">Anthropic-compatible</option></select></label>
    {provider!=='gemini' && <label>HTTPS API endpoint<input className="block w-full" type="url" value={baseUrl} onChange={e=>setBase(e.target.value)} /></label>}
    <label>One-time API key<input className="block w-full" type="password" autoComplete="off" value={secret} onChange={e=>setSecret(e.target.value)} /></label></>}
    {owner ? <ModelPicker credential={credential} model={model} onChange={setModel}/> : <p role="status">Connecting to your session…</p>}
    {styleReview
      ? <p>Choose a model that accepts images. For a selected film style, {destination} receives your brief and the example in one request, then compares frames from your video with that example in a second request. Your provider bills up to two requests.</p>
      : <p>Your prompt goes to {destination}. Your provider bills this request to your account.</p>}
    {error && <p role="alert">{error}</p>}
    <div className="flex justify-end gap-3"><button type="button" disabled={busy} onClick={onClose}>Cancel</button>
    <button type="button" className="rounded bg-primary p-2 text-primary-foreground" disabled={!owner || busy || !model.trim() || !(secret || keyId)} onClick={async () => {
      if (pending.current) return
      pending.current=true;setBusy(true);setError('')
      try {const r=await keyRequest({...credential,action:'authorize',model,styleReview}); onConfirm(r.fundingId)}
      catch(e){setError(e instanceof Error ? e.message : 'Could not prepare key.')}
      finally{pending.current=false;setBusy(false)}
    }}>Generate with my key</button></div></div>
  </dialog>
}
