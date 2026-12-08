import { handleAiRequest } from './ai-api.js';
import { handleAccountRequest } from './account-api.js';
import { handleCollabRequest } from './collab-api.js';
import assets from 'flowline:assets';

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  // Inline SVG and style attributes are integral to the editor; raster export
  // decodes an SVG blob. Scripts and network connections remain same-origin.
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self' https://chatgpt.com https://*.chatgpt.com https://chatgpt.site https://*.chatgpt.site",
};
function secured(response) {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) headers.set(name, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/ai' || url.pathname === '/api/ai/status') return secured(await handleAiRequest(request, env));
    if (['/api/account', '/api/access/request', '/api/admin/members', '/api/workspace'].includes(url.pathname)) return secured(await handleAccountRequest(request, env));
    if (url.pathname === '/api/collab' || url.pathname.startsWith('/api/collab/')) return secured(await handleCollabRequest(request, env));
    if (!['GET', 'HEAD'].includes(request.method)) return secured(new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } }));
    const asset = assets[url.pathname === '/' ? '/index.html' : url.pathname];
    if (!asset) return secured(new Response('Not found', { status: 404 }));
    return secured(new Response(request.method === 'HEAD' ? null : asset.body, { headers: { 'Content-Type': asset.type, 'Cache-Control': 'no-cache' } }));
  },
};
