// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { LayerGenerationStrip, LayerRowProgress } from '../components/hyperframes/LayerGenerationStrip'
import type { LayerGenerationRun } from '../lib/hyperframes/generationProgress'

afterEach(() => { cleanup(); vi.useRealTimers() })

test('Luna retry stays available alongside the optional personal key', () => {
  const retry = vi.fn()
  render(<LayerGenerationStrip run={{...run,stage:'failed',finishedAt:observedAt,retryable:true}}
    reconnecting={false} observedAt={observedAt} layerNames={{}} selectedId={null} onSelectSlot={() => {}} onRetry={retry}/>)
  expect(screen.getByRole('button',{name:'Retry with my key'})).toBeTruthy()
  fireEvent.click(screen.getByRole('button',{name:'Retry with Luna'}))
  expect(retry).toHaveBeenCalledTimes(1)
  expect(retry).toHaveBeenCalledWith('run')
})

const observedAt = '2026-12-16T10:00:00.000Z'
const run: LayerGenerationRun = {
  runId: 'run', attempt: 1, mode: 'scene', stage: 'generating_layers', queuedAt: '2026-12-16T09:59:24.000Z',
  stageAt: observedAt, finishedAt: null, readyCount: 3, retryable: false,
  slots: [
    { id: 'backdrop', state: 'ready' }, { id: 'grid', state: 'ready' }, { id: 'headline', state: 'ready' },
    { id: 'detail', state: 'skipped', reason: 'group_removed' },
    { id: 'caption', state: 'pending' }, { id: 'rise', state: 'pending', dependencyId: 'caption' },
  ],
  eta: { source: 'luna', receivedAt: observedAt, lowerAt: '2026-12-16T10:00:20.000Z', upperAt: '2026-12-16T10:00:45.000Z' },
}

test('the progress strip shows the observed count and stops guessing after the ETA', () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] })
  const select = vi.fn()
  render(<LayerGenerationStrip run={run} observedAt={observedAt} reconnecting={false}
    layerNames={{ headline: 'Headline', detail: 'Detail' }} selectedId={null} onSelectSlot={select} onRetry={() => {}} />)
  expect(screen.getByText('3 of 6 layers ready')).toBeTruthy()
  expect(screen.getByText('Luna estimates 20–45 s left')).toBeTruthy()
  const announcement = screen.getByText('Luna’s estimate is available.')
  fireEvent.click(screen.getByRole('button', { name: 'Headline, Ready' }))
  expect(select).toHaveBeenCalledWith('headline')
  fireEvent.click(screen.getByRole('button', { name: 'Detail, Skipped' }))
  expect(screen.getByText('The style group was removed.')).toBeTruthy()
  act(() => vi.advanceTimersByTime(10_000))
  expect(screen.getByText('Luna estimates 10–35 s left')).toBeTruthy()
  expect(screen.getByText('Luna’s estimate is available.')).toBe(announcement)
  act(() => vi.advanceTimersByTime(36_000))
  expect(screen.getByText('Still generating')).toBeTruthy()
  expect(screen.queryByText(/Luna estimates .* left/)).toBeNull()
})

test('reconnecting leaves readiness visible and hides the old estimate', () => {
  render(<LayerGenerationStrip run={run} observedAt={observedAt} reconnecting
    layerNames={{}} selectedId={null} onSelectSlot={() => {}} onRetry={() => {}} />)
  expect(screen.getByText('Reconnecting')).toBeTruthy()
  expect(screen.getByText('3 of 6 layers ready')).toBeTruthy()
  expect(screen.getByText('Generating layers')).toBeTruthy()
  expect(screen.queryByText(/Luna estimates .* left/)).toBeNull()
})

test('approved shots remain selectable while Luna repairs an unfinished shot', () => {
  const select = vi.fn()
  const repairRun: LayerGenerationRun = {
    ...run, eta: null, slots: null, shotRepair: { attempt: 2, limit: 3, shots: [
      { id: 'scene-open', name: 'Opening', start: 0, end: 90, state: 'pending' },
      { id: 'scene-close', name: 'Closing', start: 90, end: 300, state: 'ready' },
    ] },
  }
  const props = { observedAt, reconnecting: false, layerNames: {}, selectedId: null,
    onSelectSlot: select, onRetry: () => {} }
  const { rerender } = render(<LayerGenerationStrip {...props} run={repairRun} />)
  expect(screen.getByText('Repairing remaining shots · 2 of 3')).toBeTruthy()
  expect(screen.getByText('1 of 2 shots ready')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Opening, Pending' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Closing, Ready' }))
  expect(select).toHaveBeenCalledWith('scene-close')
  rerender(<LayerGenerationStrip {...props} run={{ ...repairRun, finishedAt: observedAt, stage: 'failed', retryable: true }} />)
  expect(screen.getByRole('button', { name: 'Closing, Ready' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Retry with Luna' })).toBeTruthy()
  expect(screen.queryByText('Repairing remaining shots · 2 of 3')).toBeNull()
})

test('timeline estimates follow their own layer run and end at timeout', () => {
  const headline = { ...run, mode: 'change' as const }
  const logo = { ...run, runId: 'logo', mode: 'new' as const, stage: 'queued' as const, eta: null }
  const { rerender } = render(<>
    <p><LayerRowProgress run={headline} observedAt={observedAt} reconnecting={false} /></p>
    <p><LayerRowProgress run={logo} observedAt={observedAt} reconnecting={false} /></p>
  </>)
  expect(screen.getByText('Luna estimates 20–45 s left')).toBeTruthy()
  expect(screen.getByText('Queued · 36 s elapsed')).toBeTruthy()
  rerender(<p><LayerRowProgress run={{ ...headline, stage: 'timed_out', finishedAt: observedAt }}
    observedAt={observedAt} reconnecting={false} /></p>)
  expect(screen.getByText('Generation timed out')).toBeTruthy()
  expect(screen.queryByText(/Luna estimates .* left/)).toBeNull()
})

test('the displayed range starts at receipt when a read began before the estimate was saved', () => {
  render(<p><LayerRowProgress run={run} observedAt="2026-12-16T09:59:59.900Z" reconnecting={false} /></p>)
  expect(screen.getByText('Luna estimates 20–45 s left')).toBeTruthy()
})
