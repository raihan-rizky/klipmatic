import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { mkdtemp, readFile, rm, stat, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fetch, Agent } from 'undici';
import { startSession } from './browser.mjs';
import { launchMcp } from './mcp.mjs';
import { SessionError } from './proxy.mjs';
import { probeResolvedMedia } from './verify-media.mjs';

const args = process.argv.slice(2);
const mode = args[args.indexOf('--mode') + 1];
const sourceUrl = args[args.indexOf('--source-url') + 1];
const slowResources = args.includes('--slow-resources');
if (!['local', 'cliproxy'].includes(mode)) throw new Error('Use --mode local or --mode cliproxy');
const root = await mkdtemp(join(tmpdir(), 'klipmatic-runtime-verifier-'));
const sessions = [];
const servers = [];
const report = { mode, ok: false, node: process.version, mcp: '1.16.0', sessions: 0 };
async function observedMcp(options) {
  const client = await launchMcp(options);
  return { close: client.close, async tool(name, args, timeout) {
    const result = await client.tool(name, args, timeout);
    if (name === 'navigate_page') {
      const text = (result?.content ?? []).filter(item => item.type === 'text').map(item => item.text).join('\n');
      (report.navigations ??= []).push({
        target: args.url === sourceUrl || args.url.endsWith('/source') ? 'source' : 'egress',
        outcome: text.includes('Successfully navigated') ? 'loaded' : /timeout|timed out/i.test(text) ? 'timeout' : 'failed',
        networkError: text.match(/net::(ERR_[A-Z_]{1,60})/)?.[1] ?? null,
      });
    }
    return result;
  } };
}
const started = Date.now();
const resources = { peakProcessRssBytes: 0, peakProfileBytes: 0, peakCgroupBytes: 0 };
async function directoryBytes(path) {
  let bytes = 0;
  for (const item of await readdir(path, { withFileTypes: true }).catch(() => [])) {
    const child = join(path, item.name);
    if (item.isDirectory()) bytes += await directoryBytes(child);
    else if (item.isFile()) bytes += await stat(child).then(s => s.size, () => 0);
  }
  return bytes;
}
async function sampleResources() {
  const pids = (await readdir('/proc').catch(() => [])).filter(name => /^\d+$/.test(name));
  const rss = (await Promise.all(pids.map(pid => readFile(`/proc/${pid}/status`, 'utf8')
    .then(s => Number(s.match(/^VmRSS:\s*(\d+)/m)?.[1] ?? 0) * 1024, () => 0)))).reduce((a, b) => a + b, 0);
  resources.peakProcessRssBytes = Math.max(resources.peakProcessRssBytes, rss);
  resources.peakProfileBytes = Math.max(resources.peakProfileBytes, await directoryBytes(root));
  resources.peakCgroupBytes = Math.max(resources.peakCgroupBytes,
    await readFile('/sys/fs/cgroup/memory.peak', 'utf8').then(s => Number(s.trim()) || 0, () => 0));
}
let sampling = Promise.resolve();
const monitor = setInterval(() => { sampling = sampling.then(sampleResources).catch(() => {}); }, 500);
monitor.unref();
const run = promisify(execFile);
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

async function remainingBrowserProcesses() {
  const pids = (await readdir('/proc')).filter(name => /^\d+$/.test(name));
  const alive = await Promise.all(pids.map(async pid => {
    try {
      const executable = (await readFile(`/proc/${pid}/cmdline`, 'utf8')).split('\0')[0];
      const state = (await readFile(`/proc/${pid}/stat`, 'utf8')).match(/^\d+ \(.*\) ([A-Z])/)?.[1];
      return executable.startsWith('/opt/chrome/') && state !== 'Z';
    } catch { return false; }
  }));
  return alive.filter(Boolean).length;
}

async function localFixture() {
  const source = createServer((req, res) => {
    if (req.url === '/slow-resource') {
      res.writeHead(200, { 'content-type': 'image/gif', 'content-length': '1' });
      res.flushHeaders(); return; // Deterministic pending subresource, closed by fixture cleanup.
    }
    if (req.url === '/egress') return res.end(JSON.stringify({ ip: '203.0.113.250' }));
    if (req.url === '/check-session') {
      const valid = req.headers.cookie?.includes('visible=fixture') && req.headers.cookie?.includes('httponly=fixture')
        && req.headers['user-agent']?.includes('Chrome/');
      res.writeHead(valid ? 200 : 401); return res.end(valid ? 'cookie and UA verified' : 'missing context');
    }
    res.setHeader('content-type', 'text/html');
    res.setHeader('set-cookie', ['visible=fixture; Path=/; SameSite=Lax', 'httponly=fixture; Path=/; HttpOnly; SameSite=Lax']);
    res.end('<!doctype html><title>Klipmatic runtime fixture</title><video autoplay muted></video><p>Browser verification fixture</p>'
      + (slowResources ? '<img src="/slow-resource">' : ''));
  });
  servers.push(source);
  await listen(source);
  const identities = new Map();
  const proxy = createServer((req, res) => {
    const user = Buffer.from((req.headers['proxy-authorization'] ?? '').slice(6), 'base64').toString().split(':')[0];
    if (!identities.has(user)) identities.set(user, `198.51.100.${identities.size + 1}`);
    if (new URL(req.url).pathname === '/egress') {
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ ip: identities.get(user) }));
    }
    const headers = { ...req.headers };
    delete headers['proxy-authorization'];
    const outgoing = request(req.url, { method: req.method, headers }, upstream => {
      res.writeHead(upstream.statusCode, upstream.headers); upstream.pipe(res);
    });
    outgoing.on('error', () => { res.writeHead(502); res.end(); });
    req.pipe(outgoing);
  });
  proxy.on('connect', (req, client, head) => {
    const target = new URL(`http://${req.url}`);
    // Browser background traffic is rejected; local fixtures stay local.
    if (target.hostname !== '127.0.0.1') { client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); return; }
    const socket = connect(Number(target.port), target.hostname, () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) socket.write(head);
      client.pipe(socket).pipe(client);
    });
    socket.on('error', () => client.destroy());
    client.on('error', () => socket.destroy());
  });
  servers.push(proxy);
  await listen(proxy);
  return { source: `http://127.0.0.1:${source.address().port}/source`, config: {
    host: '127.0.0.1', port: proxy.address().port, usernameTemplate: 'fixture-{session}',
    password: 'test-only', fingerprintKey: 'test-only-fingerprint-key-32-bytes', ttlSeconds: 600,
    egressUrl: `http://127.0.0.1:${source.address().port}/egress`,
  } };
}

function cookiesFromJar(text) {
  return text.split('\n').filter(line => line && !line.startsWith('#')).map(line => {
    const parts = line.split('\t'); return `${parts[5]}=${parts[6]}`;
  }).join('; ');
}

async function verifyMedia(session, url) {
  return probeResolvedMedia(session, async () => {
    let metadata;
    try {
    const result = await run('uv', ['run', '--no-sync', 'yt-dlp', '--ignore-config', '--no-playlist',
      '--skip-download', '--dump-single-json', '--no-warnings', '--retries', '0', '--extractor-retries', '0',
      '--fragment-retries', '0', '--socket-timeout', '15', '--js-runtimes', 'deno',
      '--proxy', session.ready.proxyUrl, '--cookies', session.ready.cookieFile, '--user-agent', session.ready.userAgent,
      '-f', 'bestaudio[protocol=https]/best[protocol=https]', url], { timeout: 60_000, maxBuffer: 4 * 1024 * 1024 });
    metadata = JSON.parse(result.stdout);
    } catch (error) {
      const stderr = error.stderr ?? '';
      report.extractorDiagnostics = {
        timedOut: error.killed === true,
        botCheck: /sign in to confirm|not a bot/i.test(stderr),
        formatUnavailable: /requested format is not available/i.test(stderr),
        jsChallengeFailed: /challenge solving failed|n challenge|signature extraction failed/i.test(stderr),
        poTokenRequired: /po token|potoken/i.test(stderr),
      };
      throw new SessionError(/403|429/.test(stderr) ? 'SOURCE_HTTP' : 'EXTRACTOR',
        /403/.test(stderr) ? 403 : /429/.test(stderr) ? 429 : null);
    }
    if (!metadata.url?.startsWith('https:')) throw new SessionError('EXTRACTOR');
    return { url: metadata.url, headers: { ...metadata.http_headers, 'user-agent': session.ready.userAgent },
      expiresAt: session.ready.expiresAt - 60_000 };
  });
}

try {
  report.chrome = (await run(process.env.BROWSER_EXECUTABLE, ['--version'], { timeout: 10_000 })).stdout.trim();
  const locked = JSON.parse(await readFile(new URL('./runtime-lock.json', import.meta.url), 'utf8'));
  if (!report.chrome.includes(locked.chrome.version)) throw new SessionError('BROWSER_VERSION');
  const fixture = mode === 'local' ? await localFixture() : {
    config: JSON.parse(await readFile(process.env.CLIPROXY_SESSION_CONFIG_FILE, 'utf8')), source: sourceUrl,
  };
  const excluded = [];
  for (let attempt = 1; attempt <= 2; attempt++) {
    report.phase = 'bootstrap';
    const session = await startSession({ jobId: 'runtime-verification', workerId: 'isolated-verifier', attempt,
      url: fixture.source, excludedEgress: excluded, profileDir: join(root, `attempt-${attempt}`),
      deadlineEpochMs: Date.now() + 120_000 }, { config: fixture.config, mcpFactory: observedMcp });
    sessions.push(session); report.sessions++;
    if (excluded.includes(session.ready.egressFingerprint)) throw new Error('egress repeated');
    excluded.push(session.ready.egressFingerprint);
    if (mode === 'local') {
      report.phase = 'direct_cookie_check';
      const cookies = cookiesFromJar(await readFile(session.ready.cookieFile, 'utf8'));
      await session.close();
      const dispatcher = new Agent();
      try {
        const response = await fetch(new URL('/check-session', fixture.source), { dispatcher,
          headers: { cookie: cookies,
            'user-agent': session.ready.userAgent } });
        if (response.status !== 200) throw new Error('cookie and UA verification failed');
        await response.text();
      } finally { await dispatcher.destroy(); }
    } else if (attempt === 1) { report.phase = 'resolve_and_direct_media'; report.media = await verifyMedia(session, fixture.source); }
    await session.close();
    if (await stat(join(root, `attempt-${attempt}`)).then(() => true, () => false)) throw new Error('profile remains');
  }
  report.distinctEgress = true;
  report.cookieAndUserAgent = mode === 'local';
  report.ok = mode === 'local' || report.media?.ok === true;
  if (report.ok) report.phase = 'done';
} catch (error) {
  report.category = error.category ?? 'VERIFICATION_FAILED'; report.httpStatus = error.httpStatus ?? null;
  if (error instanceof SessionError) {
    report.bootstrapPhase = error.phase; report.failedSessionTraffic = error.traffic;
  }
}
finally {
  clearInterval(monitor);
  await sampling;
  await sampleResources();
  for (const session of sessions) await session.close();
  for (const server of servers) { server.closeAllConnections(); server.close(); }
  await new Promise(resolve => setTimeout(resolve, 100));
  report.remainingBrowserProcesses = await remainingBrowserProcesses();
  report.cleanup = report.remainingBrowserProcesses === 0;
  if (report.cleanup) await rm(root, { recursive: true, force: true });
  else { report.ok = false; report.cleanupCategory = 'BROWSER_CLEANUP'; report.category ??= 'BROWSER_CLEANUP'; }
  report.resources = { ...resources, elapsedMs: Date.now() - started };
  report.sessionTraffic = sessions.map(session => session.metrics());
}
console.log(JSON.stringify(report));
process.exitCode = report.ok ? 0 : 1;
