import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';

test('source bootstrap waits for the supervisor to persist the verified lease', async t => {
  const { runProtocol } = await import('../runner.mjs');
  const input = new PassThrough(), output = new PassThrough(), signals = new EventEmitter();
  let prepared = false, announce;
  const event = new Promise(resolve => { announce = resolve; });
  output.on('data', chunk => { if (String(chunk).includes('lease_verified')) announce(); });
  const running = runProtocol({ input, output, signals, start: async (_, options) => {
    await options.onEvent('lease_verified', { egressFingerprint: 'a'.repeat(64) });
    prepared = true;
    return { ready: {}, close: async () => {} };
  } });
  t.after(async () => { input.end(); await running; });
  input.write(JSON.stringify({ id: 1, action: 'start', payload: { requireLeaseAck: true, deadlineEpochMs: Date.now() + 10000 } }) + '\n');
  await event;
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(prepared, false);
  input.write(JSON.stringify({ id: 1, action: 'event_ack', event: 'lease_verified' }) + '\n');
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(prepared, true);
});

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

test('source job payloads cannot opt into the isolated allocator test flag', async () => {
  const { runProtocol } = await import('../runner.mjs');
  const input = new PassThrough(), output = new PassThrough(), signals = new EventEmitter();
  let observed;
  const running = runProtocol({ input, output, signals, start: async (_payload, options) => {
    observed = options;
    return { ready: {}, close: async () => {} };
  } });
  input.end(JSON.stringify({ id: 1, action: 'start', payload: { enableAllocatorFailover: true } }) + '\n');
  await running;
  assert.ok(observed);
  assert.equal(observed.enableAllocatorFailover, undefined);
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

test('source and relay retry deadlines survive the private protocol', async () => {
  const { runProtocol } = await import('../runner.mjs');
  const { SessionError } = await import('../proxy.mjs');
  const input = new PassThrough(), output = new PassThrough(), signals = new EventEmitter();
  let received = '';
  output.on('data', chunk => { received += chunk; });
  const running = runProtocol({ input, output, signals, start: async () => ({
    ready: {}, close: async () => {},
    metadata: async () => { throw new SessionError('SOURCE_HTTP', 429, 1200000); },
    proxyRetryAfter: status => status === 503 ? 1300000 : null,
  }) });
  input.end(JSON.stringify({ id: 1, action: 'start', payload: {} }) + '\n'
    + JSON.stringify({ id: 2, action: 'metadata', payload: {} }) + '\n'
    + JSON.stringify({ id: 3, action: 'proxy_retry_after', payload: { httpStatus: 503 } }) + '\n');
  await running;
  const frames = received.trim().split('\n').map(JSON.parse);
  const frame = frames.find(item => item.id === 2);
  assert.equal(frame.error.httpStatus, 429);
  assert.equal(frame.error.retryAfterEpochMs, 1200000);
  assert.deepEqual(frames.find(item => item.id === 3).result, { retryAfterEpochMs: 1300000 });
});

test('only known failure phases and response origins cross the helper protocol', async () => {
  const { runProtocol } = await import('../runner.mjs');
  const { SessionError } = await import('../proxy.mjs');
  const input = new PassThrough(), output = new PassThrough(), signals = new EventEmitter();
  let received = '';
  output.on('data', chunk => { received += chunk; });
  const running = runProtocol({ input, output, signals, start: async ({ phase }) => {
    const error = new SessionError('PROXY_UNAVAILABLE', 404);
    Object.assign(error, { phase, responseFrom: 'proxy', details: 'private-proxy-url' });
    throw error;
  } });
  input.end(['browser_egress', 'private-probe-url'].map((phase, index) =>
    JSON.stringify({ id: index + 1, action: 'start', payload: { phase } })).join('\n') + '\n');
  await running;
  const frames = received.trim().split('\n').map(JSON.parse);
  assert.equal(frames[0].error.phase, 'browser_egress');
  assert.equal(frames[0].error.responseFrom, 'proxy');
  assert.equal(frames[0].error.httpStatus, 404);
  assert.ok(!frames[1].error.phase);
  assert.doesNotMatch(received, /private-/);
});
