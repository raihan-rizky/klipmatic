// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import {
  LayerInspector,
  selectionHeading,
} from '@/components/editor/LayerInspector'
import type { TimelineSelection } from '@/components/editor/TimelineEditor'
import { makeEditorSpec, makeSpecWithTransition } from './editorFixtures'

afterEach(cleanup)

const assetNames = { 'asset-candidate': 'Klip fixture' }

function primaryClipId(spec: ReturnType<typeof makeEditorSpec>) {
  const primary = spec.timeline.tracks.find(
    (track) => track.id === spec.timeline.primaryTrackId,
  )!
  return primary.clips[0]!.id
}

test('selectionHeading menghasilkan judul per jenis seleksi', () => {
  const spec = makeEditorSpec()
  const clipSel: TimelineSelection = {
    kind: 'clip',
    trackId: spec.timeline.primaryTrackId,
    clipId: primaryClipId(spec),
  }
  expect(selectionHeading(spec, clipSel, assetNames)).toEqual({
    title: 'Clip · Klip fixture',
    hint: 'Geser di canvas untuk memindah atau resize overlay.',
  })
  expect(selectionHeading(spec, null, assetNames).title).toBe('Editor')

  const transitionSpec = makeSpecWithTransition('cross-dissolve')
  expect(selectionHeading(
    transitionSpec,
    {
      kind: 'transition',
      transitionId: transitionSpec.timeline.transitions[0]!.id,
    },
    assetNames,
  ).title).toBe('Transition · Cross Dissolve')
})

test('header kontekstual tampil dan accordion layer settings hadir', () => {
  const spec = makeEditorSpec()
  render(
    <LayerInspector
      spec={spec}
      selected={{
        kind: 'clip',
        trackId: spec.timeline.primaryTrackId,
        clipId: primaryClipId(spec),
      }}
      assetNames={assetNames}
      onCommand={vi.fn()}
    />,
  )

  expect(screen.getByText('Clip · Klip fixture')).toBeVisible()
  expect(screen.getByRole('heading', { name: 'Properties' })).toBeVisible()
  expect(screen.getByRole('button', { name: 'Layer settings' })).toBeVisible()
})

test.each(['video', 'audio', 'caption'] as const)('%s layer properties use the existing visibility and trim commands', (type) => {
  const spec = makeEditorSpec()
  const track = spec.timeline.tracks.find(item => item.type === type)!
  const clip = track.clips[0]!
  const onCommand = vi.fn()
  render(<LayerInspector spec={spec} selected={{ kind: 'clip', trackId: track.id, clipId: clip.id }} onCommand={onCommand} />)

  fireEvent.click(screen.getByRole('checkbox', { name: `Tampilkan layer ${track.name}` }))
  expect(onCommand).toHaveBeenLastCalledWith({ type: 'setTrackHidden', trackId: track.id, hidden: true })

  const end = screen.getByRole('spinbutton', { name: 'Akhir (frame)' })
  fireEvent.change(end, { target: { value: '600' } })
  fireEvent.blur(end)
  expect(onCommand).toHaveBeenLastCalledWith({ type: 'trimClip', trackId: track.id, clipId: clip.id, edge: 'end', sourceTime: 20 })
})

test('switching from audio to caption replaces the trim fields', () => {
  const spec = makeEditorSpec()
  const onCommand = vi.fn()
  const selectClip = (type: 'audio' | 'caption') => {
    const track = spec.timeline.tracks.find(item => item.type === type)!
    return <LayerInspector spec={spec} assetNames={assetNames} onCommand={onCommand}
      selected={{ kind: 'clip', trackId: track.id, clipId: track.clips[0]!.id }} />
  }
  const { rerender } = render(selectClip('audio'))

  rerender(selectClip('caption'))

  const caption = spec.timeline.tracks.find(track => track.type === 'caption')!
  expect(screen.getByRole('heading', { name: caption.name })).toBeVisible()
  expect(screen.getAllByRole('spinbutton', { name: 'Akhir (frame)' })).toHaveLength(1)
  expect(screen.queryByText('Pengaturan audio')).toBeNull()
})

test('empty state menawarkan aksi cepat', async () => {
  const onSelectFirstClip = vi.fn()
  const onOpenMedia = vi.fn()
  render(
    <LayerInspector
      spec={makeEditorSpec()}
      selected={null}
      assetNames={assetNames}
      onCommand={vi.fn()}
      onSelectFirstClip={onSelectFirstClip}
      onOpenMedia={onOpenMedia}
    />,
  )

  expect(screen.getByText(/Pilih clip di timeline/)).toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: 'Pilih clip pertama' }))
  await userEvent.click(screen.getByRole('button', { name: 'Buka Media' }))
  expect(onSelectFirstClip).toHaveBeenCalledOnce()
  expect(onOpenMedia).toHaveBeenCalledOnce()
})

test('the video row exposes size and top alignment in canvas percentages', () => {
  const spec = makeEditorSpec()
  const onCommand = vi.fn()
  render(<LayerInspector spec={spec} selected={{ kind: 'track', trackId: spec.timeline.primaryTrackId }}
    assetSizes={{ 'asset-candidate': { width: 1920, height: 1080 } }} onCommand={onCommand} />)
  expect(screen.getByRole('spinbutton', { name: 'Lebar (%)' })).toHaveValue(100)
  fireEvent.click(screen.getByRole('button', { name: 'Paskan video' }))
  expect(onCommand).toHaveBeenLastCalledWith(expect.objectContaining({
    fit: 'contain', transform: { x: 0, y: .341796875, width: 1, height: .31640625 },
  }))
  fireEvent.click(screen.getByRole('button', { name: 'Atas' }))
  expect(onCommand).toHaveBeenLastCalledWith(expect.objectContaining({
    fit: 'contain', transform: { x: 0, y: 0, width: 1, height: .31640625 },
  }))
})

test('seleksi track membuka accordion layer settings secara default', () => {
  const spec = makeEditorSpec()
  render(
    <LayerInspector
      spec={spec}
      selected={{ kind: 'track', trackId: spec.timeline.primaryTrackId }}
      assetNames={assetNames}
      onCommand={vi.fn()}
    />,
  )

  // Nama track video dari fixture — verifikasi dulu nama aslinya:
  // lihat output `makeEditorSpec()` di packages/engine (createDefaultEditSpecV3).
  const primaryName = spec.timeline.tracks.find(
    (track) => track.id === spec.timeline.primaryTrackId,
  )!.name
  expect(screen.getByText(`Track · ${primaryName}`)).toBeVisible()
  expect(screen.getByLabelText('Nama layer')).toBeVisible()
})
