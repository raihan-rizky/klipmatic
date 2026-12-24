// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { StyleGallery } from '../components/hyperframes/StyleGallery'

afterEach(cleanup)

test.each([
  ['Before & After Split Wipe', 'Pembanding Geser', 'doorless-before-after-ux-slider'],
  ['Red Paper-cut', 'Editorial Cutout', 'editorial-cutout'],
])('finds the published %s style, credits its source and applies its saved ID', (title, name, id) => {
  const apply = vi.fn()
  render(<StyleGallery open value={null} onApply={apply} onClose={() => {}} allowEditableStarters />)
  fireEvent.change(screen.getByLabelText('Cari gaya'), { target: { value: title } })
  expect(screen.queryByText('Gaya tidak ditemukan')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Pilih ' + name }))
  expect(screen.getByRole('link', { name: title }).getAttribute('href')).toContain('/styles/')
  const poster = screen.getByRole('img')
  expect(Number(poster.getAttribute('width'))).toBeGreaterThan(Number(poster.getAttribute('height')))
  fireEvent.click(screen.getByRole('button', { name: 'Apply ' + name }))
  expect(apply).toHaveBeenCalledWith(id)
})

test('searches all starters, handles no matches, and applies the previewed choice', () => {
  const apply = vi.fn()
  render(<StyleGallery open value="blockframe" onApply={apply} onClose={() => {}} />)
  expect(screen.getByText('13 dari 13 gaya')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Cari gaya'), { target: { value: 'no-such-style' } })
  expect(screen.getByText('Gaya tidak ditemukan')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Cari gaya'), { target: { value: 'Cobalt' } })
  fireEvent.click(screen.getByRole('button', { name: 'Pilih Cobalt Grid' }))
  expect(apply).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Gunakan Cobalt Grid' }))
  expect(apply).toHaveBeenCalledWith('cobalt-grid')
})

test('supports category filtering, automatic style and Escape', () => {
  const close = vi.fn()
  const apply = vi.fn()
  render(<StyleGallery open value={null} onApply={apply} onClose={close} />)
  fireEvent.click(screen.getByRole('button', { name: 'Playful' }))
  expect(screen.getByText('2 dari 13 gaya')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Gunakan Auto dari prompt' }))
  expect(apply).toHaveBeenCalledWith(null)
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
  expect(close).toHaveBeenCalled()
})

test('finds a catalog profile through the picker and applies only its style ID', () => {
  const apply = vi.fn()
  render(<StyleGallery open value={null} onApply={apply} onClose={() => {}} allowEditableStarters />)
  expect(screen.getByText('132 gaya 2D')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Cari gaya'), { target: { value: 'Jejak Algoritme' } })
  expect(screen.queryByText('Gaya tidak ditemukan')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Pilih Jejak Algoritme' }))
  fireEvent.click(screen.getByRole('button', { name: 'Apply Jejak Algoritme' }))
  expect(apply).toHaveBeenCalledWith('doorless-algorithm-manim-canvas')
})

test('shows lazy poster thumbnails in the left catalog and keeps a style selectable if its poster fails', () => {
  render(<StyleGallery open value={null} onApply={vi.fn()} onClose={() => {}} allowEditableStarters />)
  const catalog = screen.getByRole('region', { name: 'Gaya animasi 2D' })
  const card = within(catalog).getByRole('button', { name: 'Pilih Pembanding Geser' })
  const poster = card.querySelector('img')!
  expect(poster.getAttribute('src')).toMatch(/^\/style-examples\/doorless-before-after-ux-slider\/.*\.webp$/)
  expect(poster.getAttribute('loading')).toBe('lazy')
  fireEvent.error(poster)
  expect(card.querySelector('img')).toBeNull()
  expect(card.querySelectorAll('i').length).toBeGreaterThan(1)
  fireEvent.click(card)
  expect(card.getAttribute('aria-pressed')).toBe('true')
})
