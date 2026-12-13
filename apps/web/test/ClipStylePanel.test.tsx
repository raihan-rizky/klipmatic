// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { ClipStylePanel } from '@/components/editor/ClipStylePanel'

afterEach(cleanup)

test('can audition a frame with ordinary captions and apply the selected graphics', () => {
  const preview = vi.fn()
  const apply = vi.fn()
  render(<ClipStylePanel
    suggestion={{ presetId: 'word-wipe', hook: 'Cara mengedit video' }}
    duration={45}
    auditioning={false}
    onPreview={preview}
    onCancel={vi.fn()}
    onApply={apply}
  />)
  fireEvent.click(screen.getByText('Gaya klip'))
  fireEvent.change(screen.getByLabelText('Gaya caption'), { target: { value: '' } })
  fireEvent.change(screen.getByLabelText('Bingkai video'), { target: { value: 'device-phone' } })
  fireEvent.click(screen.getByLabelText('Efek film'))
  fireEvent.click(screen.getByRole('button', { name: 'Pratinjau gaya' }))
  const treatment = {
    presetId: null,
    frameId: 'device-phone',
    deviceFit: 'contain',
    film: true,
    hook: '',
  }
  expect(preview).toHaveBeenCalledWith(expect.objectContaining(treatment))
  expect(apply).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Terapkan' }))
  expect(apply).toHaveBeenCalledWith(expect.objectContaining(treatment))
})

test('keeps a speaker label inside the edit when its typed start exceeds the duration', () => {
  const preview = vi.fn()
  const apply = vi.fn()
  render(<ClipStylePanel
    suggestion={{ presetId: 'word-wipe', hook: 'Cara mengedit video' }}
    duration={8}
    auditioning={false}
    onPreview={preview}
    onCancel={vi.fn()}
    onApply={apply}
  />)
  fireEvent.click(screen.getByText('Gaya klip'))
  fireEvent.click(screen.getByText('Label pembicara'))
  fireEvent.change(screen.getByLabelText('Nama'), { target: { value: 'Pembicara' } })
  fireEvent.change(screen.getByLabelText('Mulai label (detik)'), { target: { value: '20' } })
  const speaker = { name: 'Pembicara', role: '', start: 5, duration: 3 }
  fireEvent.click(screen.getByRole('button', { name: 'Pratinjau gaya' }))
  expect(preview).toHaveBeenCalledWith(expect.objectContaining({ speaker }))
  fireEvent.click(screen.getByRole('button', { name: 'Terapkan' }))
  expect(apply).toHaveBeenCalledWith(expect.objectContaining({ speaker }))
})
