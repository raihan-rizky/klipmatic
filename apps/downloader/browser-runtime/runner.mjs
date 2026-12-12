import { createInterface } from 'node:readline';
import { startSession } from './browser.mjs';
import { SessionError } from './proxy.mjs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

export async function runProtocol({ input = process.stdin, output = process.stdout,
  signals = process, start = startSession } = {}) {
const lines = createInterface({ input, crlfDelay: Infinity });
let session, controller, stopping = false, inputEnded = false;
const write = frame => output.write(JSON.stringify(frame) + '\n');
const shutdown = async () => {
  controller?.abort();
  await session?.close();
  session = undefined; controller = undefined;
};
const stop = () => { stopping = true; controller?.abort(); lines.close(); input.pause(); };
const end = () => { inputEnded = true; controller?.abort(); };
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
      if (request.action === 'start') {
        if (session) throw new SessionError('PROTOCOL');
        controller = new AbortController();
        if (inputEnded) controller.abort();
        session = await start(request.payload, {
          signal: controller.signal,
          onEvent: (event, data) => write({ id, event, data }),
        });
        write({ id, result: session.ready });
      } else if (request.action === 'metadata' && session) {
        write({ id, result: await session.metadata(request.payload?.url) });
      } else if (request.action === 'close') {
        await shutdown(); write({ id, result: { closed: true } });
      } else throw new SessionError('PROTOCOL');
    } catch (error) {
      const safe = error instanceof SessionError ? error : new SessionError('PROTOCOL');
      write({ id, error: { category: safe.category, httpStatus: safe.httpStatus } });
    }
  }
} finally {
  for (const signal of ['SIGTERM', 'SIGINT']) signals.removeListener(signal, stop);
  lines.removeListener('close', end);
  lines.close();
  await shutdown();
}
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try { await runProtocol(); } catch { process.exitCode = 1; }
}
