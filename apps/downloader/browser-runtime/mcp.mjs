import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { isAbsolute, join } from 'node:path';
import { SessionError } from './proxy.mjs';
import { captureBrowserGroups, stopBrowserGroups } from './processes.mjs';

// MCP is the only browser control transport. No CDP/Playwright fallback.
export async function launchMcp({ profileDir, proxyUrl, executablePath, deadlineEpochMs, signal }) {
  if (signal?.aborted) throw new SessionError('SESSION_CANCELLED');
  if (process.platform !== 'linux') throw new SessionError('UNSUPPORTED_PLATFORM');
  if (typeof executablePath !== 'string' || !isAbsolute(executablePath)) throw new SessionError('BROWSER_CONFIG');
  const bin = fileURLToPath(new URL('./node_modules/chrome-devtools-mcp/out/Default/gen/src/bin/chrome-devtools-mcp.js', import.meta.url));
  const args = [bin, '--headless', '--userDataDir', profileDir, '--proxyServer', proxyUrl,
    '--no-usage-statistics', '--no-performance-crux', '--chromeArg=--autoplay-policy=user-gesture-required',
    '--blockedUrlPattern=*://*.googlevideo.com:*/*', '--no-file-navigations',
    '--chromeArg=--proxy-bypass-list=<-loopback>',
    '--chromeArg=--disable-background-networking', '--chromeArg=--disable-dev-shm-usage'];
  if (executablePath) args.push('--executablePath', executablePath);
  if (process.env.BROWSER_ALLOW_NO_SANDBOX === '1') args.push('--chromeArg=--no-sandbox');
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(https?|all)_proxy$/i.test(key) || /CLIPROXY|DATABASE_URL|SECRET|TOKEN|PASSWORD/i.test(key)) delete env[key];
  }
  // Chrome's crash/cache directories otherwise escape userDataDir and fail on
  // a read-only worker root. Keep every writable browser path in its profile.
  env.XDG_CONFIG_HOME = join(profileDir, 'config');
  env.XDG_CACHE_HOME = join(profileDir, 'cache');
  const child = spawn(process.execPath, args, { env, detached: true,
    windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  return connectMcpProcess(child, { deadlineEpochMs, signal, profileDir, executablePath });
}

// The protocol transport can be verified with an owned fixture subprocess on
// any platform; production Chrome launch remains restricted to Linux above.
export async function connectMcpProcess(child, { deadlineEpochMs, signal, profileDir, executablePath }) {
  const pending = new Map();
  let sequence = 0, closing = false, closePromise, childClosed = false;
  const childDone = new Promise(resolve => child.once('close', () => { childClosed = true; resolve(); }));
  const rejectAll = () => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new SessionError(signal?.aborted ? 'SESSION_CANCELLED' : 'BROWSER_UNAVAILABLE'));
    }
    pending.clear();
  };
  child.on('error', rejectAll);
  child.on('exit', rejectAll);
  child.stdin.on('error', rejectAll);
  // MCP diagnostics can contain navigated URLs. Drain them without logging.
  child.stderr.resume();
  const lines = createInterface({ input: child.stdout });
  lines.on('line', line => {
    if (line.length > 8 * 1024 * 1024) { rejectAll(); return; }
    try {
      const response = JSON.parse(line);
      const entry = pending.get(response.id);
      if (!entry) return;
      pending.delete(response.id);
      clearTimeout(entry.timer);
      if (response.error || response.result?.isError) entry.reject(new SessionError('BROWSER_UNAVAILABLE'));
      else entry.resolve(response.result);
    } catch { rejectAll(); }
  });
  const call = (method, params = {}, timeoutMs = 25_000) => new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new SessionError('SESSION_CANCELLED'));
    if (closing || child.exitCode !== null || child.signalCode !== null) return reject(new SessionError('BROWSER_UNAVAILABLE'));
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new SessionError('BROWSER_TIMEOUT')); }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  const waitForExit = async () => {
    let timer;
    try { await Promise.race([childDone, new Promise(resolve => { timer = setTimeout(resolve, 1500); })]); }
    finally { clearTimeout(timer); }
  };
  const terminate = signalName => {
    if (!child.pid) return;
    try {
      if (process.platform === 'linux') process.kill(-child.pid, signalName);
      else child.kill(signalName);
    } catch {}
  };
  const close = () => closePromise ??= (async () => {
    closing = true;
    signal?.removeEventListener('abort', abort);
    rejectAll();
    const browserGroups = await captureBrowserGroups(profileDir, executablePath).catch(() => []);
    if (!childClosed) {
      terminate('SIGTERM');
      await waitForExit();
      if (!childClosed) { terminate('SIGKILL'); await waitForExit(); }
    }
    // Stop the owned process group before closing the parent's input pipe.
    child.stdin.destroy();
    lines.close();
    try {
      // Chrome and crashpad may detach into their own groups. Re-scan after
      // MCP exits to cover a browser that was still launching at cancellation.
      await stopBrowserGroups([...browserGroups, ...await captureBrowserGroups(profileDir, executablePath)]);
    } catch { throw new SessionError('BROWSER_CLEANUP'); }
    if (!childClosed) throw new SessionError('BROWSER_CLEANUP');
  })();
  const abort = () => { void close().catch(() => {}); };
  // A crashed MCP leader can leave Chrome alive in its owned process group.
  // React at exit, while the group identity is still owned, rather than
  // waiting for a future tool call or an explicit supervisor close.
  child.once('exit', () => { void close().catch(() => {}); });
  signal?.addEventListener('abort', abort, { once: true });
  try {
    if (signal?.aborted) throw new SessionError('SESSION_CANCELLED');
    await call('initialize', { protocolVersion: '2024-11-05', capabilities: {},
      clientInfo: { name: 'klipmatic-source-session', version: '0.1.0' } }, Math.max(1, deadlineEpochMs - Date.now()));
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    return { tool: (name, args, timeoutMs) => call('tools/call', { name, arguments: args }, timeoutMs), close };
  } catch (error) { await close(); throw error; }
}
