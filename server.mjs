import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Readable } from 'node:stream';
import { createHash, randomBytes } from 'node:crypto';
import { openDatabase } from './server/sqlite.mjs';
import { createAuth } from './server/auth.mjs';
import { createModelSettings } from './server/model-settings.mjs';
import { createWorkspaceStorage, WORKSPACE_LIMITS } from './server/workspace.mjs';
import { createLibraryStorage, LIBRARY_LIMITS } from './server/library.mjs';
import { createDiagnostics } from './server/diagnostics.mjs';
import { handleCollabRequest, MAX_COLLAB_STATE_BYTES } from './worker/collab-api.js';
import { handleAccountRequest } from './worker/account-api.js';
import { handleAiRequest } from './worker/ai-api.js';

const assets = path.join(import.meta.dirname, 'dist');
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json' };
const security = {
  'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin', 'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'Cache-Control': 'no-store',
};
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });

// GET and HEAD compare If-None-Match validators weakly, including a list
// forwarded by an intermediary. Only existing JS/CSS files reach this check.
function matchesAssetTag(header, etag) {
  return header?.trim() === '*' || header?.split(',').some(value => value.trim().replace(/^W\//, '') === etag);
}

export async function createFlowlineServer({ env = process.env, diagnosticLogger } = {}) {
  const port = Number(env.PORT || 4173);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be a valid port');
  const publicURL = new URL(env.FLOWLINE_PUBLIC_ORIGIN || `http://localhost:${port}`);
  if (!['http:', 'https:'].includes(publicURL.protocol) || publicURL.username || publicURL.password || publicURL.pathname !== '/' || publicURL.search || publicURL.hash) throw new Error('FLOWLINE_PUBLIC_ORIGIN must be an HTTP(S) origin');
  if (publicURL.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(publicURL.hostname)) throw new Error('Non-loopback deployments require an HTTPS public origin');
  const origin = publicURL.origin;
  const directory = path.resolve(env.FLOWLINE_DATA_DIR || path.join(import.meta.dirname, 'data'));
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const db = openDatabase(path.join(directory, 'flowline.sqlite'));
  // The bootstrap token is local-only: never logged, baked in, or HTTP-served.
  const tokenPath = path.join(directory, 'setup-token');
  let setupToken = '';
  try { setupToken = (await fs.readFile(tokenPath, 'utf8')).trim(); }
  catch (error) {
    if (error.code !== 'ENOENT') { await db.close(); throw error; }
    setupToken = randomBytes(32).toString('base64url');
    try { await fs.writeFile(tokenPath, setupToken + '\n', { flag: 'wx', mode: 0o600 }); }
    catch (failure) {
      if (failure.code !== 'EEXIST') { await db.close(); throw failure; }
      setupToken = (await fs.readFile(tokenPath, 'utf8')).trim();
    }
  }
  const auth = createAuth({ db, origin, setupToken });
  let models;
  try { models = await createModelSettings({ db, dataDirectory: directory, env }); }
  catch (error) { await db.close(); throw error; }
  const workspaceStorage = createWorkspaceStorage({ db });
  const libraryStorage = createLibraryStorage({ db });
  const diagnostics = createDiagnostics({ writeLog: diagnosticLogger });
  const version = JSON.parse(await fs.readFile(new URL('./package.json', import.meta.url), 'utf8')).version;
  let stopping = false;
  const controllers = new Set();
  const server = http.createServer({ maxHeaderSize: 16384, requestTimeout: 30000, headersTimeout: 10000 }, async (req, res) => {
    const trace = diagnostics.start(req.method, req.url?.split('?')[0] || '');
    res.setHeader('X-Request-Id', trace.requestId);
    res.once('finish', () => trace.finish(res.statusCode));
    res.once('close', () => trace.finish(res.writableFinished ? res.statusCode : 499));
    let controller;
    try {
      if (req.headers.host?.toLowerCase() !== publicURL.host.toLowerCase()) {
        res.writeHead(421, { ...security, 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Use the configured Flowline address'); return;
      }
      if (stopping) { res.writeHead(503, security); res.end('Restarting'); return; }
      if (!req.url?.startsWith('/') || req.url.startsWith('//')) { res.writeHead(400, security); res.end('Invalid URL'); return; }
      const url = new URL(req.url, origin);
      if (url.origin !== origin) { res.writeHead(400, security); res.end('Invalid URL'); return; }
      let response, assetTag;
      if (url.pathname === '/api/health') {
        if (req.method !== 'GET') response = new Response(null, { status: 405, headers: { Allow: 'GET' } });
        else { db.sqlite.prepare('SELECT 1').get(); response = json({ ok: true, version, storage: 'sqlite', authentication: 'local' }); }
      } else if (url.pathname.startsWith('/api/')) {
        const headers = new Headers();
        for (const [key, value] of Object.entries(req.headers)) {
          if (key.startsWith('oai-') || key.startsWith('x-forwarded-') || key === 'forwarded' || key === 'x-request-id') continue;
          if (value !== undefined) headers.set(key, Array.isArray(value) ? value.join(', ') : value);
        }
        controller = new AbortController(); controllers.add(controller);
        req.on('aborted', () => controller.abort());
        res.on('close', () => { if (!res.writableEnded) controller.abort(); });
        const request = new Request(url, { method: req.method, headers, signal: controller.signal,
          ...(!['GET', 'HEAD'].includes(req.method) ? { body: Readable.toWeb(req), duplex: 'half' } : {}) });
        if (url.pathname.startsWith('/api/auth/')) response = await auth.handle(request, { ip: req.socket.remoteAddress || 'unknown' });
        else {
          const identity = await auth.authenticate(request);
          const context = { ...env, DB: db, AUTH_PROVIDER: 'local', AUTH_IDENTITY: identity, FLOWLINE_OWNER_EMAIL_HASH: auth.adminEmailHash() };
          if (url.pathname === '/api/diagnostics') {
            const requestOrigin = request.headers.get('Origin'), site = request.headers.get('Sec-Fetch-Site');
            const expectedIdentity = request.headers.get('X-Flowline-Workspace-Owner');
            if ((requestOrigin !== null && requestOrigin !== origin) || (site !== null && site !== 'same-origin' && !(request.method === 'GET' && site === 'none'))) response = json({ error: { code: 'forbidden_origin', message: '请从当前站点查看诊断信息。' } }, 403);
            else if (!identity) response = json({ error: { code: 'unauthorized', message: '请先登录。' } }, 401);
            else if (!identity.owner) response = json({ error: { code: 'forbidden', message: '仅管理员可查看服务诊断。' } }, 403);
            else if (expectedIdentity !== null && expectedIdentity !== identity.subject) response = json({ error: { code: 'account_changed', message: '账号已变化，请重新加载。' } }, 409);
            else if (request.method !== 'GET') response = new Response(null, { status: 405, headers: { Allow: 'GET' } });
            else {
              let readable = false;
              try { db.sqlite.prepare('SELECT 1').get(); readable = true; } catch { /* Report an unavailable database without its exception. */ }
              response = json({ version, nodeVersion: process.versions.node, sqlite: { readable }, ...diagnostics.snapshot(), capacity: { workspace: WORKSPACE_LIMITS, library: LIBRARY_LIMITS, collabStateBytes: MAX_COLLAB_STATE_BYTES } });
            }
          } else response = url.pathname === '/api/workspace' || url.pathname.startsWith('/api/workspace/') ? await workspaceStorage.handle(request, context)
            : url.pathname === '/api/library' || url.pathname.startsWith('/api/library/') ? await libraryStorage.handle(request, context)
            : url.pathname === '/api/model-settings' || url.pathname.startsWith('/api/model-settings/') ? await models.handle(request, context)
            : url.pathname.startsWith('/api/ai') ? await handleAiRequest(request, context, { resolveProvider: user => models.resolveProvider(user) })
            : url.pathname.startsWith('/api/collab') ? await handleCollabRequest(request, context)
              : await handleAccountRequest(request, context);
        }
        response ||= json({ error: { code: 'not_found', message: '接口不存在' } }, 404);
      } else if (!['GET', 'HEAD'].includes(req.method)) response = new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
      else if (['/', '/index.html'].includes(url.pathname.toLowerCase()) && !await auth.authenticate(new Request(url, { headers: { Cookie: req.headers.cookie || '' } }))) {
        const destination = new URL('/auth', origin);
        destination.searchParams.set('return_to', '/' + url.search);
        response = new Response(null, { status: 302, headers: { Location: destination.pathname + destination.search } });
      }
      else {
        const asset = url.pathname === '/' ? '/index.html' : url.pathname === '/auth' ? '/auth.html' : url.pathname;
        const extension = path.extname(asset);
        if (!/^\/[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(asset) || !mime[extension]) response = new Response('Not found', { status: 404 });
        else {
          try {
            const body = await fs.readFile(path.join(assets, asset.slice(1)));
            if (extension === '.js' || extension === '.css') {
              assetTag = `"${createHash('sha256').update(body).digest('base64url')}"`;
            }
            const unchanged = assetTag && matchesAssetTag(req.headers['if-none-match'], assetTag);
            response = new Response(unchanged || req.method === 'HEAD' ? null : body, {
              status: unchanged ? 304 : 200, headers: { 'Content-Type': mime[extension] },
            });
          }
          catch (error) { if (error.code !== 'ENOENT') throw error; response = new Response('Not found', { status: 404 }); }
        }
      }
      if (!res.destroyed) {
        let body = req.method === 'HEAD' || response.status === 304 ? undefined : Buffer.from(await response.arrayBuffer());
        if (body && url.pathname.startsWith('/api/') && response.status >= 400 && response.headers.get('Content-Type')?.includes('application/json')) {
          try {
            const payload = JSON.parse(body);
            if (payload?.error && typeof payload.error === 'object' && !Array.isArray(payload.error)) {
              payload.error.requestId = trace.requestId; body = Buffer.from(JSON.stringify(payload));
            }
          } catch { /* Preserve a non-JSON upstream response without inspecting or logging it. */ }
        }
        const securedHeaders = new Headers(response.headers);
        for (const [name, value] of Object.entries(security)) securedHeaders.set(name, value);
        // Unversioned URLs must be revalidated after every upgrade. Keep
        // HTML, API responses, redirects and errors on the no-store default.
        if (assetTag) {
          securedHeaders.set('Cache-Control', 'private, no-cache');
          securedHeaders.set('ETag', assetTag);
        }
        securedHeaders.set('X-Request-Id', trace.requestId);
        securedHeaders.delete('Content-Length');
        const headers = Object.fromEntries(securedHeaders);
        const cookies = response.headers.getSetCookie(); if (cookies.length) headers['set-cookie'] = cookies;
        res.writeHead(response.status, headers);
        res.end(body);
      }
    } catch {
      if (!res.destroyed && !res.headersSent) { res.writeHead(503, { ...security, 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { code: 'service_unavailable', message: '服务暂时不可用，请稍后重试。未保存的修改请保留或导出备份。', requestId: trace.requestId } })); }
      else if (!res.destroyed) res.destroy();
    } finally { if (controller) controllers.delete(controller); }
  });
  server.keepAliveTimeout = 5000;
  return { server, db, auth, origin, port, async close() {
    stopping = true;
    const timeout = setTimeout(() => { for (const controller of controllers) controller.abort(); server.closeAllConnections(); }, 10000); timeout.unref();
    await new Promise(resolve => server.close(resolve)); clearTimeout(timeout);
    await db.close();
  } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { process.loadEnvFile('.env.local'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const app = await createFlowlineServer();
  app.server.listen(app.port, process.env.HOST || '127.0.0.1', () => console.log(`Flowline local: ${app.origin}`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { app.close().then(() => process.exit(0), () => process.exit(1)); });
}
