import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** Read-only health probe. It never reads accounts, model keys, file content or cookies. */
export async function diagnose({ env = process.env, url: suppliedUrl } = {}) {
  const version = JSON.parse(await fs.readFile(new URL('../package.json', import.meta.url), 'utf8')).version;
  const runtime = { ok: Number(process.versions.node.split('.')[0]) >= 24, nodeVersion: process.versions.node };
  let destination, host;
  try {
    const publicURL = new URL(env.FLOWLINE_PUBLIC_ORIGIN || `http://localhost:${env.PORT || 4173}`);
    destination = new URL(suppliedUrl || `http://127.0.0.1:${env.PORT || 4173}`);
    for (const candidate of [publicURL, destination]) if (!['http:', 'https:'].includes(candidate.protocol) || candidate.username || candidate.password || candidate.pathname !== '/' || candidate.search || candidate.hash) throw new Error('origin');
    host = suppliedUrl ? destination.host : publicURL.host;
  } catch { return { ok: false, version, checks: { runtime, service: { ok: false, reason: 'invalid_origin' } }, nextStep: '检查 PORT、FLOWLINE_PUBLIC_ORIGIN 或 --url；地址只能包含协议、主机和端口。' }; }
  const service = await new Promise(resolve => {
    let finished = false, timer;
    const done = result => { if (!finished) { finished = true; clearTimeout(timer); resolve(result); } };
    const request = (destination.protocol === 'https:' ? https : http).request(new URL('/api/health', destination), { method: 'GET', headers: { Host: host, Accept: 'application/json' } }, response => {
      const chunks = []; let bytes = 0;
      response.on('data', chunk => { bytes += chunk.length; if (bytes > 65536) { done({ ok: false, reason: 'invalid_response' }); response.destroy(); } else chunks.push(chunk); });
      response.on('error', () => done({ ok: false, reason: 'connection_interrupted' }));
      response.on('end', () => {
        const status = response.statusCode, id = response.headers['x-request-id'];
        const requestId = typeof id === 'string' && /^[a-f0-9]{32}$/.test(id) ? id : undefined;
        let data; try { data = JSON.parse(Buffer.concat(chunks)); } catch { /* Never print an unexpected body. */ }
        done({ ok: status === 200 && data?.ok === true && data?.storage === 'sqlite', status, ...(requestId ? { requestId } : {}), sqliteReadable: status === 200 && data?.ok === true && data?.storage === 'sqlite' });
      });
    });
    timer = setTimeout(() => { done({ ok: false, reason: 'timeout' }); request.destroy(); }, 4000);
    request.on('error', error => done({ ok: false, reason: error.code === 'ECONNREFUSED' ? 'not_running' : 'connection_failed' }));
    request.end();
  });
  return { ok: runtime.ok && service.ok, version, checks: { runtime, service }, ...(!service.ok ? { nextStep: service.status === 421 ? '服务地址不匹配，检查 FLOWLINE_PUBLIC_ORIGIN。' : '检查服务是否启动；查看最近日志，按请求编号定位失败。' } : {}) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { process.loadEnvFile('.env.local'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || args[0] !== '--url')) { console.error('用法：node scripts/diagnose.mjs [--url https://flowline.example.com]'); process.exitCode = 2; }
  else { const report = await diagnose({ url: args[1] }); console.log(JSON.stringify(report, null, 2)); process.exitCode = report.ok ? 0 : 1; }
}
