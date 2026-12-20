// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { ModelPicker } from '../components/ModelPicker'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })
test('selects an exact fetched ID without a generation request', async () => {
  const change = vi.fn()
  const fetcher = vi.fn().mockResolvedValue({ok:true,json:async()=>({models:[{id:'Gateway/Exact',label:'Friendly'}]})})
  vi.stubGlobal('fetch',fetcher)
  render(<ModelPicker credential={{keyId:'saved'}} model="" onChange={change}/>)
  fireEvent.click(screen.getByRole('button',{name:'Fetch models'}))
  const list = await screen.findByRole('option',{name:'Friendly · Gateway/Exact'})
  fireEvent.change(list.parentElement!,{target:{value:'Gateway/Exact'}})
  expect(change).toHaveBeenCalledWith('Gateway/Exact')
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(fetcher.mock.calls[0]![0]).toBe('/api/keys/models')
  expect(JSON.parse(fetcher.mock.calls[0]![1].body)).toEqual({keyId:'saved'})
})

test('drops a late result after a key change', async () => {
  let resolve!: (value:unknown) => void
  vi.stubGlobal('fetch',vi.fn(() => new Promise(done => {resolve=done})))
  const view = render(<ModelPicker credential={{keyId:'first'}} model="manual" onChange={()=>{}}/>)
  fireEvent.click(screen.getByRole('button',{name:'Fetch models'}))
  view.rerender(<ModelPicker credential={{keyId:'second'}} model="manual" onChange={()=>{}}/>)
  await act(async()=>resolve({ok:true,json:async()=>({models:[{id:'Private',label:'Private'}]})}))
  expect(screen.queryByText('Private')).toBeNull()
  expect((screen.getByLabelText('Model ID') as HTMLInputElement).value).toBe('manual')
})
