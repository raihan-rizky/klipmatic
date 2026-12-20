// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { PasswordAuthForm } from '@/components/PasswordAuthForm'

const signInWithPassword = vi.fn()
const signUp = vi.fn()
const updateUser = vi.fn()
const getUser = vi.fn()
const refreshSession = vi.fn()

vi.mock('@/lib/supabase/client', () => ({
  supabaseBrowser: () => ({ auth: { signInWithPassword, signUp, updateUser, getUser, refreshSession } }),
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

test('rejects invalid email and mismatched passwords', async () => {
  render(<PasswordAuthForm initialMessage={null} />)

  fireEvent.change(screen.getByLabelText('Alamat email'), {
    target: { value: 'nama@domain' },
  })
  fireEvent.change(screen.getByLabelText('Password'), {
    target: { value: 'password-123' },
  })
  fireEvent.change(screen.getByLabelText('Konfirmasi password'), {
    target: { value: 'password-456' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Daftar' }))

  expect(await screen.findByRole('status')).toHaveTextContent('Masukkan alamat email yang valid.')
  expect(signUp).not.toHaveBeenCalled()
})

test('registers with email and password, then redirects home', async () => {
  signUp.mockResolvedValue({ data: { session: {} }, error: null })
  render(<PasswordAuthForm initialMessage={null} />)

  fireEvent.change(screen.getByLabelText('Alamat email'), {
    target: { value: 'nama@example.com' },
  })
  fireEvent.change(screen.getByLabelText('Password'), {
    target: { value: 'password-123' },
  })
  fireEvent.change(screen.getByLabelText('Konfirmasi password'), {
    target: { value: 'password-123' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Daftar' }))

  await waitFor(() => expect(signUp).toHaveBeenCalledWith({ email: 'nama@example.com', password: 'password-123' }))
  expect(await screen.findByRole('status')).toHaveTextContent('Akun berhasil dibuat.')
})

test('registration links an existing guest before setting a password', async () => {
  const user = { id: 'original', email: 'guest@example.com', is_anonymous: false, email_confirmed_at: 'today' }
  getUser.mockResolvedValueOnce({ data: { user: { id: user.id, is_anonymous: true } } }).mockResolvedValue({ data: { user } })
  updateUser.mockResolvedValue({ data: { user }, error: null })
  refreshSession.mockResolvedValue({ data: { user, session: {} }, error: null })
  render(<PasswordAuthForm initialMessage={null} guestId={user.id} />)
  fireEvent.change(screen.getByLabelText('Alamat email'), { target: { value: user.email } })
  for (const label of ['Password', 'Konfirmasi password']) {
    fireEvent.change(screen.getByLabelText(label), { target: { value: 'password-123' } })
  }
  fireEvent.click(screen.getByRole('button', { name: 'Daftar' }))
  await waitFor(() => expect(updateUser).toHaveBeenCalledWith({ password: 'password-123' }))
  expect(updateUser.mock.calls[0]?.[0]).toEqual({ email: user.email })
  expect(signUp).not.toHaveBeenCalled()
  expect(refreshSession).toHaveBeenCalled()
})

test('logs in with email and password', async () => {
  signInWithPassword.mockResolvedValue({ data: { session: {} }, error: null })
  render(<PasswordAuthForm initialMessage={null} />)

  fireEvent.click(screen.getByRole('button', { name: 'Sudah punya akun? Masuk' }))
  fireEvent.change(screen.getByLabelText('Alamat email'), {
    target: { value: 'nama@example.com' },
  })
  fireEvent.change(screen.getByLabelText('Password'), {
    target: { value: 'password-123' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Masuk' }))

  await waitFor(() =>
    expect(signInWithPassword).toHaveBeenCalledWith({
      email: 'nama@example.com',
      password: 'password-123',
    }),
  )
})

test('includes the editor return address when registration needs confirmation', async () => {
  signUp.mockResolvedValue({ data: { session: null }, error: null })
  render(<PasswordAuthForm initialMessage={null} returnTo="/editor" />)
  fireEvent.change(screen.getByLabelText('Alamat email'), { target: { value: 'editor@example.com' } })
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'password-123' } })
  fireEvent.change(screen.getByLabelText('Konfirmasi password'), { target: { value: 'password-123' } })
  fireEvent.click(screen.getByRole('button', { name: 'Daftar' }))
  await waitFor(() => expect(signUp).toHaveBeenCalled())
  const callback = new URL(signUp.mock.calls[0]![0].options.emailRedirectTo)
  expect(callback.pathname).toBe('/auth/callback')
  expect(callback.searchParams.get('returnTo')).toBe('/editor')
})
