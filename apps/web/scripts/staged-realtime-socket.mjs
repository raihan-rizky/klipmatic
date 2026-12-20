// Runs before the application scripts in the isolated editor tab.
export function installRealtimeProbe({ stagingOrigin, bundleOrigin, anonKey, topic, projectId, jobId }) {
  const NativeSocket = window.WebSocket
  const setInterval = window.setInterval.bind(window)
  const expectedOrigins = [stagingOrigin, bundleOrigin].map(origin => origin.replace(/^http/, 'ws'))
  const state = { subscribed: false, terminal: false, pausedPolls: 0 }
  window.klipmaticRealtimeProbe = state

  // Preserve a valid timer ID for the application's cleanup. Freeze only
  // the interval used by useLayerEditor, leaving heartbeats and retries live.
  window.setInterval = (callback, delay, ...args) => {
    if (delay !== 2000) return setInterval(callback, delay, ...args)
    state.pausedPolls += 1
    return window.setTimeout(() => {}, 2_147_483_647)
  }

  let held
  let released = false
  state.release = () => {
    if (!held || released) throw new Error('The matching terminal Realtime frame was not held.')
    released = true
    const { socket, data, origin } = held
    held = undefined
    socket.dispatchEvent(new MessageEvent('message', { data, origin }))
  }

  window.WebSocket = class extends NativeSocket {
    constructor(url, ...options) {
      const target = new URL(String(url))
      if (!expectedOrigins.includes(target.origin) || target.pathname !== '/realtime/v1/websocket') {
        throw new Error('Unexpected WebSocket in the staged editor.')
      }
      const local = new URL(target.pathname + target.search, expectedOrigins[0])
      local.searchParams.set('apikey', anonKey)
      super(local, ...options)

      this.addEventListener('message', event => {
        if (typeof event.data !== 'string') return
        let frame
        try { frame = JSON.parse(event.data) }
        catch { return }
        // Phoenix v2 uses an array. Keep the exact original frame for delivery.
        const [channel, kind, payload] = Array.isArray(frame)
          ? frame.slice(2) : [frame.topic, frame.event, frame.payload]
        if (channel !== topic) return
        if (kind === 'system' && payload?.extension === 'postgres_changes' && payload.status === 'ok') {
          state.subscribed = true
        }
        if (kind !== 'postgres_changes' || released) return

        event.stopImmediatePropagation()
        const change = payload?.data
        if (change?.schema === 'public' && change.table === 'jobs' && change.type === 'UPDATE' &&
            change.record?.project_id === projectId && change.record.id === jobId && change.record.status === 'done') {
          held = { socket: this, data: event.data, origin: event.origin }
          state.terminal = true
        }
      }, { capture: true })
    }
  }
}
