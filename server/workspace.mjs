import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { AccountApiError, requireMembership } from '../worker/account-api.js';
import { validateWorkspace, MAX_WORKSPACE_BYTES, MAX_DOCUMENT_BYTES } from '../dist/workspace-schema.js';

export const WORKSPACE_LIMITS = Object.freeze({ workspaceBytes: MAX_WORKSPACE_BYTES, documentBytes: MAX_DOCUMENT_BYTES, historyPerDocument: 50, historyAccountBytes: 128 * 1024 * 1024, trashBytes: 64 * 1024 * 1024, trashRetentionDays: 30 });
const CAPABILITIES = Object.freeze({ incremental: true, documentDelta: true, history: true, trash: true });
const DAY = 86_400_000;
const fail = (status, code, message, retryAfter) => new AccountApiError(status, code, message, retryAfter);
const reply = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers } });
const empty = () => ({ version: 1, documents: [], templates: [], currentId: null });
function keys(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key))) throw fail(400, 'invalid_request', '请求字段不正确');
}
function validId(value) { return typeof value === 'string' && !!value.trim() && value.length <= 128; }
function validate(value) {
  try { return validateWorkspace(value); }
  catch (error) { throw fail(['workspace_too_large', 'document_too_large'].includes(error.code) ? 413 : 400, error.code || 'workspace_invalid', error.message || '工作区内容无效'); }
}
async function readBody(request, maxBytes = MAX_WORKSPACE_BYTES + 65536) {
  if ((request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase() !== 'application/json') throw fail(415, 'invalid_request', '请使用 JSON 格式提交请求');
  const declared = request.headers.get('Content-Length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maxBytes)) throw fail(413, 'request_too_large', '请求内容超过允许的大小');
  const reader = request.body?.getReader();
  if (!reader) throw fail(400, 'invalid_request', '请求内容不能为空');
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
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw fail(400, 'invalid_request', '请求不是有效的 JSON'); }
}
function checkOrigin(request) {
  const origin = new URL(request.url).origin, supplied = request.headers.get('Origin'), site = request.headers.get('Sec-Fetch-Site');
  if ((!['GET', 'HEAD'].includes(request.method) && supplied !== origin) || (supplied !== null && supplied !== origin) || (site !== null && site !== 'same-origin' && !(request.method === 'GET' && site === 'none'))) throw fail(403, 'forbidden_origin', '请从当前绘图页面发起请求');
}
function info(row) {
  return { id: row.version_id || row.document_id, name: row.name, kind: row.kind, nodeCount: row.node_count, edgeCount: row.edge_count, bytes: row.bytes,
    ...(row.created_at === undefined ? {} : { createdAt: new Date(row.created_at).toISOString() }),
    ...(row.delete_token === undefined ? {} : { deletionToken: row.delete_token }),
    ...(row.deleted_at === undefined ? {} : { deletedAt: new Date(row.deleted_at).toISOString(), expiresAt: new Date(row.deleted_at + WORKSPACE_LIMITS.trashRetentionDays * DAY).toISOString() }) };
}

/** Local SQLite document store. Every CAS, archive and index change is one synchronous transaction. */
export function createWorkspaceStorage({ db, now = Date.now } = {}) {
  const sql = db.sqlite;
  // Only a bounded digest of the last committed delta per account. A cache
  // miss (including restart) falls back to the normal 409 + GET comparison.
  const receipts = new Map();
  function transaction(work) {
    sql.exec('BEGIN IMMEDIATE');
    try { const result = work(); sql.exec('COMMIT'); return result; }
    catch (error) { sql.exec('ROLLBACK'); throw error; }
  }
  function checkMember(account) {
    if (account.role !== 'owner' && sql.prepare('SELECT status FROM flowline_members WHERE subject=?').get(account.subject)?.status !== 'member') throw fail(403, 'membership_required', '当前账号权限已变化，请重新加载');
  }
  function insertVersion(subject, document, payload, timestamp) {
    sql.prepare('INSERT INTO flowline_document_versions(subject,document_id,version_id,name,kind,node_count,edge_count,payload,bytes,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run(subject, document.id, randomUUID(), document.name, document.kind, document.nodes.length, document.edges.length, payload, Buffer.byteLength(payload), timestamp);
  }
  function ensureMigrated(subject, timestamp) {
    let state = sql.prepare('SELECT * FROM flowline_workspace_state WHERE subject=?').get(subject);
    if (state) return state;
    const legacy = sql.prepare('SELECT payload,revision,updated_at FROM flowline_workspaces WHERE subject=?').get(subject);
    let workspace = empty();
    if (legacy) {
      try { workspace = validateWorkspace(JSON.parse(legacy.payload)); }
      catch { throw fail(503, 'storage_unavailable', '原工作区尚未迁移，原数据已保留，请联系管理员'); }
    }
    sql.prepare('INSERT INTO flowline_workspace_state(subject,revision,templates,current_id,document_order,updated_at) VALUES(?,?,?,?,?,?)').run(subject, legacy?.revision || 0, JSON.stringify(workspace.templates), workspace.currentId, JSON.stringify(workspace.documents.map(document => document.id)), legacy?.updated_at || timestamp);
    const insert = sql.prepare('INSERT INTO flowline_workspace_documents(subject,document_id,payload,bytes,updated_at) VALUES(?,?,?,?,?)');
    for (const document of workspace.documents) {
      const payload = JSON.stringify(document);
      insert.run(subject, document.id, payload, Buffer.byteLength(payload), legacy?.updated_at || timestamp);
      insertVersion(subject, document, payload, legacy?.updated_at || timestamp);
    }
    return sql.prepare('SELECT * FROM flowline_workspace_state WHERE subject=?').get(subject);
  }
  function readWorkspace(subject, state) {
    const rows = sql.prepare('SELECT document_id,payload,bytes FROM flowline_workspace_documents WHERE subject=?').all(subject);
    const byId = new Map(rows.map(row => [row.document_id, JSON.parse(row.payload)]));
    const documents = JSON.parse(state.document_order).map(id => {
      if (!byId.has(id)) throw new Error('Stored document index is inconsistent');
      const document = byId.get(id); byId.delete(id); return document;
    });
    if (byId.size) throw new Error('Stored document index has missing entries');
    return { version: 1, documents, templates: JSON.parse(state.templates), currentId: state.current_id };
  }
  function expireTrash(subject, timestamp) {
    const expiry = timestamp - WORKSPACE_LIMITS.trashRetentionDays * DAY;
    sql.prepare('DELETE FROM flowline_document_versions WHERE subject=? AND document_id IN (SELECT document_id FROM flowline_workspace_trash WHERE subject=? AND deleted_at<=?)').run(subject, subject, expiry);
    sql.prepare('DELETE FROM flowline_workspace_trash WHERE subject=? AND deleted_at<=?').run(subject, expiry);
  }
  function pruneVersions(subject) {
    sql.prepare(`DELETE FROM flowline_document_versions WHERE subject=? AND sequence IN (
      SELECT sequence FROM (SELECT sequence,ROW_NUMBER() OVER(PARTITION BY document_id ORDER BY sequence DESC) AS n FROM flowline_document_versions WHERE subject=?) WHERE n>?
    )`).run(subject, subject, WORKSPACE_LIMITS.historyPerDocument);
    let bytes = Number(sql.prepare('SELECT COALESCE(SUM(bytes),0) AS bytes FROM flowline_document_versions WHERE subject=?').get(subject).bytes);
    if (bytes <= WORKSPACE_LIMITS.historyAccountBytes) return;
    // Keep at least the latest stored snapshot of each live or trashed document.
    const older = sql.prepare(`SELECT sequence,bytes FROM flowline_document_versions WHERE subject=? AND sequence NOT IN
      (SELECT MAX(sequence) FROM flowline_document_versions WHERE subject=? GROUP BY document_id) ORDER BY sequence`).all(subject, subject);
    const remove = sql.prepare('DELETE FROM flowline_document_versions WHERE subject=? AND sequence=?');
    for (const row of older) {
      if (bytes <= WORKSPACE_LIMITS.historyAccountBytes) break;
      remove.run(subject, row.sequence); bytes -= row.bytes;
    }
  }
  // The caller has already checked the account and expectedRevision inside
  // BEGIN IMMEDIATE. Replace rows, never merge arbitrary JSON or create IDs.
  function applyDocumentDelta(subject, delta) {
    keys(delta, ['id', 'name', 'updatedAt', 'nodes', 'edges']);
    if (!validId(delta.id) || typeof delta.name !== 'string' || typeof delta.updatedAt !== 'string') {
      throw fail(400, 'invalid_request', '文件标识、名称或更新时间无效');
    }
    const row = sql.prepare('SELECT payload FROM flowline_workspace_documents WHERE subject=? AND document_id=?').get(subject, delta.id);
    if (!row) throw fail(400, 'invalid_request', '要更新的文件不在工作区中');
    const doc = JSON.parse(row.payload);
    for (const key of ['nodes', 'edges']) {
      const items = delta[key];
      if (!Array.isArray(items) || items.length > doc[key].length) throw fail(400, 'invalid_request', '图形或连线的修改列表无效');
      if (!items.length) continue;
      const positions = new Map(doc[key].map((item, index) => [item.id, index]));
      for (const item of items) {
        const index = positions.get(item?.id);
        if (index === undefined) throw fail(400, 'invalid_request', '图形或连线不存在或重复');
        positions.delete(item.id);
        doc[key][index] = item;
      }
    }
    return { ...doc, name: delta.name, updatedAt: delta.updatedAt };
  }
  function patchWorkspace(subject, state, changes) {
    const partial = Object.hasOwn(changes ?? {}, 'documentDelta');
    keys(changes, partial ? ['documentDelta', 'currentId']
      : ['upsertDocuments', 'deleteDocumentIds', 'documentOrder', 'templates', 'currentId']);
    const upserts = partial ? [applyDocumentDelta(subject, changes.documentDelta)] : changes.upsertDocuments ?? [];
    const deletes = changes.deleteDocumentIds ?? [];
    if (!Array.isArray(upserts) || upserts.length > 200 || !Array.isArray(deletes) || deletes.length > 200 || deletes.some(id => !validId(id)) || new Set(deletes).size !== deletes.length) throw fail(400, 'invalid_request', '增量文件列表无效');
    // Validate changed payloads only. Unchanged documents were validated when
    // stored; their byte totals and IDs are enough to enforce account capacity.
    const validated = validate({ version: 1, documents: upserts, templates: Object.hasOwn(changes, 'templates') ? changes.templates : JSON.parse(state.templates), currentId: null });
    // A partial row must not silently reset omitted fields to model defaults.
    if (partial && !isDeepStrictEqual(upserts[0], validated.documents[0])) {
      throw fail(400, 'invalid_request', '增量保存需要完整的图形或连线内容');
    }
    const rows = sql.prepare('SELECT document_id,bytes FROM flowline_workspace_documents WHERE subject=?').all(subject);
    const byId = new Map(rows.map(row => [row.document_id, row.bytes]));
    for (const document of validated.documents) {
      if (deletes.includes(document.id)) throw fail(400, 'invalid_request', '同一文件不能同时更新和删除');
      byId.set(document.id, Buffer.byteLength(JSON.stringify(document)));
    }
    for (const id of deletes) {
      if (!byId.has(id)) throw fail(400, 'invalid_request', '要删除的文件不在工作区中');
      byId.delete(id);
    }
    if (byId.size > 200) throw fail(400, 'workspace_invalid', '工作区最多支持 200 份文件');
    const oldOrder = JSON.parse(state.document_order);
    const order = changes.documentOrder ?? [...oldOrder.filter(id => byId.has(id)), ...validated.documents.filter(document => !oldOrder.includes(document.id)).map(document => document.id)];
    if (!Array.isArray(order) || order.length !== byId.size || new Set(order).size !== order.length || order.some(id => !validId(id) || !byId.has(id))) throw fail(400, 'invalid_request', '文件排列顺序无效');
    const currentId = Object.hasOwn(changes, 'currentId') ? changes.currentId : state.current_id;
    if (currentId !== null && (typeof currentId !== 'string' || !byId.has(currentId))) throw fail(400, 'workspace_invalid', '当前文件不在工作区中');
    const bytes = Buffer.byteLength(JSON.stringify({ version: 1, documents: [], templates: validated.templates, currentId })) + [...byId.values()].reduce((sum, value) => sum + value, 0) + Math.max(0, byId.size - 1);
    if (bytes > MAX_WORKSPACE_BYTES) throw fail(413, 'workspace_too_large', '账号工作区超过 32 MiB，请先导出备份并减少文件或模板');
    return { documents: validated.documents, templates: validated.templates, currentId, documentOrder: order };
  }
  function save(account, state, workspace, timestamp) {
    const subject = account.subject, minute = Math.floor(timestamp / 60000);
    const rate = sql.prepare('SELECT requests FROM flowline_workspace_write_limits WHERE subject=? AND minute=?');
    if ((rate.get(subject, minute)?.requests || 0) >= 120 || (rate.get('global', minute)?.requests || 0) >= 1000) throw fail(429, 'workspace_rate_limited', '保存过于频繁，请稍后重试；当前修改尚未覆盖云端', Math.max(1, Math.ceil(((minute + 1) * 60000 - timestamp) / 1000)));
    const old = new Map(sql.prepare('SELECT document_id,bytes FROM flowline_workspace_documents WHERE subject=?').all(subject).map(row => [row.document_id, row]));
    const next = new Map(workspace.documents.map(document => [document.id, { document, payload: JSON.stringify(document) }]));
    const documentOrder = workspace.documentOrder || [...next.keys()], activeIds = new Set(documentOrder);
    for (const [id, row] of old) if (next.has(id) || !activeIds.has(id)) row.payload = sql.prepare('SELECT payload FROM flowline_workspace_documents WHERE subject=? AND document_id=?').get(subject, id).payload;
    expireTrash(subject, timestamp);
    let trashBytes = Number(sql.prepare('SELECT COALESCE(SUM(bytes),0) AS bytes FROM flowline_workspace_trash WHERE subject=?').get(subject).bytes);
    for (const [id, row] of old) if (!activeIds.has(id)) trashBytes += row.bytes;
    for (const id of next.keys()) trashBytes -= sql.prepare('SELECT bytes FROM flowline_workspace_trash WHERE subject=? AND document_id=?').get(subject, id)?.bytes || 0;
    if (trashBytes > WORKSPACE_LIMITS.trashBytes) throw fail(413, 'trash_full', '回收站已满，删除尚未保存。请先导出需要保留的回收站文件，再彻底删除部分文件');
    const upsert = sql.prepare('INSERT INTO flowline_workspace_documents(subject,document_id,payload,bytes,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(subject,document_id) DO UPDATE SET payload=excluded.payload,bytes=excluded.bytes,updated_at=excluded.updated_at');
    for (const [id, { document, payload }] of next) {
      if (old.get(id)?.payload !== payload) {
        upsert.run(subject, id, payload, Buffer.byteLength(payload), timestamp);
        insertVersion(subject, document, payload, timestamp);
      }
      sql.prepare('DELETE FROM flowline_workspace_trash WHERE subject=? AND document_id=?').run(subject, id);
    }
    for (const [id, row] of old) if (!activeIds.has(id)) {
      const document = JSON.parse(row.payload);
      sql.prepare('INSERT INTO flowline_workspace_trash(subject,document_id,name,kind,node_count,edge_count,payload,bytes,deleted_at,delete_token) VALUES(?,?,?,?,?,?,?,?,?,?)').run(subject, id, document.name, document.kind, document.nodes.length, document.edges.length, row.payload, row.bytes, timestamp, randomUUID());
      sql.prepare('DELETE FROM flowline_workspace_documents WHERE subject=? AND document_id=?').run(subject, id);
    }
    sql.prepare('UPDATE flowline_workspace_state SET revision=revision+1,templates=?,current_id=?,document_order=?,updated_at=? WHERE subject=? AND revision=?').run(JSON.stringify(workspace.templates), workspace.currentId, JSON.stringify(documentOrder), timestamp, subject, state.revision);
    sql.prepare('DELETE FROM flowline_workspace_write_limits WHERE minute<?').run(minute - 1);
    const tick = sql.prepare('INSERT INTO flowline_workspace_write_limits(subject,minute,requests) VALUES(?,?,1) ON CONFLICT(subject,minute) DO UPDATE SET requests=requests+1');
    tick.run(subject, minute); tick.run('global', minute);
    pruneVersions(subject);
    return state.revision + 1;
  }
  async function handle(request, env) {
    try {
      const url = new URL(request.url);
      if (url.search) throw fail(400, 'invalid_request', '此接口不接受账号或空间查询参数');
      let segments;
      try { segments = url.pathname.split('/').slice(3).map(part => decodeURIComponent(part)); }
      catch { throw fail(400, 'invalid_request', '文件地址无效'); }
      const root = url.pathname === '/api/workspace';
      const history = segments[0] === 'history' && [2, 3].includes(segments.length) && segments.slice(1).every(validId);
      const trash = segments[0] === 'trash' && [1, 2].includes(segments.length) && segments.slice(1).every(validId);
      if (!root && !history && !trash) throw fail(404, 'not_found', '接口不存在');
      const methods = root ? ['GET', 'PUT', 'PATCH'] : trash && segments.length === 2 ? ['GET', 'DELETE'] : ['GET'];
      if (!methods.includes(request.method)) return reply({ error: { code: 'method_not_allowed', message: '请求方式不受支持' } }, 405, { Allow: methods.join(', ') });
      checkOrigin(request);
      const account = await requireMembership(request, env);
      if (request.headers.get('X-Flowline-Workspace-Owner') !== account.subject) throw fail(409, 'account_changed', '当前账号已变化，请重新加载账号空间');
      const body = request.method === 'GET' ? null : await readBody(request, request.method === 'DELETE' ? 2048 : undefined);
      if (root && request.method !== 'GET') {
        keys(body, request.method === 'PATCH' ? ['expectedRevision', 'changes'] : ['expectedRevision', 'workspace']);
        if (!Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 0 || body.expectedRevision >= Number.MAX_SAFE_INTEGER) throw fail(400, 'invalid_request', '空间版本号无效，请重新加载');
      }
      const digest = root && request.method === 'PATCH' && body?.changes?.documentDelta
        ? createHash('sha256').update(JSON.stringify(body)).digest('hex') : null;
      // No awaits inside this transaction: authorization is rechecked after body
      // upload and the revision precondition covers index, document and archive writes.
      const data = transaction(() => {
        checkMember(account);
        const timestamp = now(), subject = account.subject, state = ensureMigrated(subject, timestamp);
        if (root) {
          if (request.method === 'GET') return { workspace: readWorkspace(subject, state), revision: state.revision, capabilities: CAPABILITIES, limits: WORKSPACE_LIMITS };
          if (state.revision !== body.expectedRevision) {
            const receipt = receipts.get(subject);
            if (digest && request.headers.get('X-Flowline-Retry-Delta') === '1' &&
                state.revision === body.expectedRevision + 1 && receipt?.revision === state.revision &&
                receipt.digest === digest) return { revision: state.revision };
            throw fail(409, 'revision_conflict', '云端已有较新版本，请先重新加载，当前修改尚未覆盖云端');
          }
          const workspace = request.method === 'PATCH' ? patchWorkspace(subject, state, body.changes) : validate(body.workspace);
          const revision = save(account, state, workspace, timestamp);
          return request.method === 'PATCH' ? { revision } : { workspace, revision };
        }
        expireTrash(subject, timestamp);
        if (history) {
          const documentId = segments[1];
          if (segments.length === 3) {
            const version = sql.prepare('SELECT * FROM flowline_document_versions WHERE subject=? AND document_id=? AND version_id=?').get(subject, documentId, segments[2]);
            if (!version) throw fail(404, 'version_not_found', '此版本不存在或已超出保留范围');
            return { document: JSON.parse(version.payload), version: info(version) };
          }
          const exists = sql.prepare('SELECT 1 FROM flowline_workspace_documents WHERE subject=? AND document_id=? UNION ALL SELECT 1 FROM flowline_workspace_trash WHERE subject=? AND document_id=? LIMIT 1').get(subject, documentId, subject, documentId);
          if (!exists) throw fail(404, 'document_not_found', '文件不存在');
          return { versions: sql.prepare('SELECT version_id,name,kind,node_count,edge_count,bytes,created_at FROM flowline_document_versions WHERE subject=? AND document_id=? ORDER BY sequence DESC LIMIT ?').all(subject, documentId, WORKSPACE_LIMITS.historyPerDocument).map(info), retention: { maxVersions: WORKSPACE_LIMITS.historyPerDocument, accountBytes: WORKSPACE_LIMITS.historyAccountBytes } };
        }
        if (segments.length === 1) return { documents: sql.prepare('SELECT document_id,name,kind,node_count,edge_count,bytes,deleted_at,delete_token FROM flowline_workspace_trash WHERE subject=? ORDER BY deleted_at DESC,document_id').all(subject).map(info), retention: { days: WORKSPACE_LIMITS.trashRetentionDays, maxBytes: WORKSPACE_LIMITS.trashBytes } };
        const row = sql.prepare('SELECT * FROM flowline_workspace_trash WHERE subject=? AND document_id=?').get(subject, segments[1]);
        if (!row) throw fail(404, 'document_not_found', '回收站文件不存在或已过期');
        if (request.method === 'GET') return { document: JSON.parse(row.payload), deletedAt: new Date(row.deleted_at).toISOString(), deletionToken: row.delete_token };
        keys(body, ['expectedDeletionToken', 'expectedDeletedAt']);
        if (typeof body.expectedDeletionToken !== 'string' || !body.expectedDeletionToken || body.expectedDeletionToken.length > 128) throw fail(400, 'invalid_request', '请刷新回收站后再操作');
        if (body.expectedDeletionToken !== row.delete_token || (Object.hasOwn(body, 'expectedDeletedAt') && body.expectedDeletedAt !== new Date(row.deleted_at).toISOString())) throw fail(409, 'trash_changed', '此回收站文件已变化，请刷新后再操作');
        sql.prepare('DELETE FROM flowline_workspace_trash WHERE subject=? AND document_id=?').run(subject, row.document_id);
        sql.prepare('DELETE FROM flowline_document_versions WHERE subject=? AND document_id=?').run(subject, row.document_id);
        return { deleted: true };
      });
      // Publish only after COMMIT. No payload, label or session token is retained.
      if (root && request.method !== 'GET') {
        receipts.delete(account.subject);
        if (digest) receipts.set(account.subject, { revision: data.revision, digest });
        if (receipts.size > 256) receipts.delete(receipts.keys().next().value);
      }
      return reply(data);
    } catch (error) {
      const safe = error instanceof AccountApiError ? error : fail(503, 'storage_unavailable', '账号存储暂时不可用，请稍后重试；当前修改已保留');
      return reply({ error: { code: safe.code, message: safe.message }, ...(safe.status === 401 ? { signInUrl: '/auth' } : {}) }, safe.status, safe.retryAfter ? { 'Retry-After': String(safe.retryAfter) } : {});
    }
  }
  return { handle };
}
