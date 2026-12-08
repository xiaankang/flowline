import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const SESSION_AGE = 7 * 24 * 60 * 60 * 1000;
const SCRYPT = { N: 32768, r: 8, p: 3, maxmem: 128 * 1024 * 1024 };
const DUMMY_HASH = `scrypt$32768$8$3$${Buffer.alloc(16, 37).toString('base64url')}$${Buffer.alloc(32, 73).toString('base64url')}`;
const PATHS = new Set(['status', 'setup', 'register', 'login', 'logout', 'password'].map(path => `/api/auth/${path}`));
let activeHashes = 0;
const digest = value => createHash('sha256').update(value).digest('hex');
class AuthError extends Error {
  constructor(status, code, message, retryAfter) { super(message); Object.assign(this, { status, code, retryAfter }); }
}
const failure = (status, code, message, retryAfter) => new AuthError(status, code, message, retryAfter);
const invalid = message => failure(400, 'invalid_request', message);
const unauthorized = () => failure(401, 'invalid_credentials', '邮箱或密码不正确，请重试');
const reply = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers } });

async function limitedHash(work) {
  // Reject excess work rather than retaining an unbounded hash queue.
  if (activeHashes >= 2) throw failure(429, 'auth_busy', '登录服务正忙，请稍后重试', 2);
  activeHashes++;
  try { return await work(); } finally { activeHashes--; }
}
export async function hashPassword(password) {
  passwordValue(password);
  return limitedHash(async () => {
    const salt = randomBytes(16), hash = await derive(password, salt, 32, SCRYPT);
    return `scrypt$32768$8$3$${salt.toString('base64url')}$${hash.toString('base64url')}`;
  });
}
async function verifyPassword(password, encoded = DUMMY_HASH) {
  return limitedHash(async () => {
    const [scheme, n, r, p, saltText, hashText, extra] = encoded.split('$');
    if (scheme !== 'scrypt' || n !== '32768' || r !== '8' || p !== '3' || extra || !/^[A-Za-z0-9_-]{22}$/.test(saltText || '') || !/^[A-Za-z0-9_-]{43}$/.test(hashText || '')) throw new Error('Invalid stored password format');
    const hash = await derive(password, Buffer.from(saltText, 'base64url'), 32, SCRYPT);
    return timingSafeEqual(hash, Buffer.from(hashText, 'base64url'));
  });
}
function normalizeEmail(value) {
  if (typeof value !== 'string') throw invalid('请填写有效的登录邮箱');
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$/i.test(email) || email.includes('..')) throw invalid('请填写有效的登录邮箱');
  return email;
}
function nameValue(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 80 || /[\u0000-\u001f\u007f]/.test(value)) throw invalid('称呼须为 1 至 80 字');
  return value.trim();
}
function passwordValue(value, { existing = false } = {}) {
  if (typeof value !== 'string' || value.length < (existing ? 1 : 12) || value.length > 128 || Buffer.byteLength(value, 'utf8') > 512 || value.includes('\0')) throw invalid(existing ? '请填写密码' : '密码须为 12 至 128 字符');
  return value;
}
function keys(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key))) throw invalid('请求字段不正确');
}
async function bodyOf(request) {
  if ((request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase() !== 'application/json') throw failure(415, 'invalid_request', '请使用 JSON 格式提交请求');
  const declared = request.headers.get('Content-Length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > 8192)) throw failure(413, 'request_too_large', '请求内容过大');
  const reader = request.body?.getReader();
  if (!reader) throw invalid('请求内容不能为空');
  let total = 0; const chunks = [];
  try {
    while (true) {
      const { value, done } = await reader.read(); if (done) break;
      total += value.byteLength;
      if (total > 8192) { await reader.cancel(); throw failure(413, 'request_too_large', '请求内容过大'); }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw invalid('请求不是有效的 JSON'); }
}
function tokenFrom(request, cookieName) {
  const matches = (request.headers.get('Cookie') || '').split(';').map(value => value.trim()).filter(value => value.startsWith(`${cookieName}=`));
  if (matches.length !== 1) return null;
  const token = matches[0].slice(cookieName.length + 1);
  return /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
}

/** Only the local HTTP server constructs this service; caller headers never supply identity. */
export function createAuth({ db, origin, setupToken = '', secureCookies = new URL(origin).protocol === 'https:', now = Date.now }) {
  const publicOrigin = new URL(origin).origin;
  if (publicOrigin !== origin) throw new Error('Auth origin must be a canonical origin');
  if (publicOrigin.startsWith('https:') && !secureCookies) throw new Error('HTTPS requires secure session cookies');
  // Browsers scope cookies by host, not port. Namespacing by the configured
  // origin lets a local production instance and isolated QA instance coexist.
  const cookieName = `flowline_session_${digest(publicOrigin).slice(0, 12)}`;
  const sql = (text, values = []) => db.prepare(text).bind(...values);
  const batch = statements => db.batch(statements.map(([text, ...values]) => sql(text, values)));
  const setupRequired = () => !db.sqlite.prepare("SELECT 1 FROM flowline_auth_users WHERE role='admin'").get();
  const cookie = (token, age = SESSION_AGE) => `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(age / 1000)}${secureCookies ? '; Secure' : ''}`;
  const sessionRow = request => {
    const token = tokenFrom(request, cookieName); if (!token) return null;
    return db.sqlite.prepare('SELECT u.*,s.token_hash,s.expires_at FROM flowline_auth_sessions s JOIN flowline_auth_users u ON u.subject=s.subject WHERE s.token_hash=? AND s.expires_at>?').get(digest(token), now()) || null;
  };
  const identity = row => row ? { subject: row.subject, name: row.name, email: row.email, owner: row.role === 'admin' } : null;
  const view = row => {
    const status = db.sqlite.prepare('SELECT status FROM flowline_members WHERE subject=?').get(row.subject)?.status;
    const role = row.role === 'admin' ? 'owner' : status || 'visitor';
    return { authenticated: true, subject: row.subject, name: row.name, email: row.email, role, allowed: ['owner', 'member'].includes(role), authProvider: 'local', signInUrl: '/auth', signOutUrl: '/auth?mode=logout' };
  };
  const sessionStatements = (token, subject, timestamp, condition = '1', args = []) => [
    ['DELETE FROM flowline_auth_sessions WHERE expires_at<=?', timestamp],
    [`INSERT INTO flowline_auth_sessions(token_hash,subject,created_at,expires_at) SELECT ?,?,?,? WHERE ${condition}`, digest(token), subject, timestamp, timestamp + SESSION_AGE, ...args],
    // Limit remembered devices without touching other accounts' sessions.
    ['DELETE FROM flowline_auth_sessions WHERE subject=? AND token_hash NOT IN (SELECT token_hash FROM flowline_auth_sessions WHERE subject=? ORDER BY created_at DESC,rowid DESC LIMIT 10)', subject, subject],
  ];
  function checkOrigin(request) {
    const supplied = request.headers.get('Origin'), site = request.headers.get('Sec-Fetch-Site');
    if (new URL(request.url).origin !== publicOrigin || (request.method !== 'GET' && supplied !== publicOrigin) || (supplied !== null && supplied !== publicOrigin) || (site && !['same-origin', ...(request.method === 'GET' ? ['none'] : [])].includes(site))) throw failure(403, 'forbidden_origin', '请从当前页面发起请求');
  }
  async function throttle(kind, ip, email = '') {
    const timestamp = now();
    const limits = kind === 'register'
      ? [['register-ip', ip, 3600000, 5], ['register-global', 'global', 3600000, 50]]
      : kind === 'setup'
        ? [['setup-ip', ip, 900000, 10], ['setup-global', 'global', 900000, 60]]
        : kind === 'password'
          ? [['password-ip', ip, 900000, 30], ['password-user', email, 900000, 8], ['password-global', 'global', 900000, 120]]
          : [['login-ip', ip, 900000, 30], ['login-email', email, 900000, 8], ['login-global', 'global', 900000, 600]];
    const reserve = ([scope, key, window]) => [
      'INSERT INTO flowline_auth_limits(scope,key_hash,bucket,attempts,expires_at) VALUES(?,?,?,1,?) ON CONFLICT(scope,key_hash,bucket) DO UPDATE SET attempts=attempts+1 RETURNING attempts',
      scope, digest(`flowline-auth-limit-v1\0${key || 'unknown'}`), Math.floor(timestamp / window), (Math.floor(timestamp / window) + 1) * window,
    ];
    const exceeded = (limit, attempts) => {
      const [, , window, maximum] = limit;
      if (attempts > maximum) throw failure(429, 'rate_limited', '尝试次数过多，请稍后重试', Math.max(1, Math.ceil(((Math.floor(timestamp / window) + 1) * window - timestamp) / 1000)));
    };
    const global = limits.find(([scope]) => scope.endsWith('-global'));
    // Reserve the bounded global budget before creating attacker-controlled IP
    // or email keys. Rejected traffic cannot grow the quota table indefinitely.
    const globalResults = await batch([
      ['DELETE FROM flowline_auth_limits WHERE expires_at<=?', timestamp],
      reserve(global),
    ]);
    exceeded(global, globalResults[1].results[0].attempts);
    const privateLimits = limits.filter(limit => limit !== global);
    const results = await batch(privateLimits.map(reserve));
    for (let index = 0; index < privateLimits.length; index++) {
      exceeded(privateLimits[index], results[index].results[0].attempts);
    }
  }
  async function enroll(request, ip, isSetup) {
    if (isSetup ? !setupRequired() : setupRequired()) throw failure(409, isSetup ? 'setup_complete' : 'setup_required', isSetup ? '管理员已创建，请登录' : '请先完成管理员初始化');
    const body = await bodyOf(request); keys(body, isSetup ? ['token', 'name', 'email', 'password'] : ['name', 'email', 'password']);
    const email = normalizeEmail(body.email), name = nameValue(body.name), password = passwordValue(body.password);
    await throttle(isSetup ? 'setup' : 'register', ip, email);
    if (isSetup && (!setupToken || typeof body.token !== 'string' || body.token.length > 512 || !timingSafeEqual(Buffer.from(digest(body.token)), Buffer.from(digest(setupToken))))) throw failure(403, 'invalid_setup_token', '初始化凭据无效，请检查本地初始化文件');
    const passwordHash = await hashPassword(password), timestamp = now();
    const subject = digest(`flowline-account-v1\0local:${randomUUID()}`), token = randomBytes(32).toString('base64url');
    const condition = isSetup ? "NOT EXISTS(SELECT 1 FROM flowline_auth_users WHERE role='admin')" : "EXISTS(SELECT 1 FROM flowline_auth_users WHERE role='admin') AND (SELECT COUNT(*) FROM flowline_auth_users)<1000";
    const results = await batch([
      [`INSERT INTO flowline_auth_users(subject,email,name,password_hash,role,created_at,updated_at) SELECT ?,?,?,?,?,?,? WHERE ${condition} ON CONFLICT DO NOTHING RETURNING subject`, subject, email, name, passwordHash, isSetup ? 'admin' : 'user', timestamp, timestamp],
      ['INSERT INTO flowline_members(subject,name,email,status,message,created_at,updated_at,request_token) SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM flowline_auth_users WHERE subject=?)', subject, name, email, isSetup ? 'member' : 'pending', '', timestamp, timestamp, randomUUID(), subject],
      ...sessionStatements(token, subject, timestamp, 'EXISTS(SELECT 1 FROM flowline_auth_users WHERE subject=?)', [subject]),
    ]);
    if (!results[0].results.length) throw failure(409, isSetup ? 'setup_complete' : 'registration_unavailable', isSetup ? '管理员已创建，请登录' : '注册未完成，请检查登录邮箱或联系管理员');
    const row = db.sqlite.prepare('SELECT * FROM flowline_auth_users WHERE subject=?').get(subject);
    return reply({ ok: true, account: view(row) }, 201, { 'Set-Cookie': cookie(token) });
  }
  async function login(request, ip) {
    const body = await bodyOf(request); keys(body, ['email', 'password']);
    const email = normalizeEmail(body.email), password = passwordValue(body.password, { existing: true });
    await throttle('login', ip, email);
    const row = db.sqlite.prepare('SELECT * FROM flowline_auth_users WHERE email=?').get(email);
    const matches = await verifyPassword(password, row?.password_hash);
    if (!row || !matches) throw unauthorized();
    const token = randomBytes(32).toString('base64url'), timestamp = now();
    const results = await batch(sessionStatements(token, row.subject, timestamp, 'EXISTS(SELECT 1 FROM flowline_auth_users WHERE subject=? AND password_hash=?)', [row.subject, row.password_hash]));
    if (results[1].meta.changes !== 1) throw unauthorized();
    return reply({ ok: true, account: view(row) }, 200, { 'Set-Cookie': cookie(token) });
  }
  async function changePassword(request, ip) {
    const row = sessionRow(request);
    if (!row) throw failure(401, 'unauthorized', '请先登录后修改密码');
    const body = await bodyOf(request); keys(body, ['currentPassword', 'newPassword']);
    const current = passwordValue(body.currentPassword, { existing: true }), next = passwordValue(body.newPassword);
    await throttle('password', ip, row.subject);
    if (!await verifyPassword(current, row.password_hash)) throw failure(401, 'invalid_credentials', '当前密码不正确');
    if (next === current) throw invalid('新密码须与当前密码不同');
    const encoded = await hashPassword(next), timestamp = now(), token = randomBytes(32).toString('base64url');
    const results = await batch([
      ['UPDATE flowline_auth_users SET password_hash=?,updated_at=? WHERE subject=? AND password_hash=? AND EXISTS(SELECT 1 FROM flowline_auth_sessions WHERE token_hash=? AND expires_at>?) RETURNING subject', encoded, timestamp, row.subject, row.password_hash, row.token_hash, timestamp],
      ['DELETE FROM flowline_auth_sessions WHERE subject=? AND EXISTS(SELECT 1 FROM flowline_auth_users WHERE subject=? AND password_hash=?)', row.subject, row.subject, encoded],
      ...sessionStatements(token, row.subject, timestamp, 'EXISTS(SELECT 1 FROM flowline_auth_users WHERE subject=? AND password_hash=?)', [row.subject, encoded]),
    ]);
    if (!results[0].results.length) throw failure(409, 'account_changed', '账号状态已变化，请重新登录');
    return reply({ ok: true }, 200, { 'Set-Cookie': cookie(token) });
  }
  return {
    authenticate: async request => identity(sessionRow(request)),
    adminEmailHash() { const row = db.sqlite.prepare("SELECT email FROM flowline_auth_users WHERE role='admin'").get(); return row ? digest(row.email) : ''; },
    async handle(request, { ip = 'unknown' } = {}) {
      const url = new URL(request.url); if (!PATHS.has(url.pathname)) return null;
      try {
        const method = url.pathname.endsWith('/status') ? 'GET' : 'POST';
        if (request.method !== method) return reply({ error: { code: 'method_not_allowed', message: '请求方式不受支持' } }, 405, { Allow: method });
        if (url.search) throw invalid('此接口不接受查询参数');
        checkOrigin(request);
        if (url.pathname.endsWith('/status')) { const required = setupRequired(); return reply({ authProvider: 'local', setupRequired: required, registrationOpen: !required, registration: 'approval', authenticated: !!sessionRow(request) }); }
        if (url.pathname.endsWith('/setup')) return await enroll(request, ip, true);
        if (url.pathname.endsWith('/register')) return await enroll(request, ip, false);
        if (url.pathname.endsWith('/login')) return await login(request, ip);
        if (url.pathname.endsWith('/password')) return await changePassword(request, ip);
        const body = await bodyOf(request); keys(body, []);
        const token = tokenFrom(request, cookieName);
        if (token) await batch([['DELETE FROM flowline_auth_sessions WHERE token_hash=?', digest(token)]]);
        return reply({ ok: true }, 200, { 'Set-Cookie': cookie('', 0) });
      } catch (error) {
        const safe = error instanceof AuthError ? error : failure(503, 'auth_unavailable', '账号服务暂时不可用，请稍后重试');
        return reply({ error: { code: safe.code, message: safe.message } }, safe.status, safe.retryAfter ? { 'Retry-After': String(safe.retryAfter) } : {});
      }
    },
  };
}
