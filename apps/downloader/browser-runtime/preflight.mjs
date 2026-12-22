import { readFile, lstat } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { validateConfig } from './proxy.mjs';
import { workerStandby } from './allocator.mjs';

// Offline checks only: no browser, proxy lease or external network request.
let reason = 'PROXY_CONFIG';
try {
  const path = process.env.CLIPROXY_SESSION_CONFIG_FILE;
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o077) || info.size > 16384) throw new Error();
  const config = JSON.parse(await readFile(path, 'utf8'));
  validateConfig(config);
  workerStandby(config);
  reason = 'BROWSER_CONFIG';
  const pins = JSON.parse(await readFile(new URL('./runtime-lock.json', import.meta.url), 'utf8'));
  if (process.versions.node !== pins.node) throw new Error();
  for (const [name, version] of [['chrome-devtools-mcp', pins.mcp], ['proxy-chain', pins.relay], ['youtubei.js', pins.youtubei], ['undici', pins.undici]]) {
    const installed = JSON.parse(await readFile(new URL(`./node_modules/${name}/package.json`, import.meta.url), 'utf8'));
    if (installed.version !== version) throw new Error();
  }
  // The worker enforces a single deadline for Node and Chrome together.
  const result = await promisify(execFile)(process.env.BROWSER_EXECUTABLE || '/opt/chrome/chrome-linux64/chrome', ['--version']);
  if (!result.stdout.includes(pins.chrome.version)) throw new Error();
  process.stdout.write(JSON.stringify({ ok: true }));
} catch {
  process.stdout.write(JSON.stringify({ ok: false, reason }));
  process.exitCode = 1;
}
