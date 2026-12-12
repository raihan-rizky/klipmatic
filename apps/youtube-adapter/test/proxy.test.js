import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import test from 'node:test';
import { getGlobalDispatcher, setGlobalDispatcher } from 'undici';
import { Utils } from 'youtubei.js';

const isProxyKey = (key) => /^(http|https|all|no)_proxy$/i.test(key);
let scenario = 0;

for (const [name, fetchClient] of [['Node fetch', fetch], ['youtubei.js', Utils.Platform.shim.fetch]]) {
  test(`${name} uses proxy authentication, bypasses local hosts, and supports direct mode`, async (t) => {
    const originalEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => isProxyKey(key)));
    const originalDispatcher = getGlobalDispatcher();
    t.after(async () => {
      if (getGlobalDispatcher() !== originalDispatcher) await getGlobalDispatcher().destroy();
      setGlobalDispatcher(originalDispatcher);
      for (const key of Object.keys(process.env)) if (isProxyKey(key)) delete process.env[key];
      Object.assign(process.env, originalEnv);
    });
    const tunnels = [];
    const sockets = new Set();
    const origin = http.createServer((_req, res) => res.end('source response'));
    const proxy = http.createServer();
    for (const server of [origin, proxy]) {
      server.on('connection', (socket) => {
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
      });
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    }
    t.after(() => {
      for (const socket of sockets) socket.destroy();
      origin.close();
      proxy.close();
    });
    proxy.on('connect', (req, downstream, head) => {
      tunnels.push({ target: req.url, authorization: req.headers['proxy-authorization'] });
      const upstream = net.connect(origin.address().port, '127.0.0.1', () => {
        downstream.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) upstream.write(head);
        downstream.pipe(upstream);
        upstream.pipe(downstream);
      });
      sockets.add(upstream);
      upstream.on('close', () => sockets.delete(upstream));
      upstream.on('error', () => downstream.destroy());
      downstream.on('error', () => upstream.destroy());
    });

    const url = `http://127.0.0.1:${origin.address().port}/media`;
    const proxyUrl = `http://test-user:test-password@127.0.0.1:${proxy.address().port}`;
    async function fetchWith(settings) {
      for (const key of Object.keys(process.env)) if (isProxyKey(key)) delete process.env[key];
      Object.assign(process.env, settings);
      // Re-run the production initialization for each isolated environment.
      await import(`../proxy.js?scenario=${scenario++}`);
      try {
        const response = await fetchClient(url, { signal: AbortSignal.timeout(10000) });
        assert.equal(await response.text(), 'source response');
      } finally {
        await getGlobalDispatcher().close();
      }
    }

    await fetchWith({ HTTP_PROXY: proxyUrl, HTTPS_PROXY: proxyUrl, NO_PROXY: '' });
    assert.deepEqual(tunnels, [{
      target: `127.0.0.1:${origin.address().port}`,
      authorization: `Basic ${Buffer.from('test-user:test-password').toString('base64')}`,
    }]);

    await fetchWith({ HTTP_PROXY: proxyUrl, HTTPS_PROXY: proxyUrl, NO_PROXY: '127.0.0.1,localhost' });
    assert.equal(tunnels.length, 1, 'NO_PROXY must keep local requests off the gateway');
    await fetchWith({ HTTP_PROXY: '', HTTPS_PROXY: '', NO_PROXY: '' });
    assert.equal(tunnels.length, 1, 'blank proxy settings must allow direct requests');
  });
}
