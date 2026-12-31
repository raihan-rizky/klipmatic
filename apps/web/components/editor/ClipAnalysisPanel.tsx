'use client'

import { useMemo, useState, type ReactNode } from 'react'
import { Pencil, Play, Scissors } from 'lucide-react'
import { mapSourceWords, type EditSpecV3, type TimeRange, type TranscriptWord } from '@klipmatic/engine'
import type { ClipAnalysis } from '@/lib/clipTypes'
import styles from './clipWorkspace.module.css'

function timecode(seconds: number) {
  const time = Math.max(0, Math.floor(seconds))
  const hours = Math.floor(time / 3600)
  const minutes = Math.floor(time / 60) % 60
  const remainder = (time % 60).toString().padStart(2, '0')
  return hours ? `${hours}:${minutes.toString().padStart(2, '0')}:${remainder}` : `${minutes}:${remainder}`
}

type IndexedWord = TranscriptWord & { index: number }
type Phrase = { start: number; end: number; text: string; first: number; last: number }

export function clipTranscriptRows(spec: EditSpecV3, source: TranscriptWord[]) {
  const words = mapSourceWords(source.map((word, index) => ({ ...word, index })), spec, true)
  const rows: Phrase[] = []
  let phrase: IndexedWord[] = []
  function finish() {
    const first = phrase[0], last = phrase.at(-1)
    if (first && last) rows.push({
      start: first.start, end: last.end, text: phrase.map(word => word.text).join(' '),
      first: first.index, last: last.index,
    })
    phrase = []
  }
  for (const word of words) {
    const last = phrase.at(-1)
    if (last && (word.index !== last.index + 1 || phrase.length >= 12 || word.start - last.end > 0.8 ||
        (phrase.length >= 5 && /[.!?]$/u.test(last.text)))) {
      finish()
    }
    phrase.push(word)
  }
  finish()
  return rows
}

function revisePhrase(source: TranscriptWord[], row: Phrase, text: string): TranscriptWord[] {
  const original = source.slice(row.first, row.last + 1)
  const tokens = text.trim().split(/\s+/u).filter(Boolean)
  let head = 0, tail = 0
  while (head < tokens.length && original[head]?.text === tokens[head]) head++
  while (tail < Math.min(original.length, tokens.length) - head &&
    original[original.length - tail - 1]!.text === tokens[tokens.length - tail - 1]) tail++
  // Include an adjacent word when inserting between consecutive timestamps.
  if (head + tail === original.length && tokens.length > original.length) {
    if (tail) tail--
    else head--
  }
  const oldMiddle = original.slice(head, original.length - tail)
  const newMiddle = tokens.slice(head, tokens.length - tail)
  const start = oldMiddle[0]?.start ?? 0
  const span = (oldMiddle.at(-1)?.end ?? start) - start
  const revised = newMiddle.map((word, i) => oldMiddle.length === newMiddle.length
    ? { ...oldMiddle[i]!, text: word }
    : { text: word, start: start + span * i / newMiddle.length, end: start + span * (i + 1) / newMiddle.length })
  return [...source.slice(0, row.first + head), ...revised, ...source.slice(row.last + 1 - tail)]
}

export function ClipAnalysisPanel({ analysis, spec, words, playhead, onSeek, onEdit, onCut, onPreview, pausePanel }: {
  analysis?: ClipAnalysis
  spec: EditSpecV3
  words: TranscriptWord[]
  playhead: number
  onSeek: (time: number) => void
  onEdit?: (words: TranscriptWord[]) => void
  onCut?: (ranges: TimeRange[]) => boolean
  onPreview?: (range: TimeRange) => void
  pausePanel?: ReactNode
}) {
  const [query, setQuery] = useState('')
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [selection, setSelection] = useState<{ spec: EditSpecV3; ids: Set<string> } | null>(null)
  const picks = selection?.spec === spec && onCut ? selection.ids : null
  const rowId = (row: Phrase) => [row.first, row.last, row.start, row.end].join('/')
  const source = spec.captions.transcript ?? words
  const rows = useMemo(() => clipTranscriptRows(spec, source), [spec, source])
  const filter = query.trim().toLocaleLowerCase()
  const matches = filter ? rows.filter(row => row.text.toLocaleLowerCase().includes(filter)) : rows
  const chosen = picks ? rows.filter(row => picks.has(rowId(row))) : []
  function toggleRow(row: Phrase) {
    const ids = new Set(picks)
    const id = rowId(row)
    if (ids.has(id)) ids.delete(id)
    else ids.add(id)
    setSelection({ spec, ids })
  }
  return <div className={styles.analysis}>
    {analysis && <section className={styles.analysisSource} aria-label="Analisis klip">
      <div className={styles.analysisMeta}>
        <div>
          <span>Rentang sumber</span>
          <b>{timecode(analysis.startSec)} – {timecode(analysis.endSec)}</b>
        </div>
        {Number.isFinite(analysis.score) && <div>
          <span>Skor klip</span>
          <b>{Math.round(analysis.score * 100)}<small> / 100</small></b>
        </div>}
      </div>
      {analysis.hook && <div className={styles.analysisHook}>
        <h3>Hook pembuka</h3>
        <p>{analysis.hook}</p>
      </div>}
      {analysis.reason && <details className={styles.analysisReason}>
        <summary>Alasan klip dipilih</summary>
        <p>{analysis.reason}</p>
      </details>}
    </section>}
    {pausePanel}
    <section className={styles.transcript} aria-label="Transkrip">
      <div className={styles.transcriptHeading}><h3>Transkrip</h3>
        {onCut && rows.length > 0 && <button type="button" aria-pressed={!!picks}
          onClick={() => { setEditing(null); setSelection(picks ? null : { spec, ids: new Set() }) }}>
          <Scissors size={13} /> {picks ? 'Batal' : 'Pilih bagian'}
        </button>}
      </div>
      {picks && <button type="button" className={styles.reviewAction} disabled={!chosen.length}
        onClick={() => { if (onCut?.(chosen)) setSelection(null) }}>
        Potong bagian{chosen.length ? ' (' + chosen.length + ')' : ''}
      </button>}
      {rows.length > 0 ? <>
        <label>
          <span className="sr-only">Cari dalam transkrip</span>
          <input type="search" placeholder="Cari dalam transkrip" value={query}
            onChange={event => setQuery(event.currentTarget.value)} />
        </label>
        {matches.length ? <ul>
          {matches.map((row, index) => {
            const key = [row.first, row.last, row.start, row.text].join('|')
            const at = timecode(row.start)
            return <li key={key + index}>
              {editing === key && onEdit ? <form className={styles.transcriptEdit} onSubmit={event => {
                event.preventDefault()
                if (draft.trim() !== row.text) onEdit(revisePhrase(source, row, draft))
                setEditing(null)
              }}>
                <label>Transkrip {at}<textarea autoFocus rows={3} value={draft}
                  onChange={event => setDraft(event.target.value)}
                  onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); setEditing(null) } }} /></label>
                <div><button type="submit">Simpan</button><button type="button" onClick={() => setEditing(null)}>Batal</button></div>
              </form> : picks ? <div className={styles.cutPhrase}>
                <label><input type="checkbox" checked={picks.has(rowId(row))} onChange={() => toggleRow(row)} />
                  <span><time>{at}</time>{row.text}</span></label>
                {onPreview && <button type="button" className={styles.editPhrase} aria-label={'Dengarkan bagian ' + at}
                  onClick={() => onPreview(row)}><Play size={14} /></button>}
              </div> : <div className={styles.phraseRow}>
                <button type="button" className={styles.phraseSeek} aria-current={playhead >= row.start && playhead < row.end ? 'time' : undefined}
                  onClick={() => onSeek(row.start)}><time>{at}</time><span>{row.text}</span></button>
                {onEdit && <button type="button" className={styles.editPhrase} aria-label={'Edit transkrip ' + at}
                  title="Edit transkrip" onClick={() => { onSeek(row.start); setDraft(row.text); setEditing(key) }}><Pencil size={14} /></button>}
              </div>}
            </li>
          })}
        </ul> : <p role="status">Tidak ada bagian transkrip yang cocok.</p>}
      </> : <p>Belum ada transkrip pada timeline ini.</p>}
    </section>
  </div>
}
