// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { AppShell } from '@/components/AppShell'

test('the studio navigation reaches real sections and restores focus when dismissed', () => {
  render(<AppShell><h1>Konten</h1></AppShell>)
  expect(screen.getByRole('link', { name: /Klipmatic/i })).toHaveAttribute('href', '/')
  expect(screen.getByRole('navigation', { name: 'Navigasi utama' })).toBeVisible()
  for (const [label, href] of Object.entries({
    'Cara kerja': '/#cara-kerja', 'Pustaka gaya': '/#gaya', 'How To Use': '/#how-to-use', 'Buat klip': '/#url-video',
    'Buka editor': '/editor', 'Riwayat': '/projects', 'API Key': '/settings/keys', 'Akun': '/login',
  })) expect(screen.getByRole('link', { name: label })).toHaveAttribute('href', href)
  const menu = screen.getByRole('button', { name: 'Menu' })
  fireEvent.click(menu)
  expect(menu).toHaveAttribute('aria-expanded', 'true')
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(menu).toHaveAttribute('aria-expanded', 'false')
  expect(menu).toHaveFocus()
  expect(screen.getByRole('main')).toContainElement(screen.getByRole('heading', { name: 'Konten' }))
})
