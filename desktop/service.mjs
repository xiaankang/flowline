import { randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { isAbsolute, join } from 'node:path';
import { createFlowlineServer } from '../server.mjs';

const localHost = '127.0.0.1';
const header = 'x-flowline-desktop';

// Electron keeps cookies and IndexedDB for this origin. Prefer its previous
// port, but never navigate to another process if it has taken that port.
async function listen(server, filename) {
  let port;
  try { port = Number(await readFile(filename, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const bind = async port => {
    server.listen({ host: localHost, port, exclusive: true });
    await once(server, 'listening');
  };
  if (Number.isInteger(port) && port >= 1024 && port <= 65535) {
    try { await bind(port); return port; }
    catch (error) {
      if (!['EADDRINUSE', 'EACCES'].includes(error.code)) throw error;
    }
  }
  await bind(0);
  return server.address().port;
}

// Keep the one-time setup credential inside the main process. Authentication,
// validation, rate limits, cookie issuance and the admin race stay in v1.4.0.
function desktopSetup(app, dataDir) {
  const handle = app.auth.handle;
  app.auth.handle = async (request, context) => {
    if (request.method !== 'POST' || request.url !== app.origin + '/api/auth/setup' ||
        request.headers.get('origin') !== app.origin || !request.body || app.auth.adminEmailHash()) {
      return handle(request, context);
    }

    // Match the auth endpoint's input bound before consuming any JSON.
    let size = 0;
    const chunks = [];
    for await (const chunk of request.body) {
      size += chunk.byteLength;
      if (size > 8192) return Response.json({ error: { code: 'request_too_large', message: '请求内容过大' } }, { status: 413 });
      chunks.push(chunk);
    }
    let input, body = Buffer.concat(chunks);
    try { input = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(body)); }
    catch { /* Preserve the original validation error for malformed input. */ }
    if (input && typeof input === 'object' && !Array.isArray(input) && !Object.hasOwn(input, 'token')) {
      const token = (await readFile(join(dataDir, 'setup-token'), 'utf8')).trim();
      body = Buffer.from(JSON.stringify({ ...input, token }));
    }
    const headers = new Headers(request.headers);
    headers.set('content-length', String(body.length));
    return handle(new Request(request.url, { method: request.method, headers, body, signal: request.signal }), context);
  };
}

export async function startLocalService({ dataDir }) {
  if (!isAbsolute(dataDir)) throw new Error('Desktop data directory must be absolute');
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const secret = Buffer.from(randomBytes(32).toString('hex'));
  let app, closing;
  // Bind once before the application's canonical origin is constructed. Only
  // the Electron main process adds the capability on exact-origin requests.
  const listener = createServer({ maxHeaderSize: 16384, requestTimeout: 30000, headersTimeout: 10000 }, (req, res) => {
    const supplied = Buffer.from(req.headers[header] || '');
    if (!app || closing || supplied.length !== secret.length || !timingSafeEqual(supplied, secret)) {
      res.writeHead(403, { 'Cache-Control': 'no-store', Connection: 'close' });
      res.end();
      return;
    }
    delete req.headers[header];
    app.server.emit('request', req, res);
  });
  const close = () => closing ??= (async () => {
    if (listener.listening) {
      const timeout = setTimeout(() => listener.closeAllConnections(), 10000);
      timeout.unref();
      await new Promise(resolve => listener.close(resolve));
      clearTimeout(timeout);
    }
    await app?.close();
  })();
  try {
    const file = join(dataDir, 'desktop-port');
    const port = await listen(listener, file);
    const origin = `http://${localHost}:${port}`;
    app = await createFlowlineServer({
      env: { FLOWLINE_DATA_DIR: dataDir, FLOWLINE_PUBLIC_ORIGIN: origin, PORT: String(port) },
    });
    desktopSetup(app, dataDir);
    await writeFile(file, String(port) + '\n', { mode: 0o600 });
    return { origin, headers: Object.freeze({ [header]: secret.toString() }), close };
  } catch (error) {
    await close();
    throw error;
  }
}
