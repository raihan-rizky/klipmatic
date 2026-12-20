// @vitest-environment jsdom
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import {afterEach,beforeEach,expect,test,vi} from 'vitest'
import {MotionStyleSample} from '../components/hyperframes/MotionStyleSample'
import {CATALOG_PROFILES} from '../../../packages/hyperframes/src/luna-profiles'
const [first,second]=CATALOG_PROFILES

beforeEach(()=>{
  vi.spyOn(HTMLMediaElement.prototype,'play').mockResolvedValue()
  vi.spyOn(HTMLMediaElement.prototype,'pause').mockImplementation(()=>{})
  vi.spyOn(HTMLMediaElement.prototype,'load').mockImplementation(()=>{})
})
afterEach(()=>{cleanup();vi.restoreAllMocks()})

test('loads a still on selection and plays, pauses, resumes and replays the selected sample',async()=>{
  const {container}=render(<MotionStyleSample profile={first!}/>)
  expect(screen.getByRole('img').getAttribute('src')).toContain(first!.id)
  expect(container.querySelector('video[src]')).toBeNull()
  fireEvent.click(screen.getByRole('button',{name:'Putar contoh'}))
  const video=container.querySelector('video')!
  expect(video.getAttribute('src')).toContain(first!.id)
  fireEvent.playing(video)
  fireEvent.click(screen.getByRole('button',{name:'Jeda'}))
  fireEvent.pause(video)
  fireEvent.click(screen.getByRole('button',{name:'Lanjutkan'}))
  fireEvent.ended(video)
  fireEvent.click(screen.getByRole('button',{name:'Putar ulang'}))
  await waitFor(()=>expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(3))
})

test('discards old playback events and restores a retry after a media error',()=>{
  const {container,rerender}=render(<MotionStyleSample profile={first!}/>)
  fireEvent.click(screen.getByRole('button',{name:'Putar contoh'}))
  const old=container.querySelector('video')!
  rerender(<MotionStyleSample profile={second!}/>)
  expect(old.hasAttribute('src')).toBe(false)
  fireEvent.error(old)
  expect(screen.getByRole('img').getAttribute('src')).toContain(second!.id)
  fireEvent.click(screen.getByRole('button',{name:'Putar contoh'}))
  fireEvent.error(container.querySelector('video')!)
  expect(screen.getByRole('button',{name:'Coba lagi'})).toBeTruthy()
  fireEvent.click(screen.getByRole('button',{name:'Coba lagi'}))
  expect(container.querySelector('video')!.getAttribute('src')).toContain(second!.id)
})

test('keeps a readable description and a playable clip when the poster fails',()=>{
  const {container}=render(<MotionStyleSample profile={first!}/>)
  const poster=screen.getByRole('img')
  const description=poster.getAttribute('alt')!
  fireEvent.error(poster)
  expect(screen.getByText(description)).toBeTruthy()
  fireEvent.click(screen.getByRole('button',{name:'Putar contoh'}))
  expect(container.querySelector('video')!.getAttribute('aria-label')).toBe(description)
})
