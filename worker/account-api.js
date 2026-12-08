import { validateWorkspace, MAX_WORKSPACE_BYTES } from '../dist/workspace-schema.js';

const SIGN_IN = '/signin-with-chatgpt?return_to=%2F';
const SIGN_OUT = '/signout-with-chatgpt?return_to=%2F';
const DAY = 86_400_000;
const PATHS = new Set(['/api/account', '/api/access/request', '/api/admin/members', '/api/workspace']);
const EMPTY = () => ({ version: 1, documents: [], templates: [], currentId: null });

export class AccountApiError extends Error {
  constructor(status, code, message, retryAfter) { super(message); Object.assign(this, { status, code, retryAfter }); }
}
const fail = (status, code, message, retryAfter) => new AccountApiError(status, code, message, retryAfter);
const unavailable = () => fail(503, 'storage_unavailable', '账号云空间暂时不可用，请稍后重试');
const reply = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers } });
const validSubject = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
async function digest(value) { return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))].map(byte => byte.toString(16).padStart(2, '0')).join(''); }
export const hashAccountSubject = user => digest(`flowline-account-v1\u0000${user}`);
export const hashOwnerEmail = email => digest(email.trim().toLowerCase());

function checkOrigin(request) {
  const origin = new URL(request.url).origin, supplied = request.headers.get('Origin'), site = request.headers.get('Sec-Fetch-Site');
  const mutation = !['GET', 'HEAD'].includes(request.method);
  if ((mutation && supplied !== origin) || (supplied !== null && supplied !== origin) || (site !== null && site !== 'same-origin' && !(request.method === 'GET' && site === 'none'))) throw fail(403, 'forbidden_origin', '请从当前绘图页面发起请求');
}
function dbFor(env) {
  if (!env?.DB || typeof env.DB.prepare !== 'function' || typeof env.DB.batch !== 'function') throw unavailable();
  return env.DB;
}
async function query(env, statements) {
  try {
    const db = dbFor(env), results = await db.batch(statements.map(([sql, ...values]) => { const statement = db.prepare(sql); return values.length ? statement.bind(...values) : statement; }));
    if (!Array.isArray(results) || results.length !== statements.length || results.some(result => result?.success !== true || !Array.isArray(result.results))) throw unavailable();
    return results.map(result => result.results);
  } catch { throw unavailable(); }
}
async function identity(request, env) {
  // Self-hosted identity is supplied by the server after validating its session
  // cookie. It never falls back to caller-controlled Sites identity headers.
  if (env?.AUTH_PROVIDER === 'local') return env.AUTH_IDENTITY || null;
  const user = request.headers.get('oai-authenticated-user-id')?.trim();
  if (!user || user.length > 512 || /[\s\u0000-\u001f\u007f]/.test(user)) return null;
  const email = (request.headers.get('oai-authenticated-user-email') || '').trim().toLowerCase();
  if (email.length > 320 || /[\u0000-\u001f\u007f]/.test(email)) throw fail(401, 'unauthorized', '账号身份信息无效，请重新登录');
  let name = request.headers.get('oai-authenticated-user-full-name') || '';
  if (request.headers.get('oai-authenticated-user-full-name-encoding') === 'percent-encoded-utf-8') { try { name = decodeURIComponent(name); } catch { name = ''; } }
  name = name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80) || email || '已登录用户';
  const ownerHash = typeof env?.FLOWLINE_OWNER_EMAIL_HASH === 'string' ? env.FLOWLINE_OWNER_EMAIL_HASH.trim().toLowerCase() : '';
  const owner = !!email && /^[a-f0-9]{64}$/.test(ownerHash) && await hashOwnerEmail(email) === ownerHash;
  return { subject: await hashAccountSubject(user), name, email, owner };
}
function publicAccount(user, member, env) {
  const role = user?.owner ? 'owner' : member?.status || 'visitor';
  return { authenticated: !!user, subject: user?.subject || null, name: member?.name || user?.name || '', ...(user?.email ? { email: user.email } : {}), role, allowed: role === 'owner' || role === 'member', signInUrl: env?.AUTH_PROVIDER === 'local' ? '/auth' : SIGN_IN, signOutUrl: env?.AUTH_PROVIDER === 'local' ? '/auth?mode=logout' : SIGN_OUT, ...(env?.AUTH_PROVIDER === 'local' ? { authProvider: 'local' } : {}) };
}
async function account(request, env) {
  const user = await identity(request, env);
  if (!user || user.owner) return { user, account: publicAccount(user, undefined, env) };
  const [[member]] = await query(env, [['SELECT * FROM flowline_members WHERE subject = ?', user.subject]]);
  return { user, member, account: publicAccount(user, member, env) };
}
export async function requireMembership(request, env) {
  const result = await account(request, env);
  if (!result.user) throw fail(401, 'unauthorized', '请先登录后使用账号空间');
  if (!result.account.allowed) throw fail(403, result.account.role === 'blocked' ? 'access_blocked' : 'membership_required', result.account.role === 'blocked' ? '当前账号的使用权限已停用' : '请先申请使用，等待管理员批准');
  return result.account;
}
function memberView(row) {
  return { subject: row.subject, name: row.name, email: row.email, status: row.status, message: row.message, createdAt: new Date(row.created_at).toISOString(), updatedAt: new Date(row.updated_at).toISOString() };
}
function keys(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key))) throw fail(400, 'invalid_request', '请求字段不正确');
}
function text(value, name, limit, required = false) {
  if (typeof value !== 'string' || value.length > limit || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) throw fail(400, 'invalid_request', `${name}须为不超过 ${limit} 字的文字`);
  const trimmed = value.trim(); if (required && !trimmed) throw fail(400, 'invalid_request', `请填写${name}`); return trimmed;
}
async function readBody(request, maxBytes) {
  if ((request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase() !== 'application/json') throw fail(415, 'invalid_request', '请使用 JSON 格式提交请求');
  const declared = request.headers.get('Content-Length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maxBytes)) throw fail(413, 'request_too_large', '请求内容超过允许的大小');
  const reader = request.body?.getReader(); if (!reader) throw fail(400, 'invalid_request', '请求内容不能为空');
  const chunks = []; let total = 0;
  try {
    while (true) {
      if (request.signal.aborted) throw fail(499, 'cancelled', '请求已取消');
      const { value, done } = await reader.read(); if (done) break;
      total += value.byteLength;
      if (total > maxBytes) { await reader.cancel(); throw fail(413, 'request_too_large', '请求内容超过允许的大小'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const all = new Uint8Array(total); let offset = 0;
  chunks.forEach(chunk => { all.set(chunk, offset); offset += chunk.length; });
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(all)); }
  catch { throw fail(400, 'invalid_request', '请求不是有效的 JSON'); }
}

async function requestAccess(request, env, current, now) {
  if (!current.user) throw fail(401, 'unauthorized', '请先登录再申请使用');
  if (current.account.role === 'blocked') throw fail(403, 'access_blocked', '当前账号已停用，不能再次申请');
  const body = await readBody(request, 8192); keys(body, ['name', 'message']);
  const name = text(body.name, '姓名', 80, true), message = text(body.message ?? '', '申请说明', 500);
  if (current.account.allowed) return reply(current.account);
  const timestamp = now(), day = Math.floor(timestamp / DAY), token = crypto.randomUUID(), user = current.user;
  const results = await query(env, [
    ['DELETE FROM flowline_access_attempts WHERE utc_day < ?', day - 1],
    [`INSERT INTO flowline_members (subject,name,email,status,message,created_at,updated_at,request_token)
      SELECT ?,?,?,'pending',?,?,?,? WHERE
      NOT EXISTS (SELECT 1 FROM flowline_members WHERE subject=? AND status IN ('member','blocked'))
      AND (EXISTS (SELECT 1 FROM flowline_members WHERE subject=?) OR (SELECT COUNT(*) FROM flowline_members)<1000)
      AND COALESCE((SELECT requests FROM flowline_access_attempts WHERE subject=? AND utc_day=?),0)<5
      AND COALESCE((SELECT MAX(last_at) FROM flowline_access_attempts WHERE subject=?),-60000)<=?
      AND COALESCE((SELECT requests FROM flowline_access_attempts WHERE subject='global' AND utc_day=?),0)<100
      ON CONFLICT(subject) DO UPDATE SET name=excluded.name,email=excluded.email,message=excluded.message,updated_at=excluded.updated_at,request_token=excluded.request_token WHERE status='pending'
      RETURNING subject`, user.subject, name, user.email, message, timestamp, timestamp, token, user.subject, user.subject, user.subject, day, user.subject, timestamp - 60000, day],
    [`INSERT INTO flowline_access_attempts(subject,utc_day,requests,last_at) SELECT ?,?,1,? WHERE EXISTS(SELECT 1 FROM flowline_members WHERE subject=? AND request_token=?)
      ON CONFLICT(subject,utc_day) DO UPDATE SET requests=requests+1,last_at=excluded.last_at`, user.subject, day, timestamp, user.subject, token],
    [`INSERT INTO flowline_access_attempts(subject,utc_day,requests,last_at) SELECT 'global',?,1,? WHERE EXISTS(SELECT 1 FROM flowline_members WHERE subject=? AND request_token=?)
      ON CONFLICT(subject,utc_day) DO UPDATE SET requests=requests+1,last_at=excluded.last_at`, day, timestamp, user.subject, token],
    ['SELECT * FROM flowline_members WHERE subject=?', user.subject],
    ["SELECT (SELECT COUNT(*) FROM flowline_members) AS total, COALESCE((SELECT requests FROM flowline_access_attempts WHERE subject='global' AND utc_day=?),0) AS global_count, COALESCE((SELECT requests FROM flowline_access_attempts WHERE subject=? AND utc_day=?),0) AS user_count", day, user.subject, day],
  ]);
  const member = results[4][0];
  if (!results[1].length) {
    if (member?.status === 'blocked') throw fail(403, 'access_blocked', '当前账号已停用，不能再次申请');
    if (member?.status === 'member') return reply(publicAccount(user, member, env));
    const counts = results[5][0];
    if (!member && counts.total >= 1000) throw fail(429, 'access_requests_full', '申请列表暂时已满，请稍后再试', 3600);
    throw fail(429, 'rate_limited', '申请已提交，请等待审批；如需更新说明，请稍后再试', counts.user_count >= 5 || counts.global_count >= 100 ? Math.max(1, Math.ceil(((day + 1) * DAY - timestamp) / 1000)) : 60);
  }
  return reply(publicAccount(user, member, env));
}

async function workspaceRequest(request, env, current, now) {
  const user = current.user;
  if (!current.account.allowed) throw fail(403, current.account.role === 'blocked' ? 'access_blocked' : 'membership_required', '请先获得使用权限');
  if (request.headers.get('X-Flowline-Workspace-Owner') !== user.subject) throw fail(409, 'account_changed', '当前账号已变化，请重新加载账号空间');
  const membership = ['SELECT status FROM flowline_members WHERE subject=?', user.subject];
  if (request.method === 'GET') {
    const [members, spaces] = await query(env, [membership, ['SELECT payload,revision FROM flowline_workspaces WHERE subject=?', user.subject]]);
    if (!user.owner && members[0]?.status !== 'member') throw fail(403, 'membership_required', '当前账号权限已变化，请重新加载');
    if (!spaces.length) return reply({ workspace: EMPTY(), revision: 0 });
    let workspace; try { workspace = validateWorkspace(JSON.parse(spaces[0].payload)); } catch { throw unavailable(); }
    return reply({ workspace, revision: spaces[0].revision });
  }
  const body = await readBody(request, MAX_WORKSPACE_BYTES + 4096); keys(body, ['workspace', 'expectedRevision']);
  if (!Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 0 || body.expectedRevision >= Number.MAX_SAFE_INTEGER) throw fail(400, 'invalid_request', '空间版本号无效，请重新加载');
  let workspace; try { workspace = validateWorkspace(body.workspace); } catch (error) { throw fail(['workspace_too_large', 'document_too_large'].includes(error.code) ? 413 : 400, error.code || 'workspace_invalid', error.message || '空间内容无效'); }
  const timestamp = now(), minute = Math.floor(timestamp / 60000), token = crypto.randomUUID();
  const results = await query(env, [
    // Keep the previous bucket for requests whose transactions cross a boundary.
    ['DELETE FROM flowline_workspace_write_limits WHERE minute < ?', minute - 1],
    [`INSERT INTO flowline_workspaces(subject,payload,revision,updated_at,write_token)
      SELECT ?,?,1,?,? WHERE (?=1 OR EXISTS(SELECT 1 FROM flowline_members WHERE subject=? AND status='member'))
      AND (?=0 OR EXISTS(SELECT 1 FROM flowline_workspaces WHERE subject=? AND revision=?))
      AND COALESCE((SELECT requests FROM flowline_workspace_write_limits WHERE subject=? AND minute=?),0)<120
      AND COALESCE((SELECT requests FROM flowline_workspace_write_limits WHERE subject='global' AND minute=?),0)<1000
      ON CONFLICT(subject) DO UPDATE SET payload=excluded.payload,revision=flowline_workspaces.revision+1,updated_at=excluded.updated_at,write_token=excluded.write_token
      WHERE flowline_workspaces.revision=? AND (?=1 OR EXISTS(SELECT 1 FROM flowline_members WHERE subject=? AND status='member'))
      RETURNING revision`, user.subject, JSON.stringify(workspace), timestamp, token, user.owner ? 1 : 0, user.subject, body.expectedRevision, user.subject, body.expectedRevision, user.subject, minute, minute, body.expectedRevision, user.owner ? 1 : 0, user.subject],
    [`INSERT INTO flowline_workspace_write_limits(subject,minute,requests) SELECT ?,?,1 WHERE EXISTS(SELECT 1 FROM flowline_workspaces WHERE subject=? AND write_token=?)
      ON CONFLICT(subject,minute) DO UPDATE SET requests=requests+1`, user.subject, minute, user.subject, token],
    [`INSERT INTO flowline_workspace_write_limits(subject,minute,requests) SELECT 'global',?,1 WHERE EXISTS(SELECT 1 FROM flowline_workspaces WHERE subject=? AND write_token=?)
      ON CONFLICT(subject,minute) DO UPDATE SET requests=requests+1`, minute, user.subject, token],
    membership,
    ['SELECT revision FROM flowline_workspaces WHERE subject=?', user.subject],
  ]);
  const writes = results[1], members = results[4];
  if (!user.owner && members[0]?.status !== 'member') throw fail(403, 'membership_required', '当前账号权限已变化，请重新加载');
  if (!writes.length) {
    if ((results[5][0]?.revision || 0) !== body.expectedRevision) throw fail(409, 'revision_conflict', '云端已有较新版本，请先重新加载，当前修改尚未覆盖云端');
    throw fail(429, 'workspace_rate_limited', '云端保存过于频繁，请稍后重试；当前修改尚未覆盖云端', Math.max(1, Math.ceil(((minute + 1) * 60000 - timestamp) / 1000)));
  }
  return reply({ workspace, revision: writes[0].revision });
}

export async function handleAccountRequest(request, env, { now = Date.now } = {}) {
  try {
    const url = new URL(request.url);
    if (!PATHS.has(url.pathname)) throw fail(404, 'not_found', '接口不存在');
    const methods = url.pathname === '/api/account' ? ['GET'] : url.pathname === '/api/access/request' ? ['POST'] : url.pathname === '/api/admin/members' ? ['GET', 'PATCH'] : ['GET', 'PUT'];
    if (!methods.includes(request.method)) return reply({ error: { code: 'method_not_allowed', message: '请求方式不受支持' } }, 405, { Allow: methods.join(', ') });
    if (url.search) throw fail(400, 'invalid_request', '此接口不接受账号或空间查询参数');
    checkOrigin(request);
    const current = await account(request, env);
    if (url.pathname === '/api/account') return reply(current.account);
    if (!current.user) throw fail(401, 'unauthorized', '请先登录后继续');
    if (url.pathname === '/api/access/request') return await requestAccess(request, env, current, now);
    if (url.pathname === '/api/workspace') return await workspaceRequest(request, env, current, now);
    if (!current.user.owner) throw fail(403, 'owner_required', '只有管理员可以审批成员');
    if (request.method === 'GET') {
      const [rows] = await query(env, [['SELECT * FROM flowline_members ORDER BY created_at DESC,subject LIMIT 1000']]);
      return reply({ members: rows.map(memberView) });
    }
    const body = await readBody(request, 2048); keys(body, ['subject', 'status']);
    if (!validSubject(body.subject) || !['member', 'blocked'].includes(body.status)) throw fail(400, 'invalid_request', '请选择有效的成员与审批状态');
    if (body.subject === current.user.subject) throw fail(400, 'invalid_request', '管理员账号不能通过成员审批修改自身权限');
    const [rows] = await query(env, [['UPDATE flowline_members SET status=?,updated_at=? WHERE subject=? RETURNING *', body.status, now(), body.subject]]);
    if (!rows.length) throw fail(404, 'member_not_found', '该申请已不存在，请刷新列表');
    return reply({ member: memberView(rows[0]) });
  } catch (error) {
    const safe = error instanceof AccountApiError ? error : unavailable();
    return reply({ error: { code: safe.code, message: safe.message }, ...(safe.status === 401 ? { signInUrl: env?.AUTH_PROVIDER === 'local' ? '/auth' : SIGN_IN } : {}) }, safe.status, safe.retryAfter ? { 'Retry-After': String(safe.retryAfter) } : {});
  }
}
