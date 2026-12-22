import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { installRealtimeProbe } from '../../apps/web/scripts/staged-realtime-socket.mjs'

test('the editor retains its real subscription and receives only the released terminal frame', () => {
  const original = globalThis.window
  class Socket extends EventTarget {
    constructor(url) {
      super()
      this.url = String(url)
    }
  }

  globalThis.window = {
    WebSocket: Socket,
    setInterval: () => 2,
    clearTimeout: () => {},
    setTimeout: () => 1,
  }
  try {
    const projectId = 'fixture-project'
    const jobId = 'fixture-job'
    const topic = 'realtime:layer-jobs:fixture-revision'
    const settings = {
      stagingOrigin: 'http://127.0.0.1:3107',
      bundleOrigin: 'https://app.example',
      anonKey: 'staging-public-key',
      projectId, jobId, topic,
    }
    installRealtimeProbe(settings)
    const probe = window.klipmaticRealtimeProbe
    assert.equal(window.setInterval(() => {}, 2000), 1)
    assert.equal(probe.pausedPolls, 1)

    assert.throws(() => new window.WebSocket('wss://other.example/realtime/v1/websocket?apikey=prod'))
    const socket = new window.WebSocket('wss://app.example/realtime/v1/websocket?apikey=prod&vsn=2.0.0')
    assert.equal(socket.url, 'ws://127.0.0.1:3107/realtime/v1/websocket?apikey=staging-public-key&vsn=2.0.0')
    const delivered = []
    socket.addEventListener('message', event => delivered.push(JSON.parse(event.data)))
    const send = message => socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }))
    const frame = (record, type = 'UPDATE') => ({
      topic, event: 'postgres_changes', payload: { data: { schema: 'public', table: 'jobs', type, record } },
    })
    send({ topic, event: 'system', payload: { extension: 'postgres_changes', status: 'ok' } })
    assert.equal(probe.subscribed, true)
    send(frame({ project_id: projectId, id: jobId, status: 'running' }))
    send(frame({ project_id: projectId, id: 'other', status: 'done' }))
    send(frame({ project_id: projectId, id: jobId, status: 'done' }, 'INSERT'))
    assert.equal(probe.terminal, false)
    assert.equal(delivered.length, 1)
    assert.throws(() => probe.release())
    const matching = frame({ project_id: projectId, id: jobId, status: 'done' })
    const terminal = ['1', '2', topic, matching.event, matching.payload]
    send(terminal)
    assert.equal(probe.terminal, true)
    assert.equal(delivered.length, 1)
    probe.release()
    assert.deepEqual(delivered, [{ topic, event: 'system', payload: { extension: 'postgres_changes', status: 'ok' } }, terminal])
    assert.throws(() => probe.release())
  } finally {
    globalThis.window = original
  }
})
