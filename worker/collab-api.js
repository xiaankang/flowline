import * as Y from '../dist/vendor-yjs.js';
import { createCollabDocument, validateCollabDocument, encodeBase64, decodeBase64 } from '../dist/collab-model.js';
import { validateDiagram } from '../dist/model.js';
import { AccountApiError, requireMembership } from './account-api.js';

// D1 caps a complete row at 2,000,000 bytes. Leave room for its metadata.
export const MAX_COLLAB_STATE_BYTES = 1_800_000;
const MAX_GRAPH_BYTES = 1_048_576, MAX_UPDATE_BYTES = 262_144;
const PREFIX = '/api/collab/rooms', DAY = 86_400_000, PRESENCE_TTL = 15_000;
const HISTORY_PER_ROOM = 50, HISTORY_OWNER_BYTES = 128 * 1024 * 1024, TRASH_BYTES = 64 * 1024 * 1024, TRASH_DAYS = 30, TRASH_ROOMS = 100;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const subjectId = /^[a-f0-9]{64}$/;
const fail = (status, code, message, retryAfter) => new AccountApiError(status, code, message, retryAfter);
const unavailable = () => fail(503, 'storage_unavailable', '协作空间暂时不可用，请稍后重试');
const denied = () => fail(403, 'room_access_denied', '你没有这份协作图的访问权限，或权限已被移除');
const readOnly = () => fail(403, 'read_only', '当前只有查看权限，未同步的修改可先导出保留');
const invalid = (message = '协作请求字段不正确') => fail(400, 'invalid_request', message);
const tooLarge = () => fail(413, 'collab_too_large', '协作图或更新超过容量限制，请先导出保留并拆分画布');
const limited = timestamp => fail(429, 'collab_rate_limited', '协作操作过于频繁，请稍后重试', Math.max(1, Math.ceil((60_000 - timestamp % 60_000) / 1000)));
const reply = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers } });
const ownerHash = env => /^[a-f0-9]{64}$/i.test(env?.FLOWLINE_OWNER_EMAIL_HASH || '') ? env.FLOWLINE_OWNER_EMAIL_HASH.toLowerCase() : '-';
const siteOwner = user => user.role === 'owner' ? 1 : 0;
const memberGuard = user => ({ sql: '(?=1 OR EXISTS(SELECT 1 FROM flowline_members WHERE subject=? AND status=\'member\'))', args: [siteOwner(user), user.subject] });
function access(user, level = 'view', alias = 'r', includeDeleted = false) {
  const membership = memberGuard(user);
  return { sql: `${includeDeleted ? '' : `${alias}.deleted_at IS NULL AND `}${membership.sql} AND (${alias}.owner_subject=?${level === 'owner' ? '' : ` OR EXISTS(SELECT 1 FROM flowline_collab_members a WHERE a.room_id=${alias}.id AND a.subject=?${level === 'edit' ? " AND a.role='editor'" : ''})`})`, args: [...membership.args, user.subject, ...(level === 'owner' ? [] : [user.subject])] };
}
const roleSql = 'CASE WHEN r.owner_subject=? THEN \'owner\' ELSE (SELECT role FROM flowline_collab_members WHERE room_id=r.id AND subject=?) END';
function roomQuery(id, user, level = 'view', includeDeleted = false) {
  const guard = access(user, level, 'r', includeDeleted);
  return [`SELECT r.*,${roleSql} AS role FROM flowline_collab_rooms r WHERE r.id=? AND ${guard.sql}`, user.subject, user.subject, id, ...guard.args];
}
function keys(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key))) throw invalid();
}
function rejectOwnershipFields(value) {
  const pending = [value], reserved = new Set(['owner', 'ownerId', 'owner_id', 'subject', 'userId', 'user_id', 'accountId', 'account_id']);
  while (pending.length) {
    const current = pending.pop(); if (!current || typeof current !== 'object') continue;
    for (const [key, child] of Object.entries(current)) { if (reserved.has(key)) throw invalid('协作图不能包含账号或所有者字段'); if (child && typeof child === 'object') pending.push(child); }
  }
}
function checkOrigin(request) {
  const own = new URL(request.url).origin, origin = request.headers.get('Origin'), site = request.headers.get('Sec-Fetch-Site');
  if ((request.method !== 'GET' && origin !== own) || (origin !== null && origin !== own) || (site !== null && site !== 'same-origin' && !(request.method === 'GET' && site === 'none'))) throw fail(403, 'forbidden_origin', '请从当前绘图页面发起请求');
}
async function query(env, statements) {
  try {
    if (!env?.DB?.prepare || !env.DB.batch) throw unavailable();
    const values = await env.DB.batch(statements.map(([sql, ...args]) => { const statement = env.DB.prepare(sql); return args.length ? statement.bind(...args) : statement; }));
    if (!Array.isArray(values) || values.length !== statements.length || values.some(value => value?.success !== true || !Array.isArray(value.results))) throw unavailable();
    return values.map(value => value.results);
  } catch { throw unavailable(); }
}
async function bodyJson(request, limit) {
  if ((request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase() !== 'application/json') throw fail(415, 'invalid_request', '请使用 JSON 格式提交请求');
  const declared = request.headers.get('Content-Length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > limit)) throw tooLarge();
  const reader = request.body?.getReader(); if (!reader) throw invalid();
  const chunks = []; let length = 0;
  try {
    while (true) {
      if (request.signal.aborted) throw fail(499, 'cancelled', '请求已取消');
      const { value, done } = await reader.read(); if (done) break;
      length += value.byteLength; if (length > limit) { await reader.cancel(); throw tooLarge(); } chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { throw invalid('请求不是有效的 JSON'); }
}
function blob(value) {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (value instanceof Uint8Array) return value;
  if (Array.isArray(value)) return Uint8Array.from(value);
  throw unavailable();
}
const sameBytes = (a, b) => a.length === b.length && a.every((value, index) => value === b[index]);
function checkedDoc(bytes, stored = false) {
  const doc = new Y.Doc();
  try { Y.applyUpdate(doc, bytes); const diagram = validateCollabDocument(doc); return { doc, diagram }; }
  catch { doc.destroy(); throw stored ? unavailable() : fail(400, 'invalid_collab_state', '协作更新无效或缺少前置数据，请重新同步'); }
}
function checkedUpdate(value, max = MAX_UPDATE_BYTES) {
  if (typeof value === 'string' && (value.length > Math.ceil(max / 3) * 4 || (value.length % 4 === 0 && value.length / 4 * 3 - (value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0) > max))) throw tooLarge();
  try { return decodeBase64(value, max); } catch { throw invalid('协作更新编码无效'); }
}
function roomView(row) { return { id: row.id, name: row.name, role: row.role, generation: row.generation, revision: row.revision, updatedAt: new Date(row.updated_at).toISOString() }; }

// Register only identities authenticated by Sites. Approved members can be found
// from the existing membership table; site owners become inviteable after use.
async function registerIdentity(env, user, timestamp) {
  const guard = memberGuard(user);
  await query(env, [[`INSERT INTO flowline_collab_identities(subject,name,email,owner_email_hash,updated_at)
    SELECT ?,?,?,?,? WHERE ${guard.sql}
    ON CONFLICT(subject) DO UPDATE SET name=excluded.name,email=excluded.email,owner_email_hash=excluded.owner_email_hash,updated_at=excluded.updated_at
    WHERE name<>excluded.name OR email<>excluded.email OR owner_email_hash<>excluded.owner_email_hash`, user.subject, user.name, user.email || '', siteOwner(user) ? ownerHash(env) : '', timestamp, ...guard.args]]);
}
async function readRoom(env, user, id) {
  const [[row]] = await query(env, [roomQuery(id, user, 'view', true)]); if (!row) throw denied(); if (row.deleted_at !== null) throw fail(410, 'room_deleted', '协作图已移入回收站，请联系所有者恢复后重新打开'); return row;
}
function quotaGuard(user, minute) {
  return { sql: `COALESCE((SELECT requests FROM flowline_collab_limits WHERE scope='mutation' AND subject=? AND bucket=?),0)<120 AND COALESCE((SELECT requests FROM flowline_collab_limits WHERE scope='mutation' AND subject='global' AND bucket=?),0)<3000`, args: [user.subject, minute, minute] };
}
function quotaBumps(user, minute, successSql, successArgs) {
  return [user.subject, 'global'].map(subject => [`INSERT INTO flowline_collab_limits(scope,subject,bucket,requests) SELECT 'mutation',?,?,1 WHERE ${successSql} ON CONFLICT(scope,subject,bucket) DO UPDATE SET requests=requests+1`, subject, minute, ...successArgs]);
}
const quotaRead = (user, minute) => ["SELECT COALESCE((SELECT requests FROM flowline_collab_limits WHERE scope='mutation' AND subject=? AND bucket=?),0) AS own, COALESCE((SELECT requests FROM flowline_collab_limits WHERE scope='mutation' AND subject='global' AND bucket=?),0) AS total", user.subject, minute, minute];
const atLimit = counts => counts?.own >= 120 || counts?.total >= 3000;
const cleanup = timestamp => [
  ["DELETE FROM flowline_collab_limits WHERE (scope='mutation' AND bucket<?) OR (scope='create' AND bucket<?)", Math.floor(timestamp / 60_000) - 1, Math.floor(timestamp / DAY) - 1],
  ['DELETE FROM flowline_collab_presence WHERE seen_at<?', timestamp - PRESENCE_TTL * 2],
];

async function createRoom(request, env, user, now) {
  const body = await bodyJson(request, MAX_GRAPH_BYTES + 4096); keys(body, ['diagram']);
  rejectOwnershipFields(body.diagram);
  let diagram;
  try { diagram = validateDiagram(body.diagram); } catch { throw invalid('请提供有效的流程图或思维导图'); }
  if (new TextEncoder().encode(JSON.stringify(diagram)).length > MAX_GRAPH_BYTES) throw tooLarge();
  const id = crypto.randomUUID(); diagram.id = id;
  let doc, state;
  try { doc = createCollabDocument(diagram); state = Y.encodeStateAsUpdate(doc); }
  catch { throw invalid('协作图数据无效'); }
  finally { doc?.destroy(); }
  if (state.length > MAX_COLLAB_STATE_BYTES) throw tooLarge();
  const timestamp = now(), day = Math.floor(timestamp / DAY), guard = memberGuard(user), token = crypto.randomUUID();
  await expireTrash(env, user, timestamp);
  const rows = await query(env, [...cleanup(timestamp),
    [`INSERT INTO flowline_collab_rooms(id,owner_subject,name,state,revision,created_at,updated_at,write_token)
      SELECT ?,?,?,?,1,?,?,? WHERE ${guard.sql}
      AND (SELECT COUNT(*) FROM flowline_collab_rooms WHERE owner_subject=? AND deleted_at IS NULL)<20
      AND COALESCE((SELECT requests FROM flowline_collab_limits WHERE scope='create' AND subject=? AND bucket=?),0)<10 RETURNING *`, id, user.subject, diagram.name, state.buffer, timestamp, timestamp, token, ...guard.args, user.subject, user.subject, day],
    ["INSERT INTO flowline_collab_limits(scope,subject,bucket,requests) SELECT 'create',?,?,1 WHERE EXISTS(SELECT 1 FROM flowline_collab_rooms WHERE id=? AND write_token=?) ON CONFLICT(scope,subject,bucket) DO UPDATE SET requests=requests+1", user.subject, day, id, token],
    [`SELECT ${guard.sql} AS allowed,(SELECT COUNT(*) FROM flowline_collab_rooms WHERE owner_subject=? AND deleted_at IS NULL) AS count`, ...guard.args, user.subject],
    ...recordHistory(id, 1, diagram, timestamp, token),
    ...pruneHistory(user.subject, id),
  ]);
  const row = rows[2][0];
  if (!row) {
    if (!rows[4][0]?.allowed) throw denied();
    if (rows[4][0]?.count >= 20) throw fail(409, 'room_limit', '每个账号最多创建 20 份协作图');
    throw fail(429, 'room_create_limited', '今天创建的协作图已达上限，请明天再试', Math.max(1, Math.ceil(((day + 1) * DAY - timestamp) / 1000)));
  }
  return reply({ room: roomView({ ...row, role: 'owner' }), state: encodeBase64(state), revision: row.revision }, 201);
}

function peersQuery(env, id, timestamp) {
  return [`SELECT p.client_id,p.subject,p.selection,p.seen_at,COALESCE(i.name,m.name,'协作成员') AS name
    FROM flowline_collab_presence p JOIN flowline_collab_rooms r ON r.id=p.room_id
    LEFT JOIN flowline_collab_identities i ON i.subject=p.subject LEFT JOIN flowline_members m ON m.subject=p.subject
    WHERE p.room_id=? AND p.seen_at>? AND (m.status='member' OR i.owner_email_hash=?)
    AND (r.owner_subject=p.subject OR EXISTS(SELECT 1 FROM flowline_collab_members a WHERE a.room_id=r.id AND a.subject=p.subject))
    ORDER BY p.seen_at DESC,p.client_id LIMIT 32`, id, timestamp - PRESENCE_TTL, ownerHash(env)];
}
function peersView(rows, diagram) {
  const ids = new Set([...diagram.nodes, ...diagram.edges].map(item => item.id));
  return rows.map(row => ({ clientId: row.client_id, subject: row.subject, name: row.name, selection: JSON.parse(row.selection).filter(id => ids.has(id)), seenAt: new Date(row.seen_at).toISOString() }));
}
function presenceSlot(id, user, clientId, timestamp) {
  return { sql: '(EXISTS(SELECT 1 FROM flowline_collab_presence WHERE room_id=? AND subject=? AND client_id=? AND seen_at>?) OR (SELECT COUNT(*) FROM flowline_collab_presence WHERE room_id=? AND subject=? AND seen_at>?)<4)', args: [id, user.subject, clientId, timestamp - PRESENCE_TTL, id, user.subject, timestamp - PRESENCE_TTL] };
}
const sessionsFull = () => fail(429, 'presence_sessions_full', '同一协作图最多同时打开 4 个页面，请关闭多余页面', 15);
async function syncRoom(request, env, user, id, now) {
  const body = await bodyJson(request, Math.ceil(MAX_UPDATE_BYTES / 3) * 4 + 50_000); keys(body, ['stateVector', 'update', 'clientId', 'presence', 'historyRevision', 'snapshotRevision', 'generation']);
  if (typeof body.clientId !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(body.clientId)) throw invalid('协作会话编号无效');
  if (body.generation !== undefined && (!Number.isSafeInteger(body.generation) || body.generation < 1)) throw invalid('协作会话代次无效');
  const vector = checkedUpdate(body.stateVector, 16_384);
  try { Y.decodeStateVector(vector); } catch { throw invalid('协作状态向量无效'); }
  const update = body.update === undefined ? null : checkedUpdate(body.update);
  if (body.snapshotRevision !== undefined && (!update || body.historyRevision !== undefined || !Number.isSafeInteger(body.snapshotRevision) || body.snapshotRevision < 0)) throw invalid('AI 修改的同步版本无效');
  if (body.historyRevision !== undefined && (!update || !Number.isSafeInteger(body.historyRevision) || body.historyRevision < 0)) throw invalid('撤销操作的同步版本无效');
  if (body.presence !== undefined) {
    keys(body.presence, ['selection']);
    if (!Array.isArray(body.presence.selection) || body.presence.selection.length > 50 || body.presence.selection.some(id => typeof id !== 'string' || !id || id.length > 128)) throw invalid('协作选中状态无效');
  }
  const canView = access(user), canEdit = access(user, 'edit');
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await readRoom(env, user, id);
    if ((body.generation ?? 1) !== row.generation) throw fail(409, 'room_generation_changed', '协作图已恢复，旧会话的修改未应用，请保留草稿并重新打开');
    const before = blob(row.state), { doc, diagram: original } = checkedDoc(before, true);
    let changed, encoded, diagram;
    try {
      if (update) {
        try { Y.applyUpdate(doc, update); diagram = validateCollabDocument(doc); }
        catch (error) { if (error.code === 'collab_too_large') throw tooLarge(); throw fail(400, 'invalid_collab_state', '协作更新无效或缺少前置数据，请重新同步'); }
        if (diagram.id !== id || diagram.kind !== original.kind || diagram.version !== original.version) throw fail(400, 'invalid_collab_state', '协作图的编号和类型不能更改');
      } else diagram = original;
      encoded = Y.encodeStateAsUpdate(doc); changed = !sameBytes(before, encoded);
      if (encoded.length > MAX_COLLAB_STATE_BYTES) throw tooLarge();
      if (changed && row.role === 'viewer') throw readOnly();
      // Snapshot applications and structural history commit against exactly
      // the checked revision; CAS retries cannot merge a stale destructive change.
      // An already-committed update is still acknowledged after a lost reply.
      if (changed && body.snapshotRevision !== undefined && body.snapshotRevision !== row.revision) {
        return reply({ error: { code: 'snapshot_conflict', message: '原图已被其他成员更新，AI 修改未应用' }, room: roomView(row), state: encodeBase64(before), revision: row.revision }, 409);
      }
      if (changed && body.historyRevision !== undefined && body.historyRevision !== row.revision) {
        return reply({ error: { code: 'history_conflict', message: '其他成员已更新协作图，本次撤销已取消' }, room: roomView(row), state: encodeBase64(before), revision: row.revision }, 409);
      }
    } finally { doc.destroy(); }
    // Rate windows start after input/merge work, not when a slow upload began.
    // Each CAS retry charges the current window; previous buckets stay intact.
    const timestamp = now(), minute = Math.floor(timestamp / 60_000), quota = quotaGuard(user, minute);
    const ids = new Set([...diagram.nodes, ...diagram.edges].map(item => item.id));
    const selection = body.presence === undefined ? null : JSON.stringify([...new Set(body.presence.selection.filter(id => ids.has(id)))]);
    const slot = presenceSlot(id, user, body.clientId, timestamp);
    const token = crypto.randomUUID(), success = 'EXISTS(SELECT 1 FROM flowline_collab_rooms WHERE id=? AND write_token=?) OR EXISTS(SELECT 1 FROM flowline_collab_presence WHERE room_id=? AND subject=? AND client_id=? AND write_token=?)';
    const successArgs = [id, token, id, user.subject, body.clientId, token];
    const statements = [...cleanup(timestamp)];
    if (changed) statements.push([`UPDATE flowline_collab_rooms AS r SET state=?,name=?,revision=revision+1,updated_at=MAX(updated_at,?),write_token=? WHERE id=? AND revision=? AND generation=? AND ${canEdit.sql} AND ${quota.sql}${selection === null ? '' : ` AND ${slot.sql}`}`, encoded.buffer, diagram.name, timestamp, token, id, row.revision, row.generation, ...canEdit.args, ...quota.args, ...(selection === null ? [] : slot.args)]);
    if (changed) statements.push(...recordHistory(id, row.revision, original, row.updated_at, token), ...recordHistory(id, row.revision + 1, diagram, timestamp, token), ...pruneHistory(row.owner_subject, id));
    if (selection !== null) statements.push([`INSERT INTO flowline_collab_presence(room_id,subject,client_id,selection,seen_at,write_token)
      SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM flowline_collab_rooms r WHERE r.id=? AND r.generation=? AND ${canView.sql}${changed ? ' AND r.write_token=?' : ''}) AND ${quota.sql}
      AND ${slot.sql}
      ON CONFLICT(room_id,subject,client_id) DO UPDATE SET selection=excluded.selection,seen_at=excluded.seen_at,write_token=excluded.write_token
      WHERE seen_at<=excluded.seen_at AND (selection<>excluded.selection OR seen_at<=?)`, id, user.subject, body.clientId, selection, timestamp, token, id, row.generation, ...canView.args, ...(changed ? [token] : []), ...quota.args, ...slot.args, timestamp - 3000]);
    statements.push(...quotaBumps(user, minute, success, successArgs));
    const resultIndex = statements.length;
    statements.push(roomQuery(id, user), peersQuery(env, id, timestamp), quotaRead(user, minute), ['SELECT selection,seen_at,write_token FROM flowline_collab_presence WHERE room_id=? AND subject=? AND client_id=?', id, user.subject, body.clientId], [`SELECT ${slot.sql} AS available`, ...slot.args]);
    const results = await query(env, statements), latest = results[resultIndex][0], ownPresence = results[resultIndex + 3][0];
    if (!latest) { await readRoom(env, user, id); throw denied(); }
    if (latest.generation !== row.generation) throw fail(409, 'room_generation_changed', '协作图已恢复，请保留草稿并重新打开');
    if (changed && latest.write_token !== token) {
      if (latest.role === 'viewer') throw readOnly();
      if (atLimit(results[resultIndex + 2][0])) throw limited(timestamp);
      if (selection !== null && !results[resultIndex + 4][0]?.available) throw sessionsFull();
      continue;
    }
    if (selection !== null && !(ownPresence?.seen_at > timestamp || (ownPresence?.seen_at > timestamp - 3000 && ownPresence.selection === selection)) && ownPresence?.write_token !== token) {
      if (atLimit(results[resultIndex + 2][0])) throw limited(timestamp);
      throw sessionsFull();
    }
    const { doc: finalDoc, diagram: finalDiagram } = checkedDoc(blob(latest.state), true);
    try {
      return reply({ room: roomView(latest), update: encodeBase64(Y.encodeStateAsUpdate(finalDoc, vector)), revision: latest.revision, peers: peersView(results[resultIndex + 1], finalDiagram) });
    } finally { finalDoc.destroy(); }
  }
  throw fail(409, 'sync_busy', '其他成员正在同步修改，稍后会自动重试', 1);
}

function recordHistory(id, revision, diagram, timestamp, token) {
  const document = JSON.stringify(diagram), bytes = new TextEncoder().encode(document).length;
  return [[`INSERT OR IGNORE INTO flowline_collab_history(id,room_id,revision,document,name,kind,node_count,edge_count,bytes,created_at)
    SELECT ?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM flowline_collab_rooms WHERE id=? AND write_token=?)`, crypto.randomUUID(), id, revision, document, diagram.name, diagram.kind, diagram.nodes.length, diagram.edges.length, bytes, timestamp, id, token]];
}
function pruneHistory(owner, id) {
  return [
    [`DELETE FROM flowline_collab_history WHERE room_id=? AND id NOT IN(SELECT id FROM flowline_collab_history WHERE room_id=? ORDER BY revision DESC LIMIT ?)`, id, id, HISTORY_PER_ROOM],
    [`DELETE FROM flowline_collab_history WHERE id IN(SELECT id FROM (SELECT h.id,SUM(h.bytes) OVER(ORDER BY h.created_at DESC,h.revision DESC,h.id DESC) AS running FROM flowline_collab_history h JOIN flowline_collab_rooms r ON r.id=h.room_id WHERE r.owner_subject=?) WHERE running>?)`, owner, HISTORY_OWNER_BYTES],
  ];
}
function historyView(row) {
  return { id: row.id, revision: row.revision, name: row.name, kind: row.kind, createdAt: new Date(row.created_at).toISOString(), nodeCount: row.node_count, edgeCount: row.edge_count, bytes: row.bytes };
}
function trashView(row) {
  return { ...roomView(row), deletedAt: new Date(row.deleted_at).toISOString(), expiresAt: new Date(row.deleted_at + TRASH_DAYS * DAY).toISOString(), deletionToken: row.deletion_token };
}
async function expireTrash(env, user, timestamp) {
  const guard = access(user, 'owner', 'r', true);
  const expired = `SELECT r.id FROM flowline_collab_rooms r WHERE r.deleted_at IS NOT NULL AND r.deleted_at<=? AND ${guard.sql}`;
  const args = [timestamp - TRASH_DAYS * DAY, ...guard.args];
  await query(env, [
    ...['flowline_collab_history', 'flowline_collab_members', 'flowline_collab_presence'].map(table => [`DELETE FROM ${table} WHERE room_id IN(${expired})`, ...args]),
    [`DELETE FROM flowline_collab_rooms WHERE id IN(${expired})`, ...args],
  ]);
}
async function historyRequest(env, user, id, versionId) {
  const room = await readRoom(env, user, id), { doc, diagram } = checkedDoc(blob(room.state), true); doc.destroy();
  // Legacy rooms acquire their first snapshot lazily. The write token prevents a
  // concurrent edit or trash action from recording a stale current revision.
  await query(env, [...recordHistory(id, room.revision, diagram, room.updated_at, room.write_token), ...pruneHistory(room.owner_subject, id)]);
  const guard = access(user);
  const [rows] = await query(env, [[`SELECT ${versionId ? 'h.*' : 'h.id,h.revision,h.name,h.kind,h.created_at,h.node_count,h.edge_count,h.bytes'} FROM flowline_collab_history h JOIN flowline_collab_rooms r ON r.id=h.room_id WHERE h.room_id=? AND ${guard.sql}${versionId ? ' AND h.id=?' : ''} ORDER BY h.revision DESC LIMIT ?`, id, ...guard.args, ...(versionId ? [versionId] : []), versionId ? 1 : HISTORY_PER_ROOM]]);
  // Do not disclose cached snapshots after revocation during the read.
  const current = await readRoom(env, user, id);
  if (versionId) {
    if (!rows.length) throw fail(404, 'version_not_found', '此版本已过期或不存在，请刷新历史记录');
    return reply({ document: JSON.parse(rows[0].document), version: historyView(rows[0]), room: roomView(current), revision: current.revision, generation: current.generation });
  }
  return reply({ versions: rows.map(historyView), room: roomView(current), retention: { historyPerRoom: HISTORY_PER_ROOM, historyOwnerBytes: HISTORY_OWNER_BYTES } });
}
async function trashRequest(env, user, id, timestamp) {
  await expireTrash(env, user, timestamp);
  const guard = access(user, 'owner', 'r', true);
  const [rows] = await query(env, [[`SELECT ${id ? 'r.*' : 'r.id,r.name,r.generation,r.revision,r.updated_at,r.deleted_at,r.deletion_token'}, 'owner' AS role FROM flowline_collab_rooms r WHERE r.deleted_at IS NOT NULL AND ${guard.sql}${id ? ' AND r.id=?' : ''} ORDER BY r.deleted_at DESC,r.id LIMIT ?`, ...guard.args, ...(id ? [id] : []), id ? 1 : TRASH_ROOMS]]);
  if (id) {
    if (!rows.length) throw denied();
    const { doc, diagram } = checkedDoc(blob(rows[0].state), true); doc.destroy();
    return reply({ room: trashView(rows[0]), document: diagram, deletionToken: rows[0].deletion_token });
  }
  return reply({ rooms: rows.map(trashView), retention: { trashRetentionDays: TRASH_DAYS, trashBytes: TRASH_BYTES, trashRooms: TRASH_ROOMS } });
}
async function purgeTrash(request, env, user, id, now) {
  const body = await bodyJson(request, 2048); keys(body, ['deletionToken']);
  if (!uuid.test(body.deletionToken || '')) throw invalid('请刷新回收站后重试，彻底删除必须提供本次删除凭据');
  const timestamp = now(), token = crypto.randomUUID(), minute = Math.floor(timestamp / 60_000);
  const guard = access(user, 'owner', 'r', true), quota = quotaGuard(user, minute);
  const success = 'EXISTS(SELECT 1 FROM flowline_collab_rooms WHERE id=? AND write_token=?)', successArgs = [id, token];
  const statements = [...cleanup(timestamp),
    [`UPDATE flowline_collab_rooms AS r SET write_token=? WHERE id=? AND deleted_at IS NOT NULL AND deletion_token=? AND ${guard.sql} AND ${quota.sql} RETURNING id`, token, id, body.deletionToken, ...guard.args, ...quota.args],
    ...['flowline_collab_history', 'flowline_collab_members', 'flowline_collab_presence'].map(table => [`DELETE FROM ${table} WHERE room_id=? AND ${success}`, id, ...successArgs]),
    ...quotaBumps(user, minute, success, successArgs),
    [`DELETE FROM flowline_collab_rooms WHERE id=? AND write_token=?`, id, token],
  ];
  const readIndex = statements.length;
  statements.push(roomQuery(id, user, 'owner', true), quotaRead(user, minute));
  const rows = await query(env, statements);
  if (!rows[2].length) {
    if (!rows[readIndex].length) throw denied();
    if (atLimit(rows[readIndex + 1][0])) throw limited(timestamp);
    throw fail(409, 'room_lifecycle_conflict', '这份协作图已恢复或再次删除，本次彻底删除未应用，请刷新回收站');
  }
  return reply({ purged: true, id });
}

async function changeLifecycle(request, env, user, id, restoring, now) {
  const body = await bodyJson(request, 2048);
  keys(body, restoring ? ['deletionToken'] : ['expectedRevision', 'expectedGeneration']);
  if (restoring ? !uuid.test(body.deletionToken || '') : !Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 1 || !Number.isSafeInteger(body.expectedGeneration) || body.expectedGeneration < 1) throw invalid('请刷新后重试，恢复或删除必须提供当前版本凭据');
  const timestamp = now(); await expireTrash(env, user, timestamp);
  const guard = access(user, 'owner', 'r', true);
  const [[original]] = await query(env, [roomQuery(id, user, 'owner', true)]);
  if (!original) throw denied();
  const isRetry = row => restoring ? row.deleted_at === null && row.deletion_token === body.deletionToken : row.deleted_at !== null && row.revision === body.expectedRevision + 1 && row.generation === body.expectedGeneration + 1;
  const response = row => restoring ? reply({ room: roomView(row), state: encodeBase64(blob(row.state)), revision: row.revision, restored: true }) : reply({ room: trashView(row), deletionToken: row.deletion_token, deleted: true });
  if (isRetry(original)) return response(original);
  const matches = restoring ? original.deleted_at !== null && original.deletion_token === body.deletionToken : original.deleted_at === null && original.revision === body.expectedRevision && original.generation === body.expectedGeneration;
  if (!matches) throw fail(409, 'room_lifecycle_conflict', '协作图状态或内容已改变，请刷新预览后重试');
  const token = crypto.randomUUID(), deletionToken = restoring ? original.deletion_token : crypto.randomUUID(), minute = Math.floor(timestamp / 60_000), quota = quotaGuard(user, minute);
  const success = 'EXISTS(SELECT 1 FROM flowline_collab_rooms WHERE id=? AND write_token=?)', successArgs = [id, token];
  const capacity = restoring ? `(SELECT COUNT(*) FROM flowline_collab_rooms WHERE owner_subject=? AND deleted_at IS NULL)<20` : `(SELECT COUNT(*) FROM flowline_collab_rooms WHERE owner_subject=? AND deleted_at IS NOT NULL)<? AND COALESCE((SELECT SUM(length(state)) FROM flowline_collab_rooms WHERE owner_subject=? AND deleted_at IS NOT NULL),0)+length(r.state)<=?`;
  const capacityArgs = restoring ? [user.subject] : [user.subject, TRASH_ROOMS, user.subject, TRASH_BYTES];
  const { doc, diagram } = checkedDoc(blob(original.state), true); doc.destroy();
  const statements = [...cleanup(timestamp),
    [`UPDATE flowline_collab_rooms AS r SET deleted_at=?,deletion_token=?,generation=generation+1,revision=revision+1,updated_at=MAX(updated_at,?),write_token=? WHERE id=? AND revision=? AND generation=? AND ${guard.sql} AND ${quota.sql} AND ${capacity} AND ${restoring ? 'deleted_at IS NOT NULL AND deletion_token=?' : 'deleted_at IS NULL'} RETURNING id`, restoring ? null : timestamp, deletionToken, timestamp, token, id, original.revision, original.generation, ...guard.args, ...quota.args, ...capacityArgs, ...(restoring ? [body.deletionToken] : [])],
    ...recordHistory(id, original.revision, diagram, original.updated_at, token),
    ...(restoring ? recordHistory(id, original.revision + 1, diagram, timestamp, token) : []),
    ...pruneHistory(user.subject, id),
    [`DELETE FROM flowline_collab_presence WHERE room_id=? AND ${success}`, id, ...successArgs],
    ...quotaBumps(user, minute, success, successArgs),
  ];
  const readIndex = statements.length;
  statements.push(roomQuery(id, user, 'owner', true), quotaRead(user, minute), [`SELECT (SELECT COUNT(*) FROM flowline_collab_rooms WHERE owner_subject=? AND deleted_at IS NULL) AS active, (SELECT COUNT(*) FROM flowline_collab_rooms WHERE owner_subject=? AND deleted_at IS NOT NULL) AS trashCount, COALESCE((SELECT SUM(length(state)) FROM flowline_collab_rooms WHERE owner_subject=? AND deleted_at IS NOT NULL),0) AS trashBytes`, user.subject, user.subject, user.subject]);
  const rows = await query(env, statements), latest = rows[readIndex][0];
  if (!latest) throw denied();
  if (!rows[2].length) {
    if (isRetry(latest)) return response(latest);
    if (atLimit(rows[readIndex + 1][0])) throw limited(timestamp);
    const counts = rows[readIndex + 2][0];
    if (restoring && counts.active >= 20) throw fail(409, 'room_limit', '每个账号最多创建 20 份协作图，请先整理现有协作图');
    if (!restoring && (counts.trashCount >= TRASH_ROOMS || counts.trashBytes + blob(latest.state).length > TRASH_BYTES)) throw fail(413, 'collab_trash_full', '协作回收站已满，请先恢复或彻底删除其中的文件；不会自动清除未过期内容');
    throw fail(409, 'room_lifecycle_conflict', '协作图状态或内容已改变，本次操作未应用，请刷新预览');
  }
  return response(latest);
}

// Exact email lookup only; no directory or account-existence response is exposed.
function eligibleTarget(env, email, subject) {
  return { sql: `EXISTS(SELECT 1 FROM (SELECT subject FROM flowline_members UNION SELECT subject FROM flowline_collab_identities) s
    LEFT JOIN flowline_members m ON m.subject=s.subject LEFT JOIN flowline_collab_identities i ON i.subject=s.subject
    WHERE s.subject=? AND COALESCE(i.email,m.email)=? AND (m.status='member' OR i.owner_email_hash=?))`, args: [subject, email, ownerHash(env)] };
}
function membersQuery(id) {
  return [`SELECT s.subject,s.role,COALESCE(i.name,m.name,'协作成员') AS name,COALESCE(i.email,m.email,'') AS email FROM
    (SELECT owner_subject AS subject,'owner' AS role FROM flowline_collab_rooms WHERE id=? UNION ALL SELECT subject,role FROM flowline_collab_members WHERE room_id=?) s
    LEFT JOIN flowline_collab_identities i ON i.subject=s.subject LEFT JOIN flowline_members m ON m.subject=s.subject ORDER BY CASE WHEN s.role='owner' THEN 0 ELSE 1 END,name,s.subject`, id, id];
}
async function membersRequest(request, env, user, id, targetSubject, now) {
  const [[room], existing] = await query(env, [roomQuery(id, user, 'owner'), membersQuery(id)]);
  if (!room) throw denied();
  if (request.method === 'GET') return reply({ members: existing });
  const recipientUnavailable = () => fail(400, 'recipient_unavailable', '无法添加此账号，请确认对方已注册、账号可用，并填写完整登录邮箱');
  let recipient, role, target;
  if (request.method === 'PUT') {
    const body = await bodyJson(request, 2048); keys(body, ['email', 'role']);
    if (typeof body.email !== 'string' || body.email.length > 320 || !/^[^\s@]+@[^\s@]+$/.test(body.email.trim()) || !['editor', 'viewer'].includes(body.role)) throw invalid('请填写登录邮箱并选择编辑或查看权限');
    const email = body.email.trim().toLowerCase(); role = body.role;
    const [matches] = await query(env, [[`SELECT s.subject FROM (SELECT subject FROM flowline_members UNION SELECT subject FROM flowline_collab_identities) s
      LEFT JOIN flowline_members m ON m.subject=s.subject LEFT JOIN flowline_collab_identities i ON i.subject=s.subject
      WHERE COALESCE(i.email,m.email)=? AND (m.status='member' OR i.owner_email_hash=?) LIMIT 2`, email, ownerHash(env)]]);
    if (matches.length !== 1) throw recipientUnavailable();
    recipient = matches[0].subject; target = eligibleTarget(env, email, recipient);
  } else recipient = targetSubject;
  if (!subjectId.test(recipient || '') || recipient === room.owner_subject) throw invalid('协作图所有者的权限不能在这里修改');
  const timestamp = now(), token = crypto.randomUUID(), minute = Math.floor(timestamp / 60_000), guard = access(user, 'owner'), quota = quotaGuard(user, minute);
  const success = 'EXISTS(SELECT 1 FROM flowline_collab_rooms WHERE id=? AND write_token=?)', successArgs = [id, token];
  const statements = [...cleanup(timestamp),
    [`UPDATE flowline_collab_rooms AS r SET write_token=? WHERE id=? AND ${guard.sql} AND ${quota.sql}${target ? ` AND ${target.sql} AND (EXISTS(SELECT 1 FROM flowline_collab_members WHERE room_id=? AND subject=?) OR (SELECT COUNT(*) FROM flowline_collab_members WHERE room_id=?)<7)` : ''} RETURNING id`, token, id, ...guard.args, ...quota.args, ...(target ? [...target.args, id, recipient, id] : [])],
  ];
  if (request.method === 'PUT') statements.push([`INSERT INTO flowline_collab_members(room_id,subject,role,created_at) SELECT ?,?,?,? WHERE ${success} ON CONFLICT(room_id,subject) DO UPDATE SET role=excluded.role`, id, recipient, role, timestamp, ...successArgs]);
  else statements.push([`DELETE FROM flowline_collab_members WHERE room_id=? AND subject=? AND ${success}`, id, recipient, ...successArgs]);
  statements.push([`DELETE FROM flowline_collab_presence WHERE room_id=? AND subject=? AND ${success}`, id, recipient, ...successArgs], ...quotaBumps(user, minute, success, successArgs));
  const readIndex = statements.length;
  statements.push(roomQuery(id, user, 'owner'), membersQuery(id), quotaRead(user, minute));
  const results = await query(env, statements);
  if (!results[readIndex].length) throw denied();
  if (!results[2].length) {
    if (atLimit(results[readIndex + 2][0])) throw limited(timestamp);
    if (target && results[readIndex + 1].length >= 8 && !results[readIndex + 1].some(member => member.subject === recipient)) throw fail(409, 'room_member_limit', '每份协作图最多授权 8 人（含所有者）');
    throw recipientUnavailable();
  }
  return reply({ members: results[readIndex + 1] });
}

export async function handleCollabRequest(request, env, { now = Date.now } = {}) {
  try {
    const url = new URL(request.url), suffix = url.pathname.slice(PREFIX.length);
    if (!url.pathname.startsWith(PREFIX) || (suffix && !suffix.startsWith('/'))) throw fail(404, 'not_found', '接口不存在');
    if (url.search) throw invalid('协作接口不接受账号或房间查询参数');
    const segments = suffix ? suffix.slice(1).split('/') : [];
    const trashList = segments.length === 1 && segments[0] === 'trash';
    if (!trashList && (segments.length > 3 || (segments.length && !uuid.test(segments[0])) || (segments.length > 1 && !['sync', 'members', 'history', 'trash', 'restore'].includes(segments[1])) || (segments.length > 2 && !(segments[1] === 'members' ? subjectId.test(segments[2]) : segments[1] === 'history' && uuid.test(segments[2]))))) throw fail(404, 'not_found', '接口不存在');
    const methods = !segments.length ? ['GET', 'POST'] : trashList ? ['GET'] : segments.length === 1 ? ['GET', 'DELETE'] : ['sync', 'restore'].includes(segments[1]) ? ['POST'] : segments[1] === 'trash' ? ['GET', 'DELETE'] : segments[1] === 'history' ? ['GET'] : segments.length === 3 ? ['DELETE'] : ['GET', 'PUT'];
    if (!methods.includes(request.method)) return reply({ error: { code: 'method_not_allowed', message: '请求方式不受支持' } }, 405, { Allow: methods.join(', ') });
    checkOrigin(request);
    const user = await requireMembership(request, env);
    if (request.headers.get('X-Flowline-Workspace-Owner') !== user.subject) throw fail(409, 'account_changed', '当前账号已变化，请重新加载协作空间');
    const timestamp = now(); await registerIdentity(env, user, timestamp);
    if (!segments.length) {
      if (request.method === 'POST') return await createRoom(request, env, user, now);
      const guard = access(user);
      const [rooms] = await query(env, [[`SELECT r.id,r.name,r.updated_at,r.generation,r.revision,${roleSql} AS role FROM flowline_collab_rooms r WHERE ${guard.sql} ORDER BY r.updated_at DESC,r.id LIMIT 1000`, user.subject, user.subject, ...guard.args]]);
      return reply({ rooms: rooms.map(roomView) });
    }
    if (trashList) return await trashRequest(env, user, null, timestamp);
    if (segments.length === 1) {
      if (request.method === 'DELETE') return await changeLifecycle(request, env, user, segments[0], false, now);
      const room = await readRoom(env, user, segments[0]);
      return reply({ room: roomView(room), state: encodeBase64(blob(room.state)), revision: room.revision });
    }
    if (segments[1] === 'history') return await historyRequest(env, user, segments[0], segments[2]);
    if (segments[1] === 'trash') return request.method === 'DELETE' ? await purgeTrash(request, env, user, segments[0], now) : await trashRequest(env, user, segments[0], timestamp);
    if (segments[1] === 'restore') return await changeLifecycle(request, env, user, segments[0], true, now);
    if (segments[1] === 'sync') return await syncRoom(request, env, user, segments[0], now);
    return await membersRequest(request, env, user, segments[0], segments[2], now);
  } catch (error) {
    const safe = error instanceof AccountApiError ? error : unavailable();
    return reply({ error: { code: safe.code, message: safe.message }, ...(safe.status === 401 ? { signInUrl: env?.AUTH_PROVIDER === 'local' ? '/auth' : '/signin-with-chatgpt?return_to=%2F' } : {}) }, safe.status, safe.retryAfter ? { 'Retry-After': String(safe.retryAfter) } : {});
  }
}
