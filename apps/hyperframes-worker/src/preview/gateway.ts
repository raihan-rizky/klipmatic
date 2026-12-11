import { createServer } from 'node:http'
import { extname } from 'node:path'
import type { Sql } from 'postgres'
import type { ArtifactStorage } from '../storage'
import { verifyBundle, bundleHash } from '../../../../packages/hyperframes/src/server'
import { verifyPreviewCapability, requireSeparatePreviewOrigin, type PreviewCapability } from '../../../../packages/hyperframes/src/previewCapability'
import { trustedFiles, withRuntime } from '../../../hyperframes-renderer/src/trusted'
import { scopedResourcePolicy } from '../../../../packages/hyperframes/src/resourcePolicy'

const mime: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }

function playerDocument(scope: PreviewCapability, width: number, height: number): string {
  const config = JSON.stringify({ nonce: scope.nonce, parentOrigin: scope.parentOrigin }).replaceAll('<', '\\u003c')
  return `<!doctype html><html lang="id"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Preview animasi</title><style>html,body{margin:0;background:#111;overflow:hidden}hyperframes-player{display:block;width:100vw;height:100vh}</style><script src="runtime/player.js"></script></head><body><hyperframes-player id="player" src="index.html" width="${width}" height="${height}" sandbox-origin muted audio-locked assets-loading-ui="none"></hyperframes-player><script>
  const config=${config}; const player=document.getElementById('player');
  window.addEventListener('message',event=>{if(event.source!==parent||event.origin!==config.parentOrigin||event.data?.nonce!==config.nonce)return;const data=event.data;if(data.type==='hf:play')player.play();else if(data.type==='hf:pause')player.pause();else if(data.type==='hf:seek'&&Number.isFinite(data.time)&&data.time>=0&&data.time<=player.duration)player.seek(data.time)});
  setInterval(()=>parent.postMessage({type:'hf:status',nonce:config.nonce,currentTime:player.currentTime||0,duration:player.duration||0,ready:!!(player.ready&&player.painted),playing:!player.paused},config.parentOrigin),200);
  </script></body></html>`
}

export async function createPreviewGateway(sql: Sql, storage: ArtifactStorage, config: { origin: string; appOrigin: string; secret: string }) {
  requireSeparatePreviewOrigin(config.origin, config.appOrigin)
  if (config.secret.length < 32) throw new Error('A preview signing key is required.')
  const trusted = await trustedFiles()
  const cache = new Map<string, { expires: number; files: Promise<Map<string, Buffer>> }>()
  return createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
    if (req.url === '/health') { res.setHeader('Content-Type', 'application/json'); res.end('{"ok":true}'); return }
    if (!['GET', 'HEAD'].includes(req.method ?? '')) { res.writeHead(405); res.end(); return }
    try {
      const matched = /^\/preview\/([A-Za-z0-9_.-]+)\/(.+)$/.exec(req.url ?? '')
      if (!matched) throw new Error()
      const token = matched[1]!
      const scope = verifyPreviewCapability(token, config.secret)
      if (scope.parentOrigin !== config.appOrigin) throw new Error()
      const [revision] = await sql`select source_key from hyperframe_revisions where id = ${scope.revisionId} and project_id = ${scope.projectId} and source_hash = ${scope.sourceHash} and source_status = 'ready'`
      if (!revision) throw new Error()
      const prefix = `/preview/${token}/`
      for (const [key, entry] of cache) if (entry.expires < Date.now()) cache.delete(key)
      let entry = cache.get(token)
      if (!entry) {
        while (cache.size >= 2) cache.delete(cache.keys().next().value!)
        const files = (async () => {
          const bundle = verifyBundle(JSON.parse((await storage.get(String(revision.source_key))).toString('utf8')))
          if (bundleHash(bundle) !== scope.sourceHash) throw new Error()
          const result = new Map(trusted)
          for (const [path, source] of Object.entries(bundle.files)) result.set(path, Buffer.from(path.endsWith('.html') ? withRuntime(source, prefix) : source))
          for (const asset of bundle.assets) result.set(asset.path, Buffer.from(asset.base64, 'base64'))
          result.set('_player.html', Buffer.from(playerDocument(scope, bundle.output.width, bundle.output.height)))
          return result
        })()
        entry = { expires: scope.expires, files }
        cache.set(token, entry)
        void files.catch(() => cache.delete(token))
      }
      const files = await entry.files
      const allow = scopedResourcePolicy(config.origin, prefix, new Set(files.keys()))
      if (!allow(config.origin + req.url)) throw new Error()
      const path = matched[2]!
      const bytes = files.get(path)!
      const root = config.origin + prefix
      res.setHeader('Content-Security-Policy', `default-src 'none'; script-src ${root} 'unsafe-inline'; style-src ${root} 'unsafe-inline'; img-src ${root}; font-src ${root}; connect-src ${root}; frame-src ${root}; object-src 'none'; base-uri 'none'; form-action 'none'${path === '_player.html' ? `; frame-ancestors ${config.appOrigin}` : ''}${path.endsWith('.html') ? '; sandbox allow-scripts' : ''}`)
      res.setHeader('Content-Type', mime[extname(path)] ?? 'application/octet-stream')
      res.setHeader('Content-Length', bytes.length)
      res.end(req.method === 'HEAD' ? undefined : bytes)
    } catch { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Preview tidak tersedia. Muat ulang preview dari project.') }
  })
}
