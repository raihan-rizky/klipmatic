import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createConnection } from 'node:net'
import { test } from 'node:test'
import { stageLoopbackProxy } from '../../apps/web/scripts/stage-loopback-proxy.mjs'

async function listen(server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server.address().port
}

test('the staging loopback forwards the Realtime upgrade and a server frame', { timeout: 8000 }, async () => {
  const backend = createServer()
  let handshake
  backend.on('upgrade', (request, socket) => {
    handshake = request.url
    const accept = createHash('sha1').update(request.headers['sec-websocket-key'] +
      '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
      'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n')
    const message = Buffer.from('staged-frame')
    socket.write(Buffer.concat([Buffer.from([0x81, message.length]), message]))
    socket.on('end', () => socket.destroy())
  })
  const backendPort = await listen(backend)
  const reserve = createServer()
  const port = await listen(reserve)
  await new Promise(resolve => reserve.close(resolve))
  const origin = new URL('http://127.0.0.1:' + port)
  const close = await stageLoopbackProxy(origin, 'klipmatic-stage-test-smoke', { hostname: '127.0.0.1', port: backendPort })

  try {
    const ws = new WebSocket('ws://' + origin.host + '/realtime/v1/websocket?apikey=staging-key&vsn=2.0.0')
    const [message] = await once(ws, 'message')
    assert.equal(message.data, 'staged-frame')
    assert.equal(handshake, '/realtime/v1/websocket?apikey=staging-key&vsn=2.0.0')

    const unexpected = createConnection({ host: '127.0.0.1', port })
    await once(unexpected, 'connect')
    unexpected.write('GET /unrelated HTTP/1.1\r\nHost: ' + origin.host +
      '\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n')
    const [response] = await once(unexpected, 'data')
    assert.match(response.toString(), /^HTTP\/1.1 403/)
    unexpected.destroy()
  } finally {
    close()
    backend.close()
  }
})
