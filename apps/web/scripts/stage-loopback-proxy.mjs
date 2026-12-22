import { createServer, request } from 'node:http'

export async function stageLoopbackProxy(origin, bucket, edge = { hostname: 'edge', port: 80 }) {
  if (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1' || !origin.port || !/^klipmatic-stage-[a-z0-9-]+-smoke$/.test(bucket)) {
    throw new Error('The browser fixture requires a private staging origin and bucket.')
  }
  const sockets = new Set()
  const server = createServer((incoming, outgoing) => {
    const path = incoming.url
    if (!path.startsWith('/') || path.startsWith('//') || incoming.headers.host !== origin.host) {
      outgoing.writeHead(403).end()
      return
    }
    const isObject = path.startsWith('/' + bucket + '/')
    const upstream = request({
      ...(isObject ? { hostname: 'minio', port: 9000 } : edge),
      path, method: incoming.method, headers: { ...incoming.headers, host: origin.host },
    }, response => {
      outgoing.writeHead(response.statusCode, response.headers)
      response.pipe(outgoing)
    })
    upstream.on('error', () => { if (!outgoing.headersSent) outgoing.writeHead(502); outgoing.end() })
    incoming.pipe(upstream)
  })
  server.on('connect', (_request, socket) => socket.destroy())
  server.on('upgrade', (incoming, socket, head) => {
    if (incoming.method !== 'GET' || incoming.headers.host !== origin.host ||
        incoming.headers.upgrade?.toLowerCase() !== 'websocket' ||
        incoming.url.split('?')[0] !== '/realtime/v1/websocket') {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return
    }
    const upstream = request({ ...edge, path: incoming.url, headers: incoming.headers })
    sockets.add(socket)
    socket.once('error', () => socket.destroy())
    socket.once('close', () => {
      sockets.delete(socket)
      upstream.destroy()
    })
    upstream.once('error', () => socket.destroy())
    upstream.once('response', response => {
      response.resume()
      socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n')
    })
    upstream.once('upgrade', (response, backend, backendHead) => {
      backend.once('error', () => socket.destroy())
      backend.once('close', () => socket.destroy())
      socket.once('close', () => backend.destroy())
      const headers = []
      for (let index = 0; index < response.rawHeaders.length; index += 2) {
        headers.push(response.rawHeaders[index] + ': ' + response.rawHeaders[index + 1])
      }
      socket.write('HTTP/1.1 101 Switching Protocols\r\n' + headers.join('\r\n') + '\r\n\r\n')
      if (backendHead.length) socket.write(backendHead)
      if (head.length) backend.write(head)
      socket.pipe(backend).pipe(socket)
    })
    upstream.end()
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(Number(origin.port), origin.hostname, resolve)
  })
  return () => {
    for (const socket of sockets) socket.destroy()
    server.closeAllConnections()
    server.close()
  }
}
