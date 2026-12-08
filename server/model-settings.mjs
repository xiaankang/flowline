import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open } from 'node:fs/promises';
import path from 'node:path';
import { AccountApiError, requireMembership } from '../worker/account-api.js';
import { providerConfig } from '../worker/ai-api.js';
import { createD1AiRateLimiter, AiQuotaUnavailableError } from '../worker/ai-rate-limit.js';
import { createSafeModelFetch, normalizeModelBaseUrl, ModelTransportError } from './model-transport.mjs';

export class ModelSettingsError extends AccountApiError {}
const fail = (status, code, message, retryAfter) => new ModelSettingsError(status, code, message, retryAfter);
const invalid = message => fail(400, 'invalid_request', message);
const unavailable = () => fail(503, 'model_settings_unavailable', '模型配置暂时不可用，请稍后重试');
const conflict = () => fail(409, 'model_settings_conflict', '模型配置已在另一窗口更新，请重新读取后再操作');
const cancelled = () => fail(499, 'cancelled', '已取消连接测试');
const reply = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers } });
const validSubject = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const keys = (value, allowed) => { if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key))) throw invalid('模型配置字段不正确'); };
const revision = value => { if (!Number.isSafeInteger(value) || value < 0) throw invalid('请重新读取模型配置后再操作'); return value; };
function modelName(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/.test(value.trim())) throw invalid('请填写有效的模型名称（最多 128 字符）');
  return value.trim();
}
function apiKey(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\s\u0000-\u001f\u007f]/.test(value.trim())) throw invalid('API Key 格式不正确，请检查后重新填写');
  return value.trim();
}
function checkOrigin(request) {
  const origin = new URL(request.url).origin, supplied = request.headers.get('Origin'), site = request.headers.get('Sec-Fetch-Site');
  if ((!['GET', 'HEAD'].includes(request.method) && supplied !== origin) || (supplied !== null && supplied !== origin) || (site !== null && site !== 'same-origin' && !(request.method === 'GET' && site === 'none'))) throw fail(403, 'forbidden_origin', '请从当前绘图页面发起请求');
}
async function readBytes(stream, maximum, signal, message) {
  if (!stream) return new Uint8Array();
  const reader = stream.getReader(), chunks = []; let size = 0;
  const abort = () => { reader.cancel().catch(() => {}); };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    while (true) {
      if (signal?.aborted) throw cancelled();
      const { value, done } = await reader.read();
      if (signal?.aborted) throw cancelled();
      if (done) break;
      size += value.byteLength;
      if (size > maximum) { await reader.cancel(); throw message; }
      chunks.push(value);
    }
  } finally { signal?.removeEventListener('abort', abort); reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}
async function readBody(request) {
  if ((request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase() !== 'application/json') throw fail(415, 'invalid_request', '请使用 JSON 格式提交配置');
  const length = request.headers.get('Content-Length');
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > 12288)) throw fail(413, 'request_too_large', '模型配置内容过大');
  const bytes = await readBytes(request.body, 12288, request.signal, fail(413, 'request_too_large', '模型配置内容过大'));
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw invalid('请求不是有效的 JSON'); }
}

async function encryptionKey(db, directory) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const filename = path.join(directory, 'model-config-key');
  let file;
  try { file = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW); }
  catch (error) {
    if (error.code !== 'ENOENT') throw new Error('Model encryption key cannot be safely opened');
    if (db.sqlite.prepare('SELECT 1 FROM flowline_model_settings WHERE api_key_encrypted IS NOT NULL LIMIT 1').get()) throw new Error('Model encryption key is missing; restore model-config-key from the same backup before starting');
    try {
      const generated = randomBytes(32);
      file = await open(filename, constants.O_CREAT | constants.O_EXCL | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
      await file.writeFile(generated);
    } catch (failure) {
      await file?.close(); file = undefined;
      if (failure.code !== 'EEXIST') throw failure;
      file = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
    }
  }
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size !== 32) throw new Error('Model encryption key is invalid; restore its original backup');
    await file.chmod(0o600);
    // Persist both the bytes and directory entry before any ciphertext can be
    // written. Repeat on reopen so an interrupted first initialization is safe.
    await file.sync();
    const folder = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try { await folder.sync(); } finally { await folder.close(); }
    const bytes = await file.readFile();
    // A just-created descriptor is positioned at EOF after writeFile.
    if (bytes.length === 32) return bytes;
    const reread = Buffer.alloc(32); const read = await file.read(reread, 0, 32, 0);
    if (read.bytesRead !== 32) throw new Error('Model encryption key is invalid');
    return reread;
  } finally { await file.close(); }
}

/** Credentials remain per-account and encrypted; public DTOs never include them. */
export async function createModelSettings({ db, dataDirectory, env = {}, transport, now = Date.now, timeoutMs = 15000 }) {
  const master = await encryptionKey(db, dataDirectory);
  const allowedOrigins = typeof env.FLOWLINE_LLM_ALLOWED_ORIGINS === 'string' ? env.FLOWLINE_LLM_ALLOWED_ORIGINS.split(',').map(value => value.trim()).filter(Boolean) : [];
  const safeFetch = transport || createSafeModelFetch({ allowedOrigins });
  const defaults = providerConfig(env), limiter = createD1AiRateLimiter(db, { now });
  const rowFor = subject => db.sqlite.prepare('SELECT * FROM flowline_model_settings WHERE subject=?').get(subject);
  const getRevision = row => row?.revision || 0;
  const readSafe = row => ({
    source: row?.mode === 'personal' ? 'personal' : defaults.configured ? 'default' : 'none',
    configured: row?.mode === 'personal' ? !!row.api_key_encrypted : !!defaults.configured,
    revision: getRevision(row),
    personal: { baseUrl: row?.base_url || '', model: row?.model || '', hasApiKey: !!row?.api_key_encrypted, enabled: row?.mode === 'personal' },
    default: { configured: !!defaults.configured, model: defaults.configured ? defaults.model : '' },
  });
  const encrypt = (secret, subject) => {
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', master, iv); cipher.setAAD(Buffer.from(subject));
    const encrypted = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
    return ['v1', iv.toString('base64url'), encrypted.toString('base64url'), cipher.getAuthTag().toString('base64url')].join('.');
  };
  const decrypt = (encrypted, subject) => {
    try {
      const [version, iv, text, tag, extra] = encrypted.split('.');
      if (version !== 'v1' || extra || !iv || !text || !tag) throw unavailable();
      const decipher = createDecipheriv('aes-256-gcm', master, Buffer.from(iv, 'base64url')); decipher.setAAD(Buffer.from(subject)); decipher.setAuthTag(Buffer.from(tag, 'base64url'));
      return Buffer.concat([decipher.update(Buffer.from(text, 'base64url')), decipher.final()]).toString('utf8');
    } catch { throw fail(503, 'model_key_unavailable', '无法读取已保存的模型密钥，请恢复配套的加密密钥备份，或重新填写 API Key'); }
  };
  function normalize(value) {
    if (typeof value !== 'string' || value.length > 2048) throw invalid('请填写有效的模型接口地址（最多 2048 字符）');
    try { return normalizeModelBaseUrl(value, { allowedOrigins }); }
    catch (error) { if (error instanceof ModelTransportError) throw fail(400, error.code, error.message); throw invalid('模型接口地址无效'); }
  }
  function candidate(body, row, subject) {
    keys(body, ['expectedRevision', 'mode', 'baseUrl', 'model', 'apiKey']);
    if (revision(body.expectedRevision) !== getRevision(row)) throw conflict();
    if (!['personal', 'default'].includes(body.mode)) throw invalid('请选择自己的模型或默认模型');
    if (body.mode === 'default') {
      if (['baseUrl', 'model', 'apiKey'].some(key => Object.hasOwn(body, key))) throw invalid('选择默认模型时不需要提交个人模型参数');
      return { mode: 'default', baseUrl: row?.base_url || '', model: row?.model || '', encrypted: row?.api_key_encrypted || null, config: defaults, fetchImpl: fetch, source: defaults.configured ? 'default' : 'none' };
    }
    const baseUrl = normalize(body.baseUrl), model = modelName(body.model), supplied = body.apiKey === undefined ? '' : apiKey(body.apiKey);
    if (!supplied && (!row?.api_key_encrypted || baseUrl !== row.base_url)) throw invalid('首次配置或更改接口地址时，请重新填写 API Key');
    const key = supplied || decrypt(row.api_key_encrypted, subject);
    return { mode: 'personal', baseUrl, model, encrypted: supplied ? encrypt(key, subject) : row.api_key_encrypted, config: { configured: true, model, key, endpoint: baseUrl.replace(/\/+$/, '') + '/chat/completions' }, fetchImpl: safeFetch, source: 'personal' };
  }
  async function resolveProvider(user) {
    if (!validSubject(user?.subject) || !user.allowed || !['owner', 'member'].includes(user.role)) throw fail(403, 'membership_required', '请先登录并获准访问后配置模型');
    const row = rowFor(user.subject);
    if (row?.mode !== 'personal') return { config: defaults, fetchImpl: fetch, source: defaults.configured ? 'default' : 'none' };
    const baseUrl = normalize(row.base_url);
    return { config: { configured: true, model: row.model, key: decrypt(row.api_key_encrypted, user.subject), endpoint: baseUrl.replace(/\/+$/, '') + '/chat/completions' }, fetchImpl: safeFetch, source: 'personal' };
  }
  async function save(request, context, user, row, body, deleting = false) {
    let next;
    if (deleting) { keys(body, ['expectedRevision']); if (revision(body.expectedRevision) !== getRevision(row)) throw conflict(); next = { mode: 'default', baseUrl: '', model: '', encrypted: null }; }
    else next = candidate(body, row, user.subject);
    if (request.signal.aborted) throw cancelled();
    const canUse = user.role === 'owner' ? 1 : 0;
    const statement = db.prepare(`INSERT INTO flowline_model_settings(subject,mode,base_url,model,api_key_encrypted,revision,updated_at)
      SELECT ?,?,?,?,?,1,? WHERE (?=1 OR EXISTS(SELECT 1 FROM flowline_members WHERE subject=? AND status='member'))
      AND (?=0 OR EXISTS(SELECT 1 FROM flowline_model_settings WHERE subject=? AND revision=?))
      ON CONFLICT(subject) DO UPDATE SET mode=excluded.mode,base_url=excluded.base_url,model=excluded.model,api_key_encrypted=excluded.api_key_encrypted,revision=flowline_model_settings.revision+1,updated_at=excluded.updated_at
      WHERE flowline_model_settings.revision=? AND (?=1 OR EXISTS(SELECT 1 FROM flowline_members WHERE subject=? AND status='member')) RETURNING *`).bind(user.subject, next.mode, next.baseUrl, next.model, next.encrypted, now(), canUse, user.subject, body.expectedRevision, user.subject, body.expectedRevision, body.expectedRevision, canUse, user.subject);
    const [result] = await db.batch([statement]);
    if (!result.results.length) { await requireMembership(request, context); throw conflict(); }
    return reply(readSafe(result.results[0]));
  }
  async function testConnection(request, user, draft) {
    if (!draft.config.configured) throw fail(409, 'not_configured', '当前实例还没有默认模型，请选择并配置自己的模型');
    if (request.signal.aborted) throw cancelled();
    const lease = await limiter.acquire(user.subject);
    if (!lease.allowed) throw fail(429, lease.code || 'rate_limited', '模型请求过于频繁，请稍后再测试；连接测试与 AI 绘图共用额度', lease.retryAfter || 30);
    const controller = new AbortController(); let timedOut = false, rejectInterrupted;
    const interrupted = new Promise((_, reject) => { rejectInterrupted = reject; });
    const abort = () => { controller.abort(); rejectInterrupted(cancelled()); };
    request.signal.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => { timedOut = true; controller.abort(); rejectInterrupted(fail(504, 'model_test_timeout', '连接测试超时，请检查接口地址或稍后重试')); }, Math.max(1, Math.min(timeoutMs, 15000)));
    try {
      const run = async () => {
        if (request.signal.aborted) throw cancelled();
        const response = await draft.fetchImpl(draft.config.endpoint, { method: 'POST', redirect: 'manual', signal: controller.signal, headers: { Authorization: `Bearer ${draft.config.key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: draft.config.model, messages: [{ role: 'user', content: 'Reply exactly OK.' }], max_tokens: 16, temperature: 0, stream: false }) });
        if (!response.ok) {
          response.body?.cancel().catch(() => {});
          if ([401, 403].includes(response.status)) throw fail(400, 'model_auth_failed', '模型服务拒绝了认证，请检查 API Key 和模型访问权限');
          if (response.status === 404) throw fail(400, 'model_endpoint_not_found', '模型接口或模型不存在，请检查 Base URL 和模型名称');
          if (response.status === 429) throw fail(429, 'provider_rate_limited', '模型服务额度不足或请求过多，请检查服务商账户后重试', 30);
          if (response.status >= 300 && response.status < 400) throw fail(400, 'model_redirect_blocked', '模型接口发生跳转，请直接填写最终接口地址');
          throw fail(502, 'model_test_failed', '模型服务未接受测试请求，请检查接口兼容性与模型名称');
        }
        const bytes = await readBytes(response.body, 65536, controller.signal, fail(502, 'model_test_invalid_response', '模型测试响应过大，请检查接口兼容性'));
        let payload; try { payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { throw fail(502, 'model_test_invalid_response', '接口没有返回有效的 Chat Completions 响应'); }
        if (payload?.error || typeof payload?.choices?.[0]?.message?.content !== 'string' || !payload.choices[0].message.content.trim()) throw fail(502, 'model_test_invalid_response', '模型没有返回有效文字，请检查模型是否支持 Chat Completions');
        return reply({ ok: true, model: draft.config.model, source: draft.source });
      };
      return await Promise.race([run(), interrupted]);
    } catch (error) {
      if (timedOut) throw fail(504, 'model_test_timeout', '连接测试超时，请检查接口地址或稍后重试');
      if (request.signal.aborted) throw cancelled();
      if (error instanceof AccountApiError) throw error;
      if (error instanceof ModelTransportError) throw fail(400, error.code, error.message);
      throw fail(502, 'model_connection_failed', '无法连接模型服务，请检查地址、网络和 HTTPS 证书');
    } finally { clearTimeout(timer); request.signal.removeEventListener('abort', abort); await lease.release(); }
  }
  return {
    resolveProvider,
    async handle(request, context) {
      const url = new URL(request.url);
      if (!['/api/model-settings', '/api/model-settings/test'].includes(url.pathname)) return null;
      try {
        const methods = url.pathname.endsWith('/test') ? ['POST'] : ['GET', 'PUT', 'DELETE'];
        if (!methods.includes(request.method)) return reply({ error: { code: 'method_not_allowed', message: '请求方式不受支持' } }, 405, { Allow: methods.join(', ') });
        if (url.search) throw invalid('模型配置接口不接受查询参数');
        checkOrigin(request);
        const user = await requireMembership(request, context);
        if (request.headers.get('X-Flowline-Workspace-Owner') !== user.subject) throw fail(409, 'account_changed', '当前登录账号已变化，请重新打开模型设置');
        const row = rowFor(user.subject);
        if (request.method === 'GET') return reply(readSafe(row));
        const body = await readBody(request);
        if (url.pathname.endsWith('/test')) return await testConnection(request, user, candidate(body, row, user.subject));
        return await save(request, context, user, row, body, request.method === 'DELETE');
      } catch (error) {
        const safe = error instanceof AccountApiError ? error : error instanceof AiQuotaUnavailableError ? fail(503, 'quota_unavailable', 'AI 使用额度暂时无法确认，请稍后重试', 30) : unavailable();
        return reply({ error: { code: safe.code, message: safe.message }, ...(safe.status === 401 ? { signInUrl: '/auth' } : {}) }, safe.status, safe.retryAfter ? { 'Retry-After': String(safe.retryAfter) } : {});
      }
    },
  };
}
