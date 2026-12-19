import type { ClipEditRevision } from '@/lib/clipTypes'

type DraftData = ClipEditRevision & { updatedAt: number }

export interface LocalClipDraft extends DraftData {
  stored: { key: string; value: string } | null
  durable: boolean
}

export function clipDraftPrefix(ownerId: string | undefined, clipId: string): string | null {
  return ownerId ? `klipmatic:clip-draft:${encodeURIComponent(ownerId)}:${encodeURIComponent(clipId.toLowerCase())}:` : null
}

export function readClipDrafts(prefix: string | null): LocalClipDraft[] {
  const drafts: LocalClipDraft[] = []
  if (!prefix || typeof window === 'undefined') return drafts
  try {
    const { localStorage } = window
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index)
      if (!key?.startsWith(prefix)) continue
      const value = localStorage.getItem(key)
      if (!value) continue
      try {
        const data = JSON.parse(value) as DraftData
        if (!Number.isSafeInteger(data?.editVersion) || data.editVersion < 0 || !Number.isFinite(data.updatedAt) ||
            data.editSpec?.version !== 3 || !data.editSpec.output || !data.editSpec.crop || !data.editSpec.captions ||
            !Array.isArray(data.editSpec.timeline?.transitions) ||
            !Array.isArray(data.editSpec.timeline.tracks) || data.editSpec.timeline.tracks.some(track => !Array.isArray(track?.clips))) continue
        drafts.push({ ...data, stored: { key, value }, durable: true })
      } catch { /* Skip an unreadable record and keep looking for drafts. */ }
    }
  } catch { /* Browser storage can be unavailable. */ }
  return drafts.sort((left, right) => right.updatedAt - left.updatedAt)
}

export function storeClipDraft(key: string | null, previous: LocalClipDraft | null, revision: ClipEditRevision): LocalClipDraft {
  const data = { ...revision, updatedAt: Date.now() }
  const stored = previous?.stored ?? null
  try {
    if (key) {
      const value = JSON.stringify(data)
      window.localStorage.setItem(key, value)
      if (stored?.key !== key) removeClipDraft(previous)
      return { ...data, stored: { key, value }, durable: true }
    }
  } catch { /* Keep the current draft in memory if durable storage fails. */ }
  return { ...data, stored, durable: false }
}

export function removeClipDraft(draft: LocalClipDraft | null) {
  const stored = draft?.stored
  if (!stored) return
  try {
    if (window.localStorage.getItem(stored.key) === stored.value) window.localStorage.removeItem(stored.key)
  } catch { /* Ignore unavailable browser storage. */ }
}
