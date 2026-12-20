'use client'

import { useRef, useState } from 'react'
import type { ScenePlacement } from '@klipmatic/engine'
import { Button } from '@/components/ui/button'
export type ScenePin = ScenePlacement & { inFrame: number; outFrame: number; images: Record<string, string> }
type Choice = { id: string; kind: 'revision' | 'export'; title: string; groupId?: string }

export async function pinScene(
  clipId: string,
  choice: Pick<Choice, 'kind' | 'id' | 'groupId'>,
  requestKey: string,
): Promise<ScenePin> {
  const response = await fetch(`/api/clips/${clipId}/scene-sources`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: choice.id, kind: choice.kind, groupId: choice.groupId, requestKey }),
  })
  const body = await response.json()
  if (!response.ok) throw Error(body.error?.message ?? 'Could not retain the scene. Try again.')
  return body
}

export function SceneSourcePicker({
  clipId,
  disabled,
  onInsert,
}: {
  clipId: string
  disabled: boolean
  onInsert: (pin: ScenePin, name: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [choices, setChoices] = useState<Choice[]>([])
  const [which, setWhich] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const request = useRef('')
  const insert = useRef(onInsert)
  insert.current = onInsert
  async function list() {
    setOpen(true)
    setBusy(true)
    setError('')
    try {
      const response = await fetch(`/api/clips/${clipId}/scene-sources`, { cache: 'no-store' })
      const body = await response.json()
      if (!response.ok) throw Error(body.error?.message ?? 'Could not load generated scenes.')
      setChoices(
        body.sources.flatMap((source: Choice & { groups: { id: string; name: string }[] }) => [
          source,
          ...source.groups.map((group) => ({
            ...source,
            groupId: group.id,
            title: source.title + ' / ' + group.name,
          })),
        ]),
      )
      setWhich(0)
      request.current = crypto.randomUUID()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not load generated scenes.')
    } finally {
      setBusy(false)
    }
  }
  async function place() {
    const choice = choices[which]
    if (!choice || busy) return
    setBusy(true)
    setError('')
    try {
      const pin = await pinScene(clipId, choice, request.current)
      insert.current(pin, choice.title)
      setOpen(false)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Insertion failed. Try again.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="space-y-2 border-b border-border p-3" aria-label="Generated scenes">
      {!open ? (
        <Button type="button" variant="secondary" disabled={disabled} onClick={() => void list()}>
          Add generated scene
        </Button>
      ) : (
        <>
          {choices.length > 0 && (
            <label className="grid gap-1 text-xs">
              Generated scene
              <select
                className="rounded border border-border bg-surface p-2"
                value={which}
                disabled={busy}
                onChange={(e) => {
                  setWhich(Number(e.target.value))
                  request.current = crypto.randomUUID()
                }}
              >
                {choices.map((c, i) => (
                  <option value={i} key={c.kind + c.id + (c.groupId ?? '')}>
                    {c.title}
                  </option>
                ))}
              </select>
            </label>
          )}
          {busy && <p role="status">Loading scene…</p>}
          {!busy && !choices.length && !error && <p>No generated scenes with ready layers are available.</p>}
          {error && <p role="alert">{error}</p>}
          <div className="flex gap-2">
            {choices.length > 0 ? (
              <Button type="button" disabled={disabled || busy} onClick={() => void place()}>
                Insert at playhead
              </Button>
            ) : (
              error && (
                <Button type="button" onClick={() => void list()}>
                  Retry
                </Button>
              )
            )}
            <Button type="button" variant="ghost" disabled={busy} onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </div>
        </>
      )}
    </section>
  )
}
