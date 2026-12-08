import http from 'node:http';
import https from 'node:https';
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const MAX_BYTES = 512 * 1024;
const MAX_HEADERS = 16 * 1024;
export class ModelTransportError extends Error {
  constructor(code, message) { super(message); this.name = 'ModelTransportError'; this.code = code; }
}
const problem = (code, message) => new ModelTransportError(code, message);
const unsafe = () => problem('unsafe_model_url', '此地址不能直接访问。公网模型请使用 HTTPS；本地或内网模型需由部署管理员配置允许的服务地址。');
const invalidURL = () => problem('invalid_model_url', '请填写有效的模型接口根地址，不要包含账号、密码、查询参数或片段。');
const bareHost = url => url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname;

function parsedURL(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\u0000-\u0020\u007f\\]/.test(value.trim()) || /[\u0000-\u001f\u007f]/.test(value)) throw invalidURL();
  let url;
  try { url = new URL(value.trim()); } catch { throw invalidURL(); }
  if (!['https:', 'http:'].includes(url.protocol) || !url.hostname || url.username || url.password || url.search || url.hash) throw invalidURL();
  return url;
}

function allowlist(values) {
  if (!Array.isArray(values)) throw problem('invalid_allowed_origins', '模型地址允许列表配置无效，请联系部署管理员。');
  return new Set(values.map(value => {
    let url;
    try { url = parsedURL(value); } catch { throw problem('invalid_allowed_origins', '模型地址允许列表配置无效，请联系部署管理员。'); }
    if (url.pathname !== '/') throw problem('invalid_allowed_origins', '模型地址允许列表只能包含协议、主机和端口。');
    return url.origin;
  }));
}

function ipv4Number(address) {
  if (isIP(address) !== 4) return null;
  return address.split('.').reduce((result, part) => (result << 8n) | BigInt(part), 0n);
}
function ipv6Number(address) {
  if (isIP(address) !== 6) return null;
  let expanded = address.toLowerCase();
  if (expanded.includes('.')) {
    const index = expanded.lastIndexOf(':'), v4 = ipv4Number(expanded.slice(index + 1));
    if (v4 === null) return null;
    expanded = expanded.slice(0, index + 1) + (v4 >> 16n).toString(16) + ':' + (v4 & 65535n).toString(16);
  }
  const [left, right] = expanded.split('::');
  const head = left ? left.split(':') : [], tail = right ? right.split(':') : [];
  const words = expanded.includes('::') ? [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail] : head;
  if (words.length !== 8) return null;
  return words.reduce((value, word) => (value << 16n) | BigInt('0x' + word), 0n);
}
const inPrefix = (value, prefix, bits, size) => (value >> BigInt(size - bits)) === (prefix >> BigInt(size - bits));
const v4Denied = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
].map(([address, bits]) => [ipv4Number(address), bits]);
const v6Denied = [
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3ffe::', 16], ['3fff::', 20],
].map(([address, bits]) => [ipv6Number(address), bits]);

// Conservative globally-routable unicast policy. Special-purpose, transition,
// mapped, documentation and multicast ranges are excluded. Explicit operator
// origins are the only way to enable a trusted local/private model service.
function globalAddress(address) {
  const family = isIP(address);
  if (family === 4) {
    const value = ipv4Number(address);
    return !v4Denied.some(([prefix, bits]) => inPrefix(value, prefix, bits, 32));
  }
  if (family === 6) {
    const value = ipv6Number(address);
    return inPrefix(value, ipv6Number('2000::'), 3, 128) && !v6Denied.some(([prefix, bits]) => inPrefix(value, prefix, bits, 128));
  }
  return false;
}

function validateTarget(url, origins) {
  if (origins.has(url.origin)) return;
  if (url.protocol !== 'https:') throw unsafe();
  const hostname = bareHost(url).replace(/\.$/, '').toLowerCase();
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) throw unsafe();
  if (isIP(hostname) && !globalAddress(hostname)) throw unsafe();
}

export function normalizeModelBaseUrl(input, { allowedOrigins = [] } = {}) {
  const url = parsedURL(input);
  validateTarget(url, allowlist(allowedOrigins));
  if (/\/chat\/completions\/?$/i.test(url.pathname)) throw problem('invalid_model_url', '请填写接口根地址（例如 https://模型服务地址/v1），不要包含 /chat/completions。');
  return url.toString().replace(/\/+$/, '');
}

function safeNetworkError(error) {
  if (error instanceof ModelTransportError || error?.name === 'AbortError') return error;
  const code = String(error?.code || '');
  if (code === 'EPROTO' || /TLS|CERT|SSL|SELF_SIGNED|UNABLE_TO_VERIFY|DEPTH_ZERO/.test(code)) return problem('model_tls_error', '模型服务的 HTTPS 证书或握手验证失败，请检查服务地址和证书。');
  return problem('model_network_error', '无法连接模型服务，请检查地址、端口和网络后重试。');
}

/** A fetch-shaped transport for user-supplied endpoints, independent of proxies. */
export function createSafeModelFetch({ allowedOrigins = [], lookup = dnsLookup, timeoutMs = 90000 } = {}) {
  const origins = allowlist(allowedOrigins);
  const timeout = Math.min(90000, Math.max(1, Number(timeoutMs) || 90000));
  return async function safeModelFetch(input, options = {}) {
    const url = parsedURL(typeof input === 'string' ? input : input?.href);
    validateTarget(url, origins);
    if ((options.method || 'GET').toUpperCase() !== 'POST') throw problem('invalid_model_request', '模型接口仅支持 POST 请求。');
    const body = typeof options.body === 'string' ? Buffer.from(options.body) : options.body instanceof Uint8Array ? Buffer.from(options.body) : null;
    if (!body) throw problem('invalid_model_request', '模型请求内容必须是 JSON 文本。');
    if (body.length > MAX_BYTES) throw problem('model_request_too_large', '模型请求内容过大，请缩短输入。');
    let supplied;
    try { supplied = new Headers(options.headers || {}); } catch { throw problem('invalid_model_request', '模型请求头无效。'); }
    const headers = { accept: 'application/json', 'content-type': 'application/json', 'content-length': String(body.length) };
    let headerBytes = 0;
    for (const [name, value] of supplied) {
      if (!['authorization', 'content-type', 'accept'].includes(name)) throw problem('invalid_model_request', '模型请求头不受支持。');
      headerBytes += Buffer.byteLength(name) + Buffer.byteLength(value);
      if (headerBytes > MAX_HEADERS) throw problem('invalid_model_request', '模型请求头过长。');
      headers[name] = value;
    }
    if (options.signal?.aborted) throw new DOMException('请求已取消', 'AbortError');
    const hostname = bareHost(url), explicit = origins.has(url.origin);
    return new Promise((resolve, reject) => {
      let settled = false, outgoing, incoming;
      const finish = (error, value) => {
        if (settled) return;
        settled = true; clearTimeout(timer); options.signal?.removeEventListener('abort', onAbort);
        if (error) { incoming?.destroy(); outgoing?.destroy(); reject(safeNetworkError(error)); }
        else resolve(value);
      };
      const onAbort = () => finish(new DOMException('请求已取消', 'AbortError'));
      const timer = setTimeout(() => finish(problem('model_timeout', '模型服务响应超时，请稍后重试。')), timeout);
      options.signal?.addEventListener('abort', onAbort, { once: true });
      const start = async () => {
        let addresses;
        try { addresses = isIP(hostname) ? [{ address: hostname, family: isIP(hostname) }] : await lookup(hostname, { all: true, verbatim: true }); }
        catch { throw problem('model_dns_error', '无法解析模型服务地址，请检查地址后重试。'); }
        if (settled) return;
        if (!Array.isArray(addresses) || !addresses.length || addresses.length > 64 || addresses.some(item => !item || ![4, 6].includes(item.family) || isIP(item.address) !== item.family)) throw problem('model_dns_error', '模型服务地址未返回有效的网络地址。');
        if (!explicit && addresses.some(item => !globalAddress(item.address))) throw unsafe();
        const pinned = addresses.map(({ address, family }) => ({ address, family }));
        // Validate ALL DNS answers once, then connect using only this snapshot.
        // Node's IPv4/IPv6 family fallback may use the array; it cannot re-resolve.
        const pinnedLookup = (_hostname, requested, callback) => {
          const family = typeof requested === 'number' ? requested : requested?.family;
          const choices = family ? pinned.filter(item => item.family === family) : pinned;
          if (!choices.length) { callback(problem('model_dns_error', '模型服务地址没有可用的网络协议。')); return; }
          if (requested?.all) callback(null, choices);
          else callback(null, choices[0].address, choices[0].family);
        };
        const transport = url.protocol === 'https:' ? https : http;
        outgoing = transport.request(url, {
          method: 'POST', headers, agent: false, lookup: pinnedLookup,
          maxHeaderSize: MAX_HEADERS, rejectUnauthorized: true,
          ...(url.protocol === 'https:' && !isIP(hostname) ? { servername: hostname } : {}),
        }, response => {
          incoming = response;
          if (settled) { response.destroy(); return; }
          const sizeHeader = response.headers['content-length'];
          if (sizeHeader && (!/^\d+$/.test(sizeHeader) || Number(sizeHeader) > MAX_BYTES)) { finish(problem('model_response_too_large', '模型响应内容过大，请减少生成内容后重试。')); return; }
          const chunks = []; let size = 0;
          response.on('data', chunk => {
            size += chunk.length;
            if (size > MAX_BYTES) { finish(problem('model_response_too_large', '模型响应内容过大，请减少生成内容后重试。')); return; }
            chunks.push(chunk);
          });
          response.on('aborted', () => finish(problem('model_network_error', '模型连接提前中断，请重试。')));
          response.on('error', error => finish(error));
          response.on('end', () => {
            if (settled) return;
            try {
              const status = response.statusCode;
              const outputHeaders = new Headers();
              for (const [name, value] of Object.entries(response.headers)) if (value !== undefined) outputHeaders.set(name, Array.isArray(value) ? value.join(', ') : value);
              // Never follow Location, including redirects to another public host.
              finish(null, new Response([204, 205, 304].includes(status) ? null : Buffer.concat(chunks), { status, headers: outputHeaders }));
            } catch { finish(problem('model_network_error', '模型服务返回了无效的 HTTP 响应。')); }
          });
        });
        outgoing.on('error', error => finish(error));
        outgoing.on('upgrade', (_response, socket) => { socket.destroy(); finish(problem('model_network_error', '模型服务不支持此 HTTP 请求。')); });
        outgoing.end(body);
      };
      start().catch(error => finish(error));
    });
  };
}
