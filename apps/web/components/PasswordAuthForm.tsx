'use client'

import { FormEvent, useState } from 'react'
import { ArrowRight, LoaderCircle } from 'lucide-react'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { supabaseBrowser } from '@/lib/supabase/client'
import { editorReturnPath } from '@/lib/hyperframes/editorLocation'

type Props = { initialMessage: string | null; returnTo?: string; guestId?: string; linkedEmail?: string }

function authMessage(error: { message?: string; status?: number }) {
  if (error.status === 429) return 'Terlalu banyak percobaan. Tunggu sebentar lalu coba lagi.'
  if (error.message?.toLowerCase().includes('invalid login credentials')) {
    return 'Email atau password salah.'
  }
  if (error.message?.toLowerCase().includes('already registered')) {
    return 'Email ini sudah terdaftar. Coba masuk.'
  }
  return 'Auth gagal diproses. Coba lagi beberapa saat.'
}

export function PasswordAuthForm({ initialMessage, returnTo, guestId, linkedEmail }: Props) {
  const [registering, setRegistering] = useState(true)
  const [message, setMessage] = useState(initialMessage)
  const [sending, setSending] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSending(true)
    setMessage(null)

    const form = new FormData(event.currentTarget)
    const email = String(form.get('email') ?? '').trim()
    const password = String(form.get('password') ?? '')
    const confirmation = String(form.get('passwordConfirmation') ?? '')

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setMessage('Masukkan alamat email yang valid.')
      setSending(false)
      return
    }
    if (password.length < 8) {
      setMessage('Password minimal 8 karakter.')
      setSending(false)
      return
    }
    if (registering && password !== confirmation) {
      setMessage('Konfirmasi password belum sama.')
      setSending(false)
      return
    }

    const supabase = supabaseBrowser()
    try {
      const destination = editorReturnPath(returnTo)
      const callback = new URL('/auth/callback', window.location.origin)
      callback.searchParams.set('returnTo', destination)
      if (guestId && registering) {
        const current = await supabase.auth.getUser()
        if (current.data.user?.id !== guestId) {
          setMessage('Sesi berubah. Muat ulang sebelum melanjutkan.')
          setSending(false)
          return
        }
        if (current.data.user.is_anonymous) {
          callback.searchParams.set('finish', 'password')
          const linked = await supabase.auth.updateUser({ email }, { emailRedirectTo: callback.href })
          if (linked.error) {
            setMessage(authMessage(linked.error))
            setSending(false)
            return
          }
          if (linked.data.user?.is_anonymous || !linked.data.user?.email_confirmed_at) {
            setMessage('Buka tautan konfirmasi di email, lalu lanjutkan membuat password di perangkat ini.')
            setSending(false)
            return
          }
        }
        const verified = (await supabase.auth.getUser()).data.user
        if (verified?.id !== guestId || verified.is_anonymous || !verified.email_confirmed_at ||
            verified.email?.toLowerCase() !== email.toLowerCase()) {
          setMessage('Konfirmasi alamat email sebelum membuat password.')
          setSending(false)
          return
        }
        const passwordResult = await supabase.auth.updateUser({ password })
        if (passwordResult.error) {
          setMessage('Email sudah terhubung. Coba simpan password lagi.')
          setSending(false)
          return
        }
        const fresh = await supabase.auth.refreshSession()
        if (fresh.error || fresh.data.user?.id !== guestId || fresh.data.user.is_anonymous) {
          setMessage('Password tersimpan. Masuk untuk melanjutkan.')
          setSending(false)
          return
        }
        setMessage('Akun berhasil dibuat.')
        window.location.assign(destination)
        return
      }
      const authRequest = registering
        ? supabase.auth.signUp({ email, password, ...(destination !== '/' && { options: { emailRedirectTo: callback.href } }) })
        : supabase.auth.signInWithPassword({ email, password })
      const timeout = new Promise<never>((_, reject) => {
        window.setTimeout(() => reject(new Error('AUTH_REQUEST_TIMEOUT')), 15_000)
      })
      const result = await Promise.race([authRequest, timeout])

      if (result.error) {
        console.error('auth password gagal', {
          name: result.error.name,
          code: result.error.code,
          status: result.error.status,
          message: result.error.message,
        })
        setMessage(authMessage(result.error))
        setSending(false)
        return
      }

      if (!result.data.session) {
        setMessage('Akun dibuat, tapi verifikasi email masih aktif di Supabase.')
        setSending(false)
        return
      }

      setMessage(registering ? 'Akun berhasil dibuat.' : 'Berhasil masuk.')
      window.location.assign(destination)
    } catch (error) {
      console.error('auth password request gagal', error)
      setMessage('Server autentikasi tidak merespons. Coba lagi.')
      setSending(false)
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      {guestId && <p className="text-sm text-muted">{registering
        ? 'Daftar untuk menyimpan proyek dan sisa kuota di akun ini.'
        : <>Masuk akan mengganti sesi tamu. <a className="underline" href="/projects">Unduh video tamu dulu</a> agar tetap bisa membukanya.</>}</p>}
      <div className="space-y-2">
        <label htmlFor="email" className="text-sm font-bold text-foreground">Alamat email</label>
        <Input id="email" name="email" type="email" defaultValue={linkedEmail} readOnly={registering && !!linkedEmail} autoComplete="email" placeholder="nama@email.com" required />
      </div>
      <div className="space-y-2">
        <label htmlFor="password" className="text-sm font-bold text-foreground">Password</label>
        <Input id="password" name="password" type="password" autoComplete={registering ? 'new-password' : 'current-password'} required />
      </div>
      {registering && (
        <div className="space-y-2">
          <label htmlFor="passwordConfirmation" className="text-sm font-bold text-foreground">Konfirmasi password</label>
          <Input id="passwordConfirmation" name="passwordConfirmation" type="password" autoComplete="new-password" required />
        </div>
      )}
      <Button type="submit" disabled={sending} className="w-full">
        {sending ? <><LoaderCircle className="size-4 animate-spin" aria-hidden="true" /> Memproses…</> : <>{registering ? 'Daftar' : 'Masuk'} <ArrowRight className="size-4" aria-hidden="true" /></>}
      </Button>
      {message && <Alert role="status" tone="neutral">{message}</Alert>}
      <button type="button" className="w-full text-sm font-bold text-primary" onClick={() => { setRegistering(!registering); setMessage(null) }}>
        {registering ? 'Sudah punya akun? Masuk' : 'Belum punya akun? Daftar'}
      </button>
    </form>
  )
}
