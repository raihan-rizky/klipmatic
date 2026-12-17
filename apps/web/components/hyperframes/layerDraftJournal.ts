import { abandonedDrafts, deleteRecovery, getRecovery, lockRecovery, putRecovery, type RecoveryScope } from '@/lib/hyperframes/editorRecoveryStore'
import type { DraftContent, LayerDraftRecord } from './layerDraftRecovery'

export class LayerDraftJournal {
  private id = crypto.randomUUID()
  private release?: () => void
  private queue: Promise<unknown> = Promise.resolve()
  private sequence = 0
  private closed = false

  constructor(private readonly scope: RecoveryScope) {}

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queue.then(operation)
    this.queue = next.catch(() => {})
    return next
  }

  save(content: DraftContent | null) {
    return this.enqueue(async () => {
      if (!content) {
        if (this.release) await deleteRecovery('drafts', this.scope, this.id)
        return
      }
      if (!this.release) this.release = await lockRecovery(this.scope, this.id) ?? undefined
      if (!this.release) throw new Error('The timeline draft is open elsewhere.')
      const entry: LayerDraftRecord = { ...this.scope, ...content, id: this.id, sequence: ++this.sequence, updatedAt: Date.now() }
      await putRecovery('drafts', entry)
    })
  }

  async abandoned(): Promise<LayerDraftRecord[]> {
    const entries = await abandonedDrafts<LayerDraftRecord>(this.scope)
    return entries.filter(record => record.id !== this.id).sort((a, b) => b.updatedAt - a.updatedAt)
  }

  adopt(entry: LayerDraftRecord, canAdopt: () => boolean) {
    return this.enqueue(async () => {
      const release = await lockRecovery(this.scope, entry.id)
      if (!release) return false
      const stored = await getRecovery<LayerDraftRecord>('drafts', this.scope, entry.id).catch(() => undefined)
      if (!stored || stored.sequence !== entry.sequence || this.closed || !canAdopt()) {
        release()
        return false
      }
      this.release?.()
      this.release = release
      this.id = entry.id
      this.sequence = entry.sequence
      return true
    })
  }

  discard(entry: LayerDraftRecord) {
    return this.enqueue(async () => {
      if (entry.id === this.id) return
      const release = await lockRecovery(this.scope, entry.id)
      if (!release) return
      try {
        const current = await getRecovery<LayerDraftRecord>('drafts', this.scope, entry.id)
        if (current?.sequence === entry.sequence) await deleteRecovery('drafts', this.scope, entry.id)
      } finally { release() }
    })
  }

  close() {
    this.closed = true
    void this.queue.finally(() => this.release?.())
  }
}
