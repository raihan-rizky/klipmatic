import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';

test('protocol redacts upstream credentials on failure and rejects invalid actions', async t => {
  const root = await mkdtemp(join(tmpdir(), 'klipmatic-protocol-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const password = 'DO-NOT-LOG-this-proxy-password';
  const configPath = join(root, 'private.json');
  await writeFile(configPath, JSON.stringify({ password }));
  const child = spawn(process.execPath, [fileURLToPath(new URL('../runner.mjs', import.meta.url))], {
    env: { ...process.env, CLIPROXY_SESSION_CONFIG_FILE: configPath }, windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const done = new Promise(resolve => child.on('exit', resolve));
  child.stdin.end(JSON.stringify({ id: 1, action: 'start', payload: { attempt: 0, url: password } }) + '\n'
    + JSON.stringify({ id: 2, action: 'not-an-action', payload: {} }) + '\n');
  const code = await done;
  assert.equal(code, 0);
  assert.equal(stdout.includes(password) || stderr.includes(password), false);
  const frames = stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(frames.length, 2);
  assert.deepEqual(frames.map(f => f.error.category), ['BROWSER_CONFIG', 'PROTOCOL']);
  assert.equal(stderr, '');
});

for (const stop of ['SIGTERM', 'EOF']) test(`${stop} cancels pending bootstrap and awaits cleanup`, async () => {
  const { runProtocol } = await import('../runner.mjs');
  const input = new PassThrough(), output = new PassThrough(), signals = new EventEmitter();
  let announce, cleaned = false;
  const started = new Promise(resolve => { announce = resolve; });
  const running = runProtocol({ input, output, signals, start: async (_, options) => {
    announce();
    await new Promise(resolve => options.signal.addEventListener('abort', resolve, { once: true }));
    await new Promise(resolve => setTimeout(resolve, 50));
    cleaned = true;
    const error = new Error('SESSION_CANCELLED'); error.category = 'SESSION_CANCELLED'; throw error;
  } });
  input.write(JSON.stringify({ id: 1, action: 'start', payload: {} }) + '\n');
  await started;
  if (stop === 'EOF') input.end(); else signals.emit(stop);
  await running;
  assert.equal(cleaned, true);
  assert.equal(signals.listenerCount('SIGTERM'), 0);
});
