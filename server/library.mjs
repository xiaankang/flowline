import { AccountApiError, requireMembership } from '../worker/account-api.js';
import { validateWorkspace } from '../dist/workspace-schema.js';

export const LIBRARY_LIMITS = Object.freeze({ collections: 100, nameCharacters: 60 });
const ROOT = '/api/library';
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const fail = (status, code, message, retryAfter) => new AccountApiError(status, code, message, retryAfter);
const invalid = message => fail(400, 'invalid_request', message || '作品集请求字段不正确');
const reply = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers } });
function keys(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key))) throw invalid();
}
function checkOrigin(request) {
  const own = new URL(request.url).origin, origin = request.headers.get('Origin'), site = request.headers.get('Sec-Fetch-Site');
  if ((request.method !== 'GET' && origin !== own) || (origin !== null && origin !== own) || (site !== null && site !== 'same-origin' && !(request.method === 'GET' && site === 'none'))) throw fail(403, 'forbidden_origin', '请从当前绘图页面发起请求');
}
async function readBody(request) {
  if ((request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase() !== 'application/json') throw fail(415, 'invalid_request', '请使用 JSON 格式提交请求');
  const maximum = 4096, declared = request.headers.get('Content-Length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maximum)) throw fail(413, 'request_too_large', '作品集请求内容过大');
  const reader = request.body?.getReader(); if (!reader) throw invalid('请求内容不能为空');
  const chunks = []; let length = 0;
  try {
    while (true) {
      if (request.signal.aborted) throw fail(499, 'cancelled', '请求已取消');
      const { value, done } = await reader.read(); if (done) break;
      length += value.byteLength;
      if (length > maximum) { await reader.cancel(); throw fail(413, 'request_too_large', '作品集请求内容过大'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw invalid('请求不是有效的 JSON'); }
}
function collectionName(value) {
  if (typeof value !== 'string') throw invalid('请填写作品集名称');
  const name = value.trim();
  if (!name || [...name].length > LIBRARY_LIMITS.nameCharacters || /[\u0000-\u001f\u007f]/u.test(name)) throw invalid('作品集名称应为 1–60 个字，不能包含换行或控制字符');
  return name;
}
function documentId(value, kind) {
  if (typeof value !== 'string' || !value.trim() || value.length > 128 || (kind === 'collab' && !UUID.test(value))) throw invalid('作品编号无效');
  return kind === 'collab' ? value.toLowerCase() : value;
}

/** Account-private library metadata. No document content or collaboration ACL is changed here. */
export function createLibraryStorage({ db, now = Date.now } = {}) {
  const sql = db.sqlite;
  function transaction(work) {
    sql.exec('BEGIN IMMEDIATE');
    try { const result = work(); sql.exec('COMMIT'); return result; }
    catch (error) { sql.exec('ROLLBACK'); throw error; }
  }
  function checkMember(account) {
    if (account.role !== 'owner' && sql.prepare('SELECT status FROM flowline_members WHERE subject=?').get(account.subject)?.status !== 'member') throw fail(403, 'membership_required', '当前账号权限已变化，请重新加载');
  }
  function privateIds(subject) {
    if (sql.prepare('SELECT 1 FROM flowline_workspace_state WHERE subject=?').get(subject)) {
      return new Set(sql.prepare('SELECT document_id FROM flowline_workspace_documents WHERE subject=?').all(subject).map(row => row.document_id));
    }
    // A library request may arrive before the first v1 document-store read.
    // Inspect the immutable legacy payload without migrating or rewriting it.
    const legacy = sql.prepare('SELECT payload FROM flowline_workspaces WHERE subject=?').get(subject);
    if (!legacy) return new Set();
    try { return new Set(validateWorkspace(JSON.parse(legacy.payload)).documents.map(document => document.id)); }
    catch { throw fail(503, 'storage_unavailable', '原工作区暂时无法读取，原数据已保留'); }
  }
  function visibleRoom(subject, id) {
    return !!sql.prepare(`SELECT 1 FROM flowline_collab_rooms r WHERE r.id=? AND r.deleted_at IS NULL AND
      (r.owner_subject=? OR EXISTS(SELECT 1 FROM flowline_collab_members m WHERE m.room_id=r.id AND m.subject=?))`).get(id, subject, subject);
  }
  function snapshot(subject) {
    const revision = sql.prepare('SELECT revision FROM flowline_library_state WHERE subject=?').get(subject)?.revision || 0;
    const collections = sql.prepare('SELECT id,name,created_at,updated_at FROM flowline_library_collections WHERE subject=? ORDER BY created_at,id').all(subject).map(row => ({ id: row.id, name: row.name, createdAt: new Date(row.created_at).toISOString(), updatedAt: new Date(row.updated_at).toISOString() }));
    const privateDocuments = privateIds(subject);
    const placements = sql.prepare(`SELECT p.kind,p.document_id,p.collection_id FROM flowline_library_placements p WHERE p.subject=?
      AND (p.kind='private' OR EXISTS(SELECT 1 FROM flowline_collab_rooms r WHERE r.id=p.document_id AND r.deleted_at IS NULL
        AND (r.owner_subject=p.subject OR EXISTS(SELECT 1 FROM flowline_collab_members m WHERE m.room_id=r.id AND m.subject=p.subject))))
      ORDER BY p.kind,p.document_id`).all(subject)
      .filter(row => row.kind !== 'private' || privateDocuments.has(row.document_id))
      .map(row => ({ kind: row.kind, documentId: row.document_id, collectionId: row.collection_id }));
    return { revision, collections, placements };
  }
  function removeUnrecoverable(subject) {
    // Soft-deleted and revoked documents retain their placement. Only documents
    // no longer present in either active storage or a recycle bin are discarded.
    sql.prepare(`DELETE FROM flowline_library_placements AS p WHERE subject=? AND kind='private'
      AND EXISTS(SELECT 1 FROM flowline_workspace_state WHERE subject=p.subject)
      AND NOT EXISTS(SELECT 1 FROM flowline_workspace_documents d WHERE d.subject=p.subject AND d.document_id=p.document_id)
      AND NOT EXISTS(SELECT 1 FROM flowline_workspace_trash t WHERE t.subject=p.subject AND t.document_id=p.document_id)`).run(subject);
    sql.prepare(`DELETE FROM flowline_library_placements AS p WHERE subject=? AND kind='collab'
      AND NOT EXISTS(SELECT 1 FROM flowline_collab_rooms r WHERE r.id=p.document_id)`).run(subject);
  }
  function checkQuota(subject, timestamp) {
    const minute = Math.floor(timestamp / 60000), rate = sql.prepare('SELECT requests FROM flowline_library_write_limits WHERE subject=? AND minute=?');
    if ((rate.get(subject, minute)?.requests || 0) >= 120 || (rate.get('global', minute)?.requests || 0) >= 1000) throw fail(429, 'library_rate_limited', '整理作品过于频繁，请稍后重试', Math.max(1, Math.ceil(((minute + 1) * 60000 - timestamp) / 1000)));
    return minute;
  }
  function charge(subject, minute) {
    sql.prepare('DELETE FROM flowline_library_write_limits WHERE minute<?').run(minute - 1);
    const tick = sql.prepare('INSERT INTO flowline_library_write_limits(subject,minute,requests) VALUES(?,?,1) ON CONFLICT(subject,minute) DO UPDATE SET requests=requests+1');
    tick.run(subject, minute); tick.run('global', minute);
  }
  async function handle(request, env) {
    try {
      const url = new URL(request.url);
      if (url.search) throw invalid('作品集接口不接受账号或作品查询参数');
      let path; try { path = decodeURIComponent(url.pathname); } catch { throw invalid('作品集地址无效'); }
      const root = path === ROOT, create = path === ROOT + '/collections', place = path === ROOT + '/placements';
      const id = path.startsWith(ROOT + '/collections/') ? path.slice((ROOT + '/collections/').length).toLowerCase() : null;
      if (!root && !create && !place && !(id && UUID.test(id))) throw fail(404, 'not_found', '接口不存在');
      const methods = root ? ['GET'] : create ? ['POST'] : place ? ['PUT'] : ['PATCH', 'DELETE'];
      if (!methods.includes(request.method)) return reply({ error: { code: 'method_not_allowed', message: '请求方式不受支持' } }, 405, { Allow: methods.join(', ') });
      checkOrigin(request);
      const account = await requireMembership(request, env);
      if (request.headers.get('X-Flowline-Workspace-Owner') !== account.subject) throw fail(409, 'account_changed', '当前账号已变化，请重新加载作品集');
      const body = root ? null : await readBody(request);
      let name, targetCollection, targetDocument;
      if (!root) {
        keys(body, create ? ['id', 'name', 'expectedRevision'] : place ? ['kind', 'documentId', 'collectionId', 'expectedRevision'] : request.method === 'PATCH' ? ['name', 'expectedRevision'] : ['expectedRevision']);
        if (!Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 0 || body.expectedRevision >= Number.MAX_SAFE_INTEGER) throw invalid('作品集版本号无效，请刷新后重试');
        if (create && (typeof body.id !== 'string' || !UUID.test(body.id))) throw invalid('作品集编号必须是 UUID');
        if (create || request.method === 'PATCH') name = collectionName(body.name);
        if (place) {
          if (!['private', 'collab'].includes(body.kind)) throw invalid('作品类型无效');
          targetDocument = documentId(body.documentId, body.kind);
          if (body.collectionId !== null && (typeof body.collectionId !== 'string' || !UUID.test(body.collectionId))) throw invalid('请选择作品集，或使用 null 取消归类');
          targetCollection = body.collectionId?.toLowerCase() ?? null;
        }
      }
      const data = transaction(() => {
        checkMember(account);
        const subject = account.subject, timestamp = now();
        if (root) { removeUnrecoverable(subject); return snapshot(subject); }
        const revision = sql.prepare('SELECT revision FROM flowline_library_state WHERE subject=?').get(subject)?.revision || 0;
        if (revision !== body.expectedRevision) throw fail(409, 'revision_conflict', '作品集已有较新修改，请刷新后重试');
        const minute = checkQuota(subject, timestamp);
        if (place) {
          const allowed = body.kind === 'private' ? privateIds(subject).has(targetDocument) : visibleRoom(subject, targetDocument);
          if (!allowed) throw fail(403, 'document_access_denied', '你没有这份作品的访问权限，或作品已移入回收站');
          if (targetCollection !== null && !sql.prepare('SELECT 1 FROM flowline_library_collections WHERE subject=? AND id=?').get(subject, targetCollection)) throw fail(404, 'collection_not_found', '作品集不存在，请刷新列表');
        } else if (!create && !sql.prepare('SELECT 1 FROM flowline_library_collections WHERE subject=? AND id=?').get(subject, id)) throw fail(404, 'collection_not_found', '作品集不存在，请刷新列表');
        if (create) {
          if (sql.prepare('SELECT 1 FROM flowline_library_collections WHERE subject=? AND id=?').get(subject, body.id.toLowerCase())) throw fail(409, 'collection_exists', '这个作品集已存在，请刷新列表');
          if (sql.prepare('SELECT COUNT(*) n FROM flowline_library_collections WHERE subject=?').get(subject).n >= LIBRARY_LIMITS.collections) throw fail(409, 'collection_limit', '最多创建 100 个作品集，请先整理现有作品集');
        }
        sql.prepare('INSERT OR IGNORE INTO flowline_library_state(subject,revision,updated_at) VALUES(?,0,?)').run(subject, timestamp);
        if (create) sql.prepare('INSERT INTO flowline_library_collections(subject,id,name,created_at,updated_at) VALUES(?,?,?,?,?)').run(subject, body.id.toLowerCase(), name, timestamp, timestamp);
        else if (place) {
          if (targetCollection === null) sql.prepare('DELETE FROM flowline_library_placements WHERE subject=? AND kind=? AND document_id=?').run(subject, body.kind, targetDocument);
          else sql.prepare('INSERT INTO flowline_library_placements(subject,kind,document_id,collection_id) VALUES(?,?,?,?) ON CONFLICT(subject,kind,document_id) DO UPDATE SET collection_id=excluded.collection_id').run(subject, body.kind, targetDocument, targetCollection);
        } else if (request.method === 'PATCH') sql.prepare('UPDATE flowline_library_collections SET name=?,updated_at=MAX(updated_at,?) WHERE subject=? AND id=?').run(name, timestamp, subject, id);
        else {
          sql.prepare('DELETE FROM flowline_library_placements WHERE subject=? AND collection_id=?').run(subject, id);
          sql.prepare('DELETE FROM flowline_library_collections WHERE subject=? AND id=?').run(subject, id);
        }
        sql.prepare('UPDATE flowline_library_state SET revision=revision+1,updated_at=? WHERE subject=? AND revision=?').run(timestamp, subject, revision);
        removeUnrecoverable(subject); charge(subject, minute);
        return snapshot(subject);
      });
      return reply(data, create ? 201 : 200);
    } catch (error) {
      const safe = error instanceof AccountApiError ? error : fail(503, 'storage_unavailable', '作品集暂时无法保存或读取，请稍后重试');
      return reply({ error: { code: safe.code, message: safe.message }, ...(safe.status === 401 ? { signInUrl: '/auth' } : {}) }, safe.status, safe.retryAfter ? { 'Retry-After': String(safe.retryAfter) } : {});
    }
  }
  return { handle };
}
