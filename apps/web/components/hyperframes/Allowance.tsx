'use client'

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import type { Allowance } from '@/lib/generation/allowance'
import { editorHref } from '@/lib/hyperframes/editorLocation'

interface Availability {
  balance?: Allowance
  canGenerate: boolean
  canPrompt: boolean
  stale: boolean
  checking: boolean
  refresh?: () => void
  login?: string
}

export const BalanceContext = createContext<Availability>({
  canGenerate: true, canPrompt: true, stale: false, checking: false,
})
export const useBalance = () => useContext(BalanceContext)

export function useAvailability(initial: Allowance | null | undefined, owner: string, project?: string,
  revision?: string, active?: string | null, requests = 0, error?: string): Availability {
  const [balance, setBalance] = useState(initial ?? undefined)
  const [checking, setChecking] = useState(false)
  const [stale, setStale] = useState(false)
  const previous = useRef({ owner, revision, active, requests, error })
  const sequence = useRef(0)
  const refresh = useCallback(async () => {
    if (initial === undefined) return
    const seq = ++sequence.current
    setChecking(true)
    try {
      const response = await fetch('/api/generation' + (revision ? '?revision=' + revision : ''), { cache: 'no-store' })
      if (!response.ok) throw Error()
      const data = await response.json()
      if (sequence.current !== seq) return
      if ((data.owner ?? '') !== owner) {
        if (project) window.location.reload()
        else setBalance(data.balance)
      } else setBalance(data.balance)
      setStale(false)
    } catch {
      if (seq === sequence.current) setStale(true)
    } finally {
      if (seq === sequence.current) setChecking(false)
    }
  }, [initial, owner, project, revision])

  useEffect(() => {
    const before = previous.current
    if ((initial === null && !balance) || before.owner !== owner || before.active !== active || before.revision !== revision ||
        before.requests !== requests || (error && before.error !== error)) void refresh()
    previous.current = { owner, revision, active, requests, error }
    function visible() { if (!document.hidden) void refresh() }
    window.addEventListener('focus', visible)
    window.addEventListener('pageshow', visible)
    return () => {
      window.removeEventListener('focus', visible)
      window.removeEventListener('pageshow', visible)
    }
  }, [refresh, initial, owner, revision, active, requests, error, balance])
  const allowed = !!balance?.tier.access && !stale && !checking
  const canGenerate = allowed && (balance!.unlimited || (balance!.tier.generate && balance!.left > 0 && !balance!.full && !balance!.reserved))
  const canPrompt = balance?.started
    ? allowed && (balance.unlimited || (balance.tier.edit && balance.editsLeft !== 0 && balance.tokensLeft > 0))
    : canGenerate && !balance?.starting
  return { balance, checking, stale, refresh: initial === undefined ? undefined : refresh,
    login: '/login?' + new URLSearchParams({ returnTo: editorHref(project, revision) }),
    canGenerate: initial === undefined || canGenerate, canPrompt: initial === undefined || canPrompt }
}

function generationStatus(balance: Allowance) {
  if (balance.full) return 'Monthly pool full. New videos available ' +
    new Date(balance.reset).toLocaleString('en-GB', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) + ' WIB.'
  if (balance.reserved) return 'The remaining videos are processing. Check again shortly.'
  if (!balance.tier.access || !balance.tier.generate) return 'Video generation is paused.'
  if (!balance.left && !balance.pending) return 'Monthly video limit reached.'
  return balance.left + ' of ' + balance.tier.videos + ' videos left this month' +
    (balance.pending ? ' · ' + balance.pending + ' pending' : '')
}

export function AllowanceStatus({ layer = false }: { layer?: boolean }) {
  const { balance, checking, stale, refresh, login } = useBalance()
  if (!refresh) return null
  if (balance?.unlimited && !stale) return <p role="status" className="text-sm text-muted">
    {layer ? 'Unlimited prompt edits' : 'Unlimited operator access'}
    {!layer && balance.notice && <a className="block min-h-11 py-3 text-primary underline" href="/login#operator">
      {balance.notice.completed} of {balance.notice.cap} public videos completed.
      {' '}Review alert at {balance.notice.threshold}
    </a>}
  </p>
  if (layer && balance?.started) {
    return <p role="status" className="min-h-5 text-xs leading-5 text-muted">
      {!balance.tier.edit ? 'Prompt editing is paused.' : <>
        {balance.editsLeft !== null && (balance.editsLeft + (balance.editsLeft === 1 ? ' edit' : ' edits') + ' left · ')}
        {balance.tokensLeft.toLocaleString('en-US')} editing tokens left on this video
      </>}
    </p>
  }
  return <div className="min-h-6 text-sm leading-5 text-muted">
    <span role="status">{stale ? 'Could not check availability.' : !balance || checking ? 'Checking availability…' :
      layer && !balance.starting && balance.left > 0 && !balance.full && !balance.reserved && balance.tier.generate
        ? 'The first layer prompt uses one video.' : generationStatus(balance)}</span>
    {(stale || balance?.reserved || balance?.full || balance?.pending || balance?.left === 0) ?
      <button type="button" className="inline-flex min-h-11 items-center px-2 underline" onClick={refresh}>Refresh</button> : null}
    {!layer && balance?.guest && <div className="mt-1">
      Guest work is saved in this browser session.
      {' '}<a className="inline-flex min-h-11 items-center font-bold text-primary underline" href={login}>
        {!balance.left && balance.extra > 0 ? 'Register for ' + balance.extra + ' more this month' : 'Register to keep your work'}
      </a>
    </div>}
  </div>
}
