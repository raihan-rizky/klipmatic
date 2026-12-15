import { createServer, request } from 'node:http'

export async function stageLoopbackProxy(origin, bucket) {
  if (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1' || !origin.port || !/^klipmatic-stage-[a-z0-9-]+-smoke$/.test(bucket)) {
    throw new Error('The browser fixture requires a private staging origin and bucket.')
  }
  const server = createServer((incoming, outgoing) => {
    const path = incoming.url
    if (!path.startsWith('/') || path.startsWith('//') || incoming.headers.host !== origin.host) {
      outgoing.writeHead(403).end()
      return
    }
    const isObject = path.startsWith(`/${bucket}/`)
    const upstream = request({ hostname: isObject ? 'minio' : 'edge', port: isObject ? 9000 : 80,
      path: incoming.url, method: incoming.method, headers: { ...incoming.headers, host: origin.host } }, response => {
      outgoing.writeHead(response.statusCode, response.headers)
      response.pipe(outgoing)
    })
    upstream.on('error', () => { if (!outgoing.headersSent) outgoing.writeHead(502); outgoing.end() })
    incoming.pipe(upstream)
  })
  server.on('connect', (_request, socket) => socket.destroy())
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(Number(origin.port), origin.hostname, resolve)
  })
  return () => { server.closeAllConnections(); server.close() }
}
