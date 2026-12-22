// Runs before the application scripts in the isolated editor tab.
export function installRealtimeProbe({ stagingOrigin, bundleOrigin, anonKey, topic, projectId, jobId, ownerId }) {
  const NativeSocket = window.WebSocket
  const setInterval = window.setInterval.bind(window)
  const expectedOrigins = [stagingOrigin, bundleOrigin].map(origin => origin.replace(/^http/, 'ws'))
  const observations = {
    opened: 0, closed: 0, joins: 0, ownerJoins: 0, ownerRefreshes: 0,
    binaryFrames: 0, channelFrames: 0, subscriptionErrors: 0, changes: 0, matchingJob: 0,
  }
  const state = { subscribed: false, terminal: false, pausedPolls: 0, observations }
  window.klipmaticRealtimeProbe = state

  function frameParts(data) {
    if (typeof data !== 'string') return []
    try {
      const frame = JSON.parse(data)
      return Array.isArray(frame) ? frame.slice(2) : [frame?.topic, frame?.event, frame?.payload]
    } catch {
      return []
    }
  }

  function isOwnerToken(token) {
    if (!ownerId || typeof token !== 'string') return false
    try {
      const body = token.split('.')[1].replaceAll('-', '+').replaceAll('_', '/')
      const claims = JSON.parse(atob(body))
      return claims.role === 'authenticated' && claims.sub === ownerId
    } catch {
      return false
    }
  }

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

      this.addEventListener('open', () => { observations.opened += 1 })
      this.addEventListener('close', () => { observations.closed += 1 })
      this.addEventListener('message', event => {
        if (typeof event.data !== 'string') observations.binaryFrames += 1
        // Phoenix v2 uses an array. Keep the exact original frame for delivery.
        const [channel, kind, payload] = frameParts(event.data)
        if (channel !== topic) return
        observations.channelFrames += 1
        if (kind === 'system' && payload?.extension === 'postgres_changes') {
          if (payload.status === 'ok') state.subscribed = true
          else observations.subscriptionErrors += 1
        }
        if (kind !== 'postgres_changes' || released) return

        event.stopImmediatePropagation()
        observations.changes += 1
        const change = payload?.data
        if (change?.record?.id === jobId) observations.matchingJob += 1
        if (change?.schema === 'public' && change.table === 'jobs' && change.type === 'UPDATE' &&
            change.record?.project_id === projectId && change.record.id === jobId && change.record.status === 'done') {
          held = { socket: this, data: event.data, origin: event.origin }
          state.terminal = true
        }
      }, { capture: true })
    }

    send(data) {
      const [channel, kind, payload] = frameParts(data)
      if (channel === topic && kind === 'phx_join') {
        observations.joins += 1
        if (isOwnerToken(payload?.access_token)) observations.ownerJoins += 1
      }
      if (channel === topic && kind === 'access_token' && isOwnerToken(payload?.access_token)) {
        observations.ownerRefreshes += 1
      }
      return super.send(data)
    }
  }
}
