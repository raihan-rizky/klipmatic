// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { STARTERS } from '@klipmatic/hyperframes/catalogue'
import Home from '@/app/page'
import { DURATION, EXPORT_PREVIEW_TIME, FRAME_PITCH, PORTRAIT_FRACTION, STAGE_SECONDS, frameAt } from '@/components/home/transport/state'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
afterEach(cleanup)

test('the homepage gives first-time editors both ways to start', () => {
  render(<Home />)
  const hero = within(screen.getByRole('region', { name: 'Buat video dari prompt.' }))
  expect(hero.getByText('Mulai dari ide atau link, meski baru pertama kali edit video.')).toBeVisible()
  expect(hero.getByRole('link', { name: 'Mulai dari prompt' })).toHaveAttribute('href', '/editor')
  expect(hero.getByRole('textbox', { name: 'Link video' })).toBeVisible()
  expect(hero.getByRole('button', { name: 'Cari klip terbaik' })).toBeVisible()
})

test('switching motion graphics keeps the prompt, composition code, and preview in sync', async () => {
  const user = userEvent.setup()
  render(<Home />)
  const section = screen.getByRole('region', { name: 'Dari prompt ke video' })
  const guide = within(section)
  expect(section).toHaveAttribute('id', 'cara-buat-video')
  expect(guide.getByText('9:16')).toBeVisible()
  const flow = within(guide.getByRole('list', { name: 'Alur pembuatan video' }))
  expect(flow.getAllByRole('listitem').map(item => item.textContent)).toEqual(['Prompt', 'Kode AI', 'HyperFrames', 'MP4'])
  expect(guide.getByRole('img', { name: 'Pratinjau Tipografi kinetik' })).toBeVisible()
  expect(guide.getByText(/"effect": "rise"/)).toBeVisible()

  await user.click(guide.getByRole('button', { name: 'Grafik batang' }))
  expect(guide.getByRole('button', { name: 'Grafik batang' })).toHaveAttribute('aria-pressed', 'true')
  expect(guide.getByRole('img', { name: 'Pratinjau Grafik batang' })).toBeVisible()
  expect(guide.getByText(/"targetId": "batang-4"/)).toBeVisible()
  expect(guide.getByRole('link', { name: 'Buka editor video' })).toHaveAttribute('href', '/editor')

  const prompt = guide.getByText(/Animasikan empat batang/)
  await user.click(guide.getByRole('button', { name: 'Salin prompt' }))
  expect(await guide.findByText('Prompt tersalin. Tempel di Project prompt.')).toBeVisible()
  expect(await navigator.clipboard.readText()).toBe(prompt.textContent)

  await user.click(guide.getByRole('button', { name: 'Bauhaus 3D' }))
  expect(guide.getByRole('button', { name: 'Bauhaus 3D' })).toHaveAttribute('aria-pressed', 'true')
  expect(guide.getByRole('img', { name: 'Pratinjau Bauhaus 3D' })).toBeVisible()
  expect(guide.getByRole('heading', { name: 'Potongan kode demo WebGL' })).toBeVisible()
  expect(guide.getByText(/"turns": 1/)).toBeVisible()
  expect(guide.getByRole('button', { name: 'Bauhaus Shapes' })).toBeVisible()
})

test('visitors can compare the source clip with an opening title made from a prompt', () => {
  render(<Home />)
  const example = within(screen.getByRole('region', { name: 'Contoh edit klip dengan prompt' }))
  expect(example.getByText('Tambahkan judul pembuka “Sebelum fajar.”')).toBeVisible()
  const original = example.getByRole('button', { name: 'Klip asli' })
  const edited = example.getByRole('button', { name: 'Dengan judul' })
  expect(edited).toHaveAttribute('aria-pressed', 'true')
  expect(example.getByRole('img', { name: 'Klip dengan judul Sebelum fajar.' })).toBeVisible()
  fireEvent.click(original)
  expect(original).toHaveAttribute('aria-pressed', 'true')
  expect(edited).toHaveAttribute('aria-pressed', 'false')
  expect(example.getByRole('img', { name: 'Klip asli, matahari terbit di pegunungan' })).toBeVisible()
  fireEvent.click(edited)
  expect(example.getByRole('img', { name: 'Klip dengan judul Sebelum fajar.' })).toBeVisible()
})

test('selecting a workflow stage holds its frame and explains the action', () => {
  render(<Home />)
  const output = screen.getByRole('button', { name: 'Ekspor' })
  fireEvent.click(output)
  expect(output).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByText(/Atur crop 9:16 dan caption/)).toBeVisible()
  expect(screen.getByRole('button', { name: 'Putar simulasi' })).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Sumber' }))
  expect(screen.getByRole('button', { name: 'Sumber' })).toHaveAttribute('aria-pressed', 'true')
})

test('every available starter has one keyboard link and the reel wraps in both directions', () => {
  render(<Home />)
  const links = screen.getAllByRole('link', { name: /Buka editor dengan gaya/ })
  expect(links).toHaveLength(STARTERS.length)
  links.forEach((link, i) => expect(link).toHaveAttribute('href', '/editor?starter=' + STARTERS[i]!.id))
  fireEvent.click(screen.getByRole('button', { name: 'Gaya sebelumnya' }))
  const controls = screen.getByRole('group', { name: 'Kontrol pustaka gaya' })
  expect(controls).toHaveTextContent(STARTERS.length + ' / ' + STARTERS.length)
  fireEvent.click(screen.getByRole('button', { name: 'Gaya berikutnya' }))
  expect(controls).toHaveTextContent('01 / ' + STARTERS.length)
})

test('the reel plays and holds one style independently of the editor links', () => {
  render(<Home />)
  const reel = screen.getByRole('region', { name: /Pustaka gaya/ })
  const buttons = within(reel).getAllByRole('button', { name: /pratinjau/ })
  expect(buttons).toHaveLength(STARTERS.length)
  buttons.forEach(button => expect(button).toHaveAttribute('tabindex', '0'))
  reel.querySelectorAll('[aria-hidden="true"][data-reel-card] :is(button,a)').forEach(control => {
    expect(control).toHaveAttribute('tabindex', '-1')
  })
  const preview = (action: string, name: string) => within(reel).getByRole('button', { name: action + ' pratinjau ' + name })
  fireEvent.click(preview('Putar', 'BlockFrame'))
  expect(reel.querySelector('[data-preview="playing"]')).toHaveAttribute('data-motion', 'block')
  fireEvent.click(preview('Jeda', 'BlockFrame'))
  const held = reel.querySelector('[data-preview="paused"]')
  fireEvent.click(preview('Lanjutkan', 'BlockFrame'))
  expect(held).toHaveAttribute('data-preview', 'playing')
  fireEvent.click(preview('Putar', 'Daisy Days'))
  expect(reel.querySelectorAll('[data-preview]')).toHaveLength(1)
  expect(reel.querySelector('[data-preview]')).toHaveAttribute('data-motion', 'daisy')
  expect(preview('Jeda', 'Daisy Days').closest('a')).toBeNull()
  expect(within(reel).getByRole('link', { name: 'Buka editor dengan gaya Daisy Days' })).toHaveAttribute('href', '/editor?starter=daisy-days')
})

test('a preview picked on the loop seam stays on the accessible original', () => {
  render(<Home />)
  const reel = screen.getByRole('region', { name: /Pustaka gaya/ })
  fireEvent.click(within(reel).getByRole('button', { name: 'Gaya sebelumnya' }))
  fireEvent.click(reel.querySelector('[data-reel-card="-1"] button')!)
  const last = reel.querySelector('[data-reel-card="' + (STARTERS.length - 1) + '"]')!
  expect(last).not.toHaveAttribute('aria-hidden')
  expect(last.querySelector('button')).toHaveFocus()
  expect(last.querySelector('[data-preview]')).toHaveAttribute('data-preview', 'playing')
  expect(reel.querySelectorAll('[data-preview]')).toHaveLength(1)
})

test('reduced motion leaves all styles still until a preview is requested', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  try {
    render(<Home />)
    const reel = screen.getByRole('region', { name: /Pustaka gaya/ })
    expect(reel.querySelector('[data-preview]')).toBeNull()
    fireEvent.click(within(reel).getByRole('button', { name: 'Putar pratinjau Code Editorial' }))
    expect(reel.querySelector('[data-preview="playing"]')).toHaveAttribute('data-motion', 'code')
  } finally {
    vi.unstubAllGlobals()
  }
})

test('How To Use switches between the clipping and prompt workflows and points to each starting control', () => {
  render(<Home />)
  const guide = within(screen.getByRole('region', { name: 'How To Use' }))
  expect(guide.getByRole('radio', { name: 'Dari prompt' })).toBeChecked()
  expect(guide.getByRole('list')).toHaveTextContent('Generate preview')
  expect(guide.getByRole('link', { name: 'Mulai dari prompt' })).toHaveAttribute('href', '/editor')
  expect(guide.queryByText('Edit klip')).not.toBeInTheDocument()
  fireEvent.click(guide.getByRole('radio', { name: 'Dari link video' }))
  expect(guide.getByRole('link', { name: 'Tempel link video' })).toHaveAttribute('href', '#url')
  expect(guide.getByRole('list')).toHaveTextContent('Edit klip')
  expect(guide.getByRole('list')).toHaveTextContent('Add generated scene')
  expect(guide.getByRole('list')).toHaveTextContent('Ekspor MP4')
})

test('the six guide illustrations follow the selected route and keep a manual pause across switches', () => {
  render(<Home />)
  const guide = within(screen.getByRole('region', { name: 'How To Use' }))
  const list = guide.getByRole('list')
  const cues = () => Array.from(list.querySelectorAll('[data-guide-cue]'), el => el.getAttribute('data-guide-cue'))
  expect(cues()).toEqual(['prompt', 'swatches', 'timeline'])
  expect(list).toHaveAttribute('data-cues-running', 'true')
  fireEvent.click(guide.getByRole('button', { name: 'Jeda animasi langkah' }))
  expect(list).toHaveAttribute('data-cues-running', 'false')
  fireEvent.click(guide.getByRole('radio', { name: 'Dari link video' }))
  expect(cues()).toEqual(['link', 'transcript', 'crop'])
  expect(list).toHaveAttribute('data-cues-running', 'false')
  fireEvent.click(guide.getByRole('button', { name: 'Putar animasi langkah' }))
  expect(list).toHaveAttribute('data-cues-running', 'true')
})

test('guide steps advance in order and a pressed illustration repeats until released', () => {
  render(<Home />)
  const guide = within(screen.getByRole('region', { name: 'How To Use' }))
  fireEvent.click(guide.getByRole('radio', { name: 'Dari link video' }))
  const list = guide.getByRole('list')
  const current = () => list.querySelector('[data-guide-current="true"] [data-guide-cue]')!
  // React uses the prefixed event in DOMs without an AnimationEvent constructor.
  const iteration = typeof window.AnimationEvent === 'function' ? 'animationiteration' : 'webkitAnimationIteration'
  const finishPass = () => fireEvent(current(), new Event(iteration, { bubbles: true }))
  const repeat = guide.getByRole('button', { name: 'Ulangi langkah Rapikan potongan' })
  finishPass()
  expect(current()).toHaveAttribute('data-guide-cue', 'transcript')
  fireEvent.click(repeat)
  expect(repeat).toHaveAttribute('aria-pressed', 'true')
  finishPass()
  expect(current()).toHaveAttribute('data-guide-cue', 'crop')
  fireEvent.click(repeat)
  expect(repeat).toHaveAttribute('aria-pressed', 'false')
  expect(current()).toHaveAttribute('data-guide-cue', 'transcript')
  finishPass()
  finishPass()
  expect(current()).toHaveAttribute('data-guide-cue', 'link')
})

test('repeating a guide step is explicit under reduced motion and leaves the sequence paused', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  try {
    render(<Home />)
    const guide = within(screen.getByRole('region', { name: 'How To Use' }))
    fireEvent.click(guide.getByRole('radio', { name: 'Dari link video' }))
    const list = guide.getByRole('list')
    const first = guide.getByRole('button', { name: 'Ulangi langkah Masukkan link' })
    const second = guide.getByRole('button', { name: 'Ulangi langkah Pilih sorotan' })
    expect(list).toHaveAttribute('data-cues-running', 'false')
    fireEvent.click(first)
    fireEvent.click(second)
    expect(first).toHaveAttribute('aria-pressed', 'false')
    expect(second).toHaveAttribute('aria-pressed', 'true')
    expect(list).toHaveAttribute('data-cues-running', 'true')
    fireEvent.click(guide.getByRole('button', { name: 'Jeda animasi langkah' }))
    expect(list).toHaveAttribute('data-cues-running', 'false')
    fireEvent.click(guide.getByRole('button', { name: 'Putar animasi langkah' }))
    expect(second).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(second)
    expect(list).toHaveAttribute('data-cues-running', 'false')
    fireEvent.click(first)
    fireEvent.click(guide.getByRole('radio', { name: 'Dari prompt' }))
    expect(list.querySelector('[aria-pressed="true"]')).toBeNull()
    expect(list).toHaveAttribute('data-cues-running', 'false')
  } finally {
    vi.unstubAllGlobals()
  }
})

test('framing the portrait holds the export preview and remembers the crop across stages', () => {
  render(<Home />)
  const crop = screen.getByRole('slider', { name: 'Geser bingkai 9:16' })
  const panel = screen.getByRole('region', { name: 'Cara potong klip' })
  const left = () => parseFloat(panel.style.getPropertyValue('--crop-left')) / 100
  fireEvent.change(crop, { target: { value: '100' } })
  expect(left()).toBeCloseTo(1 - PORTRAIT_FRACTION)
  expect(screen.getByRole('button', { name: 'Ekspor' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByRole('button', { name: 'Putar simulasi' })).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Sumber' }))
  expect(left()).toBe(0)
  fireEvent.click(screen.getByRole('button', { name: 'Ekspor' }))
  expect(left()).toBeCloseTo(1 - PORTRAIT_FRACTION)
  fireEvent.change(crop, { target: { value: '0' } })
  expect(left()).toBe(0)
})

test('the crop frame follows the film and releases a portrait clip before the reel loops', () => {
  const start = frameAt(0, 1)
  const fed = frameAt(STAGE_SECONDS, 1)
  const end = frameAt(DURATION, 1)
  const exported = frameAt(EXPORT_PREVIEW_TIME, 1)
  expect(fed.clip.origin[0] - start.clip.origin[0]).toBeCloseTo(FRAME_PITCH)
  expect(fed.clip.origin[2]).toBeCloseTo(start.clip.origin[2])
  expect(exported.cropWidth).toBeCloseTo(PORTRAIT_FRACTION)
  expect(exported.cropLeft).toBeCloseTo(1 - PORTRAIT_FRACTION)
  expect(exported.clip.width / exported.clip.height).toBeCloseTo(9 / 16)
  expect(exported.clip.origin[2]).toBeGreaterThan(fed.clip.origin[2])
  expect(exported.clip.pitch).toBeLessThan(0)
  expect(end.rollerAngle - start.rollerAngle).toBeCloseTo(2 * Math.PI)
  expect(end.cropWidth).toBe(start.cropWidth)
  expect(end.cropLeft).toBe(start.cropLeft)
  expect(end.gate).toBe(start.gate)
})

test('a source image that already failed before hydration disables framing', () => {
  const complete = vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(true)
  try {
    render(<Home />)
    expect(screen.getByRole('slider', { name: 'Geser bingkai 9:16' })).toBeDisabled()
    expect(screen.getByRole('img', { name: 'Gambar contoh belum tersedia.' })).toBeVisible()
  } finally {
    complete.mockRestore()
  }
})
