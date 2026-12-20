import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { launchMcp } from '../mcp.mjs';

test('real browser runtime refuses platforms outside the validated Linux image', {
  skip: process.platform === 'linux',
}, async t => {
  const profileDir = await mkdtemp(join(tmpdir(), 'klipmatic-platform-test-'));
  let client;
  t.after(async () => { await client?.close(); await rm(profileDir, { recursive: true, force: true }); });
  await assert.rejects(async () => {
    client = await launchMcp({ profileDir, proxyUrl: 'http://127.0.0.1:1',
      executablePath: '/unavailable-browser', deadlineEpochMs: Date.now() + 20_000 });
  }, { category: 'UNSUPPORTED_PLATFORM' });
});

test('MCP crash closes a detached browser process group owned by its profile', { skip: process.platform !== 'linux' }, async t => {
  const { connectMcpProcess } = await import('../mcp.mjs');
  const root = await mkdtemp(join(tmpdir(), 'klipmatic-mcp-crash-'));
  const marker = join(root, 'child.pid');
  const sibling = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)', '--',
    '--user-data-dir=' + root + '-sibling'], { detached: true, stdio: 'ignore' });
  const siblingExited = once(sibling, 'close');
  t.after(async () => {
    try { process.kill(-sibling.pid, 'SIGKILL'); } catch {}
    await siblingExited;
  });
  const child = spawn(process.execPath, ['-e', `
    const lines = require('node:readline').createInterface({input:process.stdin});
    lines.on('line', line => {
      const r=JSON.parse(line);
      if(r.id) process.stdout.write(JSON.stringify({id:r.id,result:{}})+'\\n');
      if(r.method==='notifications/initialized') {
        const browser=require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)','--','--user-data-dir='+process.argv[2]],{detached:true,stdio:'ignore'});
        require('node:fs').writeFileSync(process.argv[1],String(browser.pid));
        setTimeout(()=>process.exit(17),40);
      }
    });
  `, marker, root], { detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(async () => {
    try { process.kill(-child.pid, 'SIGKILL'); } catch {}
    try {
      const pid = Number(await readFile(marker, 'utf8'));
      const argv = (await readFile(`/proc/${pid}/cmdline`, 'utf8')).split('\0');
      if (argv.includes('--user-data-dir=' + root)) process.kill(-pid, 'SIGKILL');
    } catch {}
    await rm(root, { recursive: true, force: true });
  });
  const exited = once(child, 'close');
  const client = await connectMcpProcess(child, { deadlineEpochMs: Date.now() + 10_000,
    profileDir: root, executablePath: process.execPath });
  await exited;
  const descendant = Number(await readFile(marker, 'utf8'));
  // Observe automatic cleanup before calling close(). Scanning /proc and
  // escalating from SIGTERM to SIGKILL can take longer on busy CI runners.
  const deadline = Date.now() + 3_000;
  while (true) {
    const stat = await readFile(`/proc/${descendant}/stat`, 'utf8').catch(error => {
      // Linux reports ESRCH if the process disappears between open and read.
      if (error.code === 'ENOENT' || error.code === 'ESRCH') return null;
      throw error;
    });
    if (stat === null || /^\d+ \(.*\) Z /.test(stat)) break;
    assert.ok(Date.now() < deadline, 'browser descendant must exit when MCP crashes');
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  await client.close();
  assert.equal(sibling.exitCode, null, 'a different browser profile must survive cleanup');
  assert.equal(sibling.signalCode, null);
  process.kill(sibling.pid, 0);
});

test('cancelling MCP initialization waits for the owned child to exit', async t => {
  const { connectMcpProcess } = await import('../mcp.mjs');
  const child = spawn(process.execPath, ['-e', `
    process.stdin.on('data', () => process.stdout.write(JSON.stringify({jsonrpc:'2.0',method:'waiting'})+'\\n'));
    process.on('SIGTERM', () => setTimeout(() => process.exit(0), 80));
  `], { detached: process.platform === 'linux', windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); });
  const controller = new AbortController();
  const waiting = once(child.stdout, 'data');
  const connecting = connectMcpProcess(child, { signal: controller.signal, deadlineEpochMs: Date.now() + 10_000 });
  await waiting;
  controller.abort();
  await assert.rejects(connecting, { category: 'SESSION_CANCELLED' });
  assert.ok(child.exitCode !== null || child.signalCode !== null);
});

test('concurrent MCP close calls both await actual process exit', async t => {
  const { connectMcpProcess } = await import('../mcp.mjs');
  const child = spawn(process.execPath, ['-e', `
    const lines = require('node:readline').createInterface({input:process.stdin});
    lines.on('line', line => { const r=JSON.parse(line); if(r.id) process.stdout.write(JSON.stringify({id:r.id,result:{}})+'\\n'); });
    process.on('SIGTERM', () => setTimeout(() => process.exit(0), 80));
  `], { detached: process.platform === 'linux', windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); });
  const client = await connectMcpProcess(child, { deadlineEpochMs: Date.now() + 10_000 });
  const firstClose = client.close();
  await client.close();
  assert.ok(child.exitCode !== null || child.signalCode !== null);
  await firstClose;
});
