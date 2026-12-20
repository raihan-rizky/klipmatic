import { createInterface } from 'node:readline';
import { startSession } from './browser.mjs';
import { sessionDiagnostic, SessionError } from './proxy.mjs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

export async function runProtocol({ input = process.stdin, output = process.stdout,
  signals = process, start = startSession } = {}) {
const lines = createInterface({ input, crlfDelay: Infinity });
let session, controller, stopping = false, inputEnded = false;
let pendingAck;
const write = frame => output.write(JSON.stringify(frame) + '\n');
const shutdown = async () => {
  controller?.abort();
  await session?.close();
  session = undefined; controller = undefined;
};
const stop = () => { stopping = true; controller?.abort(); lines.close(); input.pause(); };
const end = () => { inputEnded = true; controller?.abort(); };
const acknowledge = line => {
  if (line.length > 64 * 1024 || !pendingAck) return;
  try {
    const frame = JSON.parse(line);
    if (frame.id === pendingAck.id && frame.action === 'event_ack' && frame.event === 'lease_verified') pendingAck.resolve();
  } catch {}
};
lines.on('line', acknowledge);
lines.once('close', end);
for (const signal of ['SIGTERM', 'SIGINT']) signals.once(signal, stop);

try {
  for await (const line of lines) {
    if (stopping) break;
    let id = null;
    try {
      if (line.length > 64 * 1024) throw new SessionError('PROTOCOL');
      const request = JSON.parse(line);
      if (!Number.isSafeInteger(request.id)) throw new SessionError('PROTOCOL');
      id = request.id;
      if (request.action === 'event_ack') continue;
      if (request.action === 'start') {
        if (session) throw new SessionError('PROTOCOL');
        controller = new AbortController();
        if (inputEnded) controller.abort();
        session = await start(request.payload, {
          signal: controller.signal,
          onProxyBytes: bytes => write({ event: 'proxy_bytes', bytes }),
          onEvent: async (event, data) => {
            if (!request.payload?.requireLeaseAck || event !== 'lease_verified') {
              write({ id, event, data }); return;
            }
            let timer, cancel;
            try {
              await new Promise((resolve, reject) => {
                pendingAck = { id, resolve };
                cancel = () => reject(new SessionError('SESSION_CANCELLED'));
                controller.signal.addEventListener('abort', cancel, { once: true });
                timer = setTimeout(() => reject(new SessionError('BROWSER_TIMEOUT')),
                  Math.max(1, Math.min(120000, request.payload.deadlineEpochMs - Date.now())));
                write({ id, event, data });
                if (controller.signal.aborted) cancel();
              });
            } finally {
              clearTimeout(timer);
              controller.signal.removeEventListener('abort', cancel);
              pendingAck = undefined;
            }
          },
        });
        write({ id, result: session.ready });
      } else if (request.action === 'metadata' && session) {
        write({ id, result: await session.metadata(request.payload?.url) });
      } else if (request.action === 'proxy_retry_after' && session) {
        const status = request.payload?.httpStatus;
        if (!Number.isInteger(status) || status < 400 || status > 599) throw new SessionError('PROTOCOL');
        write({ id, result: { retryAfterEpochMs: session.proxyRetryAfter(status) } });
      } else if (request.action === 'close') {
        await shutdown(); write({ id, result: { closed: true } });
      } else throw new SessionError('PROTOCOL');
    } catch (error) {
      const safe = error instanceof SessionError ? error : new SessionError('PROTOCOL');
      write({ id, error: sessionDiagnostic(safe) });
    }
  }
} finally {
  for (const signal of ['SIGTERM', 'SIGINT']) signals.removeListener(signal, stop);
  lines.removeListener('close', end);
  lines.removeListener('line', acknowledge);
  lines.close();
  await shutdown();
}
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try { await runProtocol(); } catch { process.exitCode = 1; }
}
