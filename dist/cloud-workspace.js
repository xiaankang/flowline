import { MAX_WORKSPACE_BYTES, validateWorkspace } from './workspace-schema.js';
import { singleChangedDocument, prepareConflictCopy } from './conflict-copy.js';
import { withRequestId } from './request-error.js';

const clone = value => value === null ? null : JSON.parse(JSON.stringify(value));
export class CloudWorkspaceError extends Error {
  constructor(code, message, { retryable = false, status = 0, identityLost = false, retryAt = 0 } = {}) {
    super(message); this.name = 'CloudWorkspaceError'; this.code = code;
    this.retryable = retryable; this.status = status; this.identityLost = identityLost; this.retryAt = retryAt;
  }
}
const cancelled = () => Object.assign(new CloudWorkspaceError('cancelled', '工作区请求已取消'), { name: 'AbortError' });
const invalidResponse = () => new CloudWorkspaceError('invalid_response', '云端返回的工作区数据无效，修改尚未确认，请先导出备份');
const REJECTED_WRITE_CODES = new Set(['workspace_invalid', 'workspace_too_large', 'document_too_large', 'trash_full', 'invalid_request', 'request_too_large']);
function readEnvelope(value) {
  if (!value || typeof value !== 'object' || !Number.isSafeInteger(value.revision) || value.revision < 0) throw invalidResponse();
  let workspace;
  try { workspace = validateWorkspace(value.workspace); } catch { throw invalidResponse(); }
  const result = { workspace, revision: value.revision };
  if (value.capabilities && typeof value.capabilities === 'object') {
    const { incremental, documentDelta, history, trash } = value.capabilities;
    result.capabilities = {
      incremental: incremental === true, documentDelta: incremental === true && documentDelta === true,
      history: history === true, trash: trash === true,
    };
    result.limits = value.limits && typeof value.limits === 'object'
      ? Object.fromEntries(Object.entries(value.limits).filter(([, number]) => Number.isSafeInteger(number) && number > 0)) : {};
  }
  return result;
}
function httpError(response, body) {
  const status = response.status;
  const code = typeof body?.error?.code === 'string' ? body.error.code : '';
  if (status === 401) return new CloudWorkspaceError('unauthorized', '登录状态已失效，请重新登录', { status, identityLost: true });
  if (status === 403) return new CloudWorkspaceError('access_denied', '当前账号没有工作区访问权限', { status, identityLost: true });
  if (status === 409 && code === 'account_changed') return new CloudWorkspaceError(code, '账号已切换，请重新加载当前账号的工作区', { status, identityLost: true });
  if (status === 409) return Object.assign(new CloudWorkspaceError('revision_conflict', '云端已有更新，当前修改已保留。请先导出备份，再重新加载，避免覆盖其他窗口的修改', { status }), { versionRejected: code === 'revision_conflict' });
  if (status === 429) {
    const raw = response.headers?.get('Retry-After');
    const parsed = /^\d+$/.test(raw || '') ? Number(raw) : Math.ceil((Date.parse(raw) - Date.now()) / 1000);
    const seconds = Number.isFinite(parsed) ? Math.max(1, Math.min(86400, parsed)) : 60;
    return new CloudWorkspaceError('rate_limited', `云端保存请求较多，请 ${seconds} 秒后重试，当前修改已保留`, { status, retryable: true, retryAt: Date.now() + seconds * 1000 });
  }
  if (status >= 500) return new CloudWorkspaceError(code || 'server_error', '云端暂不可用，当前修改已保留，稍后重试', { status, retryable: true });
  if ([400, 413, 415].includes(status) && REJECTED_WRITE_CODES.has(code)) return Object.assign(new CloudWorkspaceError(code, typeof body?.error?.message === 'string' ? body.error.message.slice(0, 500) : '服务器拒绝了这次保存，当前修改尚未写入', { status }), { confirmedRejection: true });
  if (status === 413) return new CloudWorkspaceError(['trash_full', 'document_too_large'].includes(code) ? code : 'workspace_too_large', typeof body?.error?.message === 'string' ? body.error.message.slice(0, 500) : '工作区超过云端容量限制，请先导出备份并减少内容', { status });
  return new CloudWorkspaceError('server_error', '云端保存暂不可用，当前修改已保留，请稍后重新加载', { status });
}

export function workspaceChanges(base, next, serialize = JSON.stringify) {
  const old = new Map(base.documents.map(document => [document.id, serialize(document)]));
  const ids = new Set(next.documents.map(document => document.id));
  const changes = { upsertDocuments: next.documents.filter(document => old.get(document.id) !== serialize(document)), deleteDocumentIds: base.documents.filter(document => !ids.has(document.id)).map(document => document.id) };
  const order = next.documents.map(document => document.id);
  if (JSON.stringify(order) !== JSON.stringify(base.documents.map(document => document.id))) changes.documentOrder = order;
  if (serialize(base.templates) !== serialize(next.templates)) changes.templates = next.templates;
  if (base.currentId !== next.currentId) changes.currentId = next.currentId;
  return changes;
}

/** Identity-bound, serialized saves with bounded retries and optional tab-local draft recovery. */
export function createCloudWorkspace({ fetchImpl = globalThis.fetch, onStatus = () => {}, onIdentityLost = () => {}, onRemoteDocuments = null, debounceMs = 500, timeoutMs = 20000, autoRetryDelays = [1500, 4000, 10000], draftStore = null } = {}) {
  if (typeof fetchImpl !== 'function') throw new TypeError('工作区需要可用的网络请求方法');
  const delay = Number.isFinite(debounceMs) ? Math.max(0, debounceMs) : 500;
  const timeout = Number.isFinite(timeoutMs) ? Math.max(1, timeoutMs) : 20000;
  const retryDelays = Array.isArray(autoRetryDelays) ? autoRetryDelays.filter(value => Number.isFinite(value) && value >= 0).slice(0, 5) : [];
  let epoch = 0, current = null;
  const active = session => current === session && session.epoch === epoch;
  const assertActive = session => { if (!active(session)) throw cancelled(); };
  // Cache only our own detached, validated snapshots. Caller-owned documents
  // remain mutable and must be validated again on each edit.
  const encoded = new WeakMap(), encoder = new TextEncoder();
  function encoding(value) {
    let entry = encoded.get(value);
    if (!entry) {
      const text = JSON.stringify(value);
      entry = { text, bytes: encoder.encode(text).byteLength };
      encoded.set(value, entry);
    }
    return entry;
  }
  const textOf = value => encoding(value).text;
  const sameValue = (a,b) => a === b || textOf(a) === textOf(b);
  const sameWorkspace = (a,b) => a === b || (a.currentId === b.currentId &&
    a.documents.length === b.documents.length && sameValue(a.templates,b.templates) &&
    a.documents.every((doc,index) => sameValue(doc,b.documents[index])));
  // An unacknowledged PUT remains dirty even after Undo returns to the previous base.
  const dirty = session => !!session?.loaded && (!!session.saving || !!session.sent || !!session.recovery || !sameWorkspace(session.latest.workspace, session.confirmed));
  function result(session) {
    const snapshot = session.latest.workspace;
    let detached;
    // Most background acknowledgements only consume the revision.
    return { get workspace() { return detached ??= clone(snapshot); }, revision: session.revision,
      recovery: { recovered: session.recovered, conflict: !!session.recovery || session.error?.code === 'revision_conflict' } };
  }
  function saveState(session = current) {
    return { lastSavedAt: session?.lastSavedAt || null, retryAt: session?.retryAt || 0, backupAvailable: !!session?.backupAvailable, backupError: session?.backupError || null, backupPending: !!session?.backupPending, recovered: !!session?.recovered, conflict: !!session?.recovery || session?.error?.code === 'revision_conflict', state: session?.status || 'idle', message: session?.message || '' };
  }
  function emit(session, state, message) {
    if (!active(session)) return;
    session.status = state; session.message = message;
    try { onStatus(state, message, saveState(session)); } catch { /* Views cannot invalidate a confirmed write. */ }
  }
  function recordFor(session) {
    const record = session.recoveryRecord ?? { version: 1, subject: session.subject, revision: session.revision, base: session.confirmed, latest: session.latest.workspace, sent: session.sent, lastSavedAt: session.lastSavedAt };
    return session.copyAttempt ? { ...record, copyAttempt: session.copyAttempt } : record;
  }
  function backup(session) {
    if (!draftStore || !session.loaded || !active(session) || session.invalidDraft) return;
    const generation = ++session.backupGeneration, pending = dirty(session);
    const finish = (okay, error = false) => {
      if (!active(session) || generation !== session.backupGeneration) return;
      session.backupPending = false;
      session.backupAvailable = !error && okay !== false && pending;
      session.backupError = error || okay === false ? '此标签页的草稿备份不可用，请及时导出备份' : null;
    };
    try {
      const operation = !pending ? draftStore.remove(session.subject)
        : draftStore.writeSnapshot ? draftStore.writeSnapshot(session.subject, recordFor(session), textOf)
        : draftStore.write(session.subject, clone(recordFor(session)));
      if (operation && typeof operation.then === 'function') {
        session.backupPending = true; session.backupAvailable = false;
        session.backupTask = Promise.resolve(operation).then(value => finish(value), () => finish(false, true)).then(() => {
          if (active(session) && generation === session.backupGeneration) emit(session, session.status, session.message);
        });
      } else { finish(operation); session.backupTask = Promise.resolve(); }
    } catch { finish(false, true); session.backupTask = Promise.resolve(); }
  }
  async function awaitBackup() {
    const session = current;
    if (!session) return;
    let task;
    do { task = session.backupTask; await task; assertActive(session); } while (task !== session.backupTask);
  }
  async function readDraft(session) {
    if (!draftStore) return null;
    try {
      const value = await draftStore.read(session.subject); assertActive(session);
      if (!value) return null;
      if (value.version !== 1 || value.subject !== session.subject || !Number.isSafeInteger(value.revision) || value.revision < 0) throw new Error('无效草稿');
      const base = validateWorkspace(value.base), latest = validateWorkspace(value.latest);
      let sent = null;
      if (value.sent !== null && value.sent !== undefined) {
        if (!Number.isSafeInteger(value.sent.revision) || value.sent.revision !== value.revision) throw new Error('无效草稿版本');
        sent = { workspace: validateWorkspace(value.sent.workspace), revision: value.sent.revision };
      }
      if (value.copyAttempt != null) {
        const {id,sourceId,name,updatedAt} = value.copyAttempt;
        session.copyAttempt = {id,sourceId,name,updatedAt};
      }
      session.backupAvailable = true;
      return { version: 1, subject: session.subject, revision: value.revision, base, latest, sent, lastSavedAt: typeof value.lastSavedAt === 'string' && Number.isFinite(Date.parse(value.lastSavedAt)) ? value.lastSavedAt : null };
    } catch { assertActive(session); session.invalidDraft = true; session.backupError = '未能读取此账号的标签页草稿，请保留原备份'; return null; }
  }
  function stopRetry(session) { clearTimeout(session.retryTimer); session.retryTimer = null; session.retryAt = 0; }
  function reset() {
    const previous = current; current = null; epoch++;
    if (!previous) return;
    clearTimeout(previous.timer); stopRetry(previous);
    for (const controller of previous.controllers) controller.abort(cancelled());
    previous.controllers.clear(); previous.review = null; previous.copyAttempt = null; previous.latest = null; previous.confirmed = null; previous.sent = null; previous.recovery = null; previous.recoveryRecord = null; previous.error = null; previous.rejected = null;
  }
  function scheduleRetry(session) {
    if (!active(session) || !session.loaded || !session.error?.retryable || session.retryCount >= retryDelays.length || !dirty(session)) return;
    stopRetry(session);
    const wait = Math.max(retryDelays[session.retryCount++], (session.error.retryAt || 0) - Date.now());
    session.retryAt = Date.now() + wait;
    session.retryTimer = setTimeout(() => {
      session.retryTimer = null; session.retryAt = 0;
      if (active(session)) retry(false).catch(() => {});
    }, wait);
  }
  function fail(session, error) {
    if (!active(session)) throw cancelled();
    if (error.identityLost) {
      const recovery = { subject: session.subject, hasPending: dirty(session), workspace: dirty(session) ? clone(session.recovery ?? session.latest.workspace) : null };
      reset();
      try { onStatus('error', error.message, saveState()); } catch { /* Keep identity cleanup intact. */ }
      try { onIdentityLost(error, recovery); } catch { /* Callers still receive the error. */ }
    } else {
      session.error = error; backup(session); scheduleRetry(session);
      emit(session, 'error', error.message);
    }
    throw error;
  }
  async function request(session, method, body, retryDelta = false) {
    assertActive(session);
    const controller = new AbortController(); session.controllers.add(controller);
    let rejectInterrupted;
    const interrupted = new Promise((_, reject) => { rejectInterrupted = reject; });
    const abort = () => rejectInterrupted(controller.signal.reason || cancelled());
    controller.signal.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => controller.abort(new CloudWorkspaceError('network_timeout', '云端请求超时，修改尚未确认，请保持页面或重试保存', { retryable: true })), timeout);
    const perform = async () => {
      assertActive(session);
      let response;
      try {
        response = await fetchImpl('/api/workspace', {
          method, credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: controller.signal,
          headers: { Accept: 'application/json', 'X-Flowline-Workspace-Owner': session.subject,
            ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
            ...(retryDelta ? { 'X-Flowline-Retry-Delta': '1' } : {}) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
      } catch (error) {
        if (controller.signal.aborted) throw controller.signal.reason || cancelled();
        throw new CloudWorkspaceError('network_error', '网络连接失败，修改尚未确认，请保持页面或重试保存', { retryable: true });
      }
      assertActive(session);
      if (!response || typeof response.json !== 'function') throw invalidResponse();
      if ([401, 403].includes(response.status)) throw withRequestId(httpError(response, null), response);
      let payload;
      try { payload = await response.json(); }
      catch { if (response.ok) throw invalidResponse(); }
      assertActive(session);
      if (!response.ok) throw withRequestId(httpError(response, payload), response, payload);
      return payload;
    };
    try { return await Promise.race([perform(), interrupted]); }
    finally { clearTimeout(timer); controller.signal.removeEventListener('abort', abort); session.controllers.delete(controller); }
  }
  const conflict = () => new CloudWorkspaceError('revision_conflict', '云端有其他修改，未同步草稿已保留。请先导出草稿，再选择采用云端版本');
  function adoptBase(session, remote) {
    session.revision = remote.revision; session.confirmed = remote.workspace;
    if (remote.capabilities) { session.capabilities = remote.capabilities; session.limits = remote.limits; }
  }
  // A delta replaces whole canonical rows in place. New IDs, z-order changes,
  // template updates and batch imports retain the existing snapshot protocol.
  function compactChanges(session, base, changes) {
    if (!session.capabilities.documentDelta || changes.documentOrder || changes.templates ||
        changes.deleteDocumentIds.length || changes.upsertDocuments.length !== 1) return null;
    const [doc] = changes.upsertDocuments;
    const size = encoding(doc).bytes;
    if (size < 8192) return null;
    const previous = base.documents.find(item => item.id === doc.id);
    if (!previous || previous.version !== doc.version || previous.kind !== doc.kind) return null;
    const delta = { id: doc.id, name: doc.name, updatedAt: doc.updatedAt, nodes: [], edges: [] };
    for (const key of ['nodes', 'edges']) {
      if (doc[key].length !== previous[key].length) return null;
      for (const [index, item] of doc[key].entries()) {
        const old = previous[key][index];
        if (old.id !== item.id) return null;
        if (JSON.stringify(old) !== JSON.stringify(item)) delta[key].push(item);
      }
    }
    if (encoding(delta).bytes > size / 2) return null;
    return { documentDelta: delta, ...(Object.hasOwn(changes, 'currentId') ? { currentId: changes.currentId } : {}) };
  }
  async function patch(session, workspace, revision, changes, retryDelta = false) {
    const saved = await request(session, 'PATCH', { expectedRevision: revision, changes }, retryDelta);
    if (!saved || !Number.isSafeInteger(saved.revision) || saved.revision !== revision + 1) throw invalidResponse();
    return { workspace, revision: saved.revision };
  }
  async function writeWorkspace(session, workspace, revision, base = session.confirmed) {
    if (!session.capabilities.incremental) return readEnvelope(await request(session, 'PUT', { workspace, expectedRevision: revision }));
    const changes = workspaceChanges(base, workspace, textOf);
    const compact = compactChanges(session, base, changes);
    if (compact) {
      try { return await patch(session, workspace, revision, compact); }
      catch (error) {
        // A pre-upgrade server may have taken over since the last GET. Only
        // fall back after an explicit format rejection, never on a timeout.
        if (error.status !== 400 || error.code !== 'invalid_request' || !error.confirmedRejection) throw error;
        session.capabilities.documentDelta = false;
      }
    }
    return patch(session, workspace, revision, changes);
  }
  function matchesBaseOrSent(remote, base, revision, sent) {
    return (remote.revision >= revision && sameWorkspace(remote.workspace, base)) ||
      (!!sent && remote.revision > sent.revision && sameWorkspace(remote.workspace, sent.workspace));
  }
  async function reconcile(session) {
    // Retry only an unchanged, small delta at its ORIGINAL revision. The CAS
    // admits at most one of the attempts. If the server can't confirm the
    // original request, read back the actual state before declaring success.
    const sent = session.sent;
    if (session.capabilities.documentDelta && sent.revision === session.revision &&
        sameWorkspace(sent.workspace, session.latest.workspace)) {
      const changes = compactChanges(session, session.confirmed, workspaceChanges(session.confirmed, sent.workspace, textOf));
      if (changes) {
        try {
          const saved = await patch(session, sent.workspace, sent.revision, changes, true);
          assertActive(session);
          adoptBase(session, saved); session.sent = null;
          session.lastSavedAt = new Date().toISOString(); backup(session); return;
        } catch (error) {
          if (!error.versionRejected && !error.confirmedRejection) throw error;
        }
      }
    }
    // A GET that still sees the base does not prove an aborted PUT cannot commit later.
    // Fence it with a same-base CAS before writing a new snapshot. Retaining the original
    // sent snapshot until that fence is acknowledged makes reload safe at every await.
    for (let attempt = 0; attempt < 3; attempt++) {
      const remote = readEnvelope(await request(session, 'GET')); assertActive(session);
      if (!matchesBaseOrSent(remote, session.confirmed, session.revision, session.sent)) throw conflict();
      if (!sameWorkspace(remote.workspace, session.confirmed) || remote.revision > session.sent.revision) {
        adoptBase(session, remote); session.sent = null;
        session.lastSavedAt = new Date().toISOString(); backup(session); return;
      }
      try {
        const fenced = await writeWorkspace(session, remote.workspace, remote.revision, remote.workspace);
        assertActive(session);
        if (fenced.revision !== remote.revision + 1 || !sameWorkspace(fenced.workspace, remote.workspace)) throw invalidResponse();
        adoptBase(session, fenced); session.sent = null;
        session.lastSavedAt = new Date().toISOString(); backup(session); return;
      } catch (error) {
        if (error.code !== 'revision_conflict') throw error;
        // The original PUT may have won the race. Read again; never overwrite unknown data.
      }
    }
    throw new CloudWorkspaceError('reconciliation_busy', '云端正在更新，修改已保留，稍后重试确认保存结果', { retryable: true });
  }
  function queueSave(session) {
    if (!active(session) || session.error || session.drain || !dirty(session)) return;
    clearTimeout(session.timer);
    session.timer = setTimeout(() => { session.timer = null; if (active(session) && !session.error) startDrain(session).catch(() => {}); }, delay);
  }
  function load(account) {
    reset();
    if (!account?.authenticated || !account.allowed || !['owner', 'member'].includes(account.role) || typeof account.subject !== 'string' || !account.subject.trim() || account.subject.length > 512 || /[\u0000-\u0020\u007f]/.test(account.subject)) {
      return Promise.reject(new CloudWorkspaceError('access_denied', '请先登录有访问权限的账号'));
    }
    const session = {
      epoch, subject: account.subject, account: { authenticated: true, allowed: true, role: account.role, subject: account.subject },
      capabilities: { incremental: false, documentDelta: false, history: false, trash: false }, limits: {}, backupGeneration: 0, backupPending: false, backupTask: Promise.resolve(),
      review: null, resolving: false, copyAttempt: null,
      loaded: false, revision: null, latest: null, confirmed: null, sent: null, rejected: null, sequence: 0,
      loading: null, drain: null, saving: false, timer: null, error: null, controllers: new Set(),
      retryTimer: null, retryAt: 0, retryCount: 0, lastSavedAt: null, backupAvailable: false, backupError: null, invalidDraft: false, recovered: false, recovery: null, recoveryRecord: null,
    };
    current = session;
    session.loading = Promise.resolve().then(async () => {
      assertActive(session); emit(session, 'pending', '正在读取云端工作区');
      try {
        const loaded = readEnvelope(await request(session, 'GET')); assertActive(session);
        session.loaded = true; adoptBase(session, loaded);
        loaded.workspace.documents.forEach(encoding); encoding(loaded.workspace.templates);
        session.latest = { workspace: loaded.workspace, sequence: 0 };
        const draft = await readDraft(session); assertActive(session);
        if (draft) {
          const needsRecovery = !!draft.sent || !sameWorkspace(draft.latest, draft.base);
          if (session.copyAttempt || (needsRecovery && !matchesBaseOrSent(loaded, draft.base, draft.revision, draft.sent))) {
            session.recovery = draft.latest; session.recoveryRecord = draft; session.error = conflict();
          } else if (needsRecovery) {
            session.latest = { workspace: draft.latest, sequence: ++session.sequence };
            session.lastSavedAt = draft.lastSavedAt; session.recovered = true;
            // A pre-refresh PUT may still be running. A CAS write fences it when GET still sees its base.
            if (draft.sent && loaded.revision === draft.sent.revision && sameWorkspace(loaded.workspace, draft.base)) session.sent = clone(draft.sent);
            backup(session); queueSave(session);
          } else backup(session);
        }
        emit(session, session.error ? 'error' : dirty(session) ? 'pending' : 'saved', session.error ? session.error.message : dirty(session) ? '已恢复此账号的未同步草稿，等待保存' : '已读取云端工作区');
        return result(session);
      } catch (error) { return fail(session, error); }
      finally { session.loading = null; }
    });
    return session.loading;
  }
  // Retry only an explicitly rejected incremental edit to a single document.
  // Never merge structural changes, uncertain writes or two edits to one diagram.
  async function mergeOtherDocuments(session, sent) {
    if (!sent.editedId || !onRemoteDocuments || !session.capabilities.incremental || session.latest !== sent) return false;
    const base = session.confirmed;
    const local = workspaceChanges(base, sent.workspace, textOf);
    if (local.documentOrder || local.templates || local.upsertDocuments.length !== 1 || local.upsertDocuments[0].id !== sent.editedId) return false;
    const remote = readEnvelope(await request(session, 'GET'));
    assertActive(session);
    if (session.latest !== sent || remote.revision <= session.revision || !remote.capabilities?.incremental) return false;
    const other = workspaceChanges(base, remote.workspace, textOf);
    if (other.documentOrder || other.templates || other.upsertDocuments.some(item => item.id === sent.editedId)) return false;
    const merged = { ...remote.workspace, currentId: sent.editedId,
      documents: remote.workspace.documents.map(item => item.id === sent.editedId ? local.upsertDocuments[0] : item) };
    try { checkSize(merged); } catch { return false; }
    if (onRemoteDocuments(sent.editedId, clone(other.upsertDocuments)) !== true) return false;
    assertActive(session);
    adoptBase(session, remote);
    session.latest = { workspace: merged, sequence: ++session.sequence };
    session.saving = false; session.sent = null;
    backup(session);
    return true;
  }
  function startDrain(session) {
    assertActive(session);
    clearTimeout(session.timer); session.timer = null;
    if (session.drain) return session.drain;
    if (session.error || session.recovery) return Promise.reject(session.error || conflict());
    session.drain = Promise.resolve().then(async () => {
      try {
        if (session.sent) { emit(session, 'saving', '正在确认上次保存结果'); await reconcile(session); }
        while (true) {
          assertActive(session);
          if (sameWorkspace(session.latest.workspace, session.confirmed)) {
            session.retryCount = 0; stopRetry(session); backup(session); emit(session, 'saved', '已保存到云端'); return result(session);
          }
          const sent = session.latest, revision = session.revision;
          session.sent = { workspace: sent.workspace, revision }; session.saving = true; backup(session);
          emit(session, 'saving', '正在保存到云端');
          let saved; session.rejected = null;
          try { saved = await writeWorkspace(session, sent.workspace, revision); }
          catch (error) {
            // Only this normal save has an explicit non-commit acknowledgement.
            // A rejected reconciliation fence cannot prove the original save failed.
            if (error.versionRejected && await mergeOtherDocuments(session, sent)) continue;
            if (error.confirmedRejection) session.rejected = { error, sequence: sent.sequence, revision };
            throw error;
          }
          assertActive(session);
          if (saved.revision !== revision + 1 || !sameWorkspace(saved.workspace, sent.workspace)) throw invalidResponse();
          adoptBase(session, saved); session.saving = false; session.sent = null;
          session.lastSavedAt = new Date().toISOString(); session.retryCount = 0; stopRetry(session);
          if (session.latest.sequence === sent.sequence) session.latest = { workspace: saved.workspace, sequence: sent.sequence };
          backup(session);
          if (!sameWorkspace(session.latest.workspace, session.confirmed)) continue;
          emit(session, 'saved', '已保存到云端');
          if (sameWorkspace(session.latest.workspace, session.confirmed)) return result(session);
        }
      } catch (error) { session.saving = false; return fail(session, error); }
      finally { session.drain = null; }
    });
    return session.drain;
  }
  function writable() {
    const session = current;
    if (!session?.loaded) throw new CloudWorkspaceError('workspace_not_loaded', '工作区尚未加载，请稍后再保存');
    if (session.recovery || session.error?.code === 'revision_conflict') throw session.error || conflict();
    return session;
  }
  function enqueue(value) {
    return stage(writable(), validateWorkspace(value));
  }
  // Only for edits to one existing diagram. Imports, template changes, adds
  // and removals always go through the complete workspace validator.
  function enqueueDocument(value) {
    const session = writable(), previous = session.latest.workspace;
    const index = previous.documents.findIndex(item => item.id === value?.id);
    if (index < 0) throw new CloudWorkspaceError('workspace_invalid', '当前文件不在工作区中');
    const single = validateWorkspace({version: 1, documents: [value], templates: [], currentId: value.id});
    const documents = previous.documents.slice();
    documents[index] = single.documents[0];
    const workspace = { ...previous, documents, currentId: single.currentId };
    checkSize(workspace);
    return stage(session, workspace, single.currentId);
  }
  function checkSize(workspace) {
    const { documents } = workspace;
    // Count the UTF-8 bytes of the canonical JSON, including commas. The
    // framing already includes both pairs of array brackets.
    let bytes = encoder.encode(JSON.stringify({...workspace, documents: [], templates: []})).byteLength;
    bytes += encoding(workspace.templates).bytes - 2 + documents.length - 1;
    for (const item of documents) bytes += encoding(item).bytes;
    if (bytes > MAX_WORKSPACE_BYTES) throw new CloudWorkspaceError('workspace_too_large', '账号工作区超过 32 MiB，请先导出备份并减少文件或模板');
  }
  function stage(session, workspace, editedId = null) {
    if (sameWorkspace(workspace, session.latest.workspace)) return true;
    session.latest = { workspace, editedId, sequence: ++session.sequence };
    clearTimeout(session.timer); session.timer = null; backup(session);
    if (session.error) { emit(session, 'error', session.error.message); return true; }
    if (!dirty(session)) { emit(session, 'saved', '已保存到云端'); return true; }
    emit(session, session.saving ? 'saving' : 'pending', session.saving ? '正在保存，后续修改已排队' : '修改等待保存到云端');
    queueSave(session); return true;
  }
  async function refresh({ shouldApply = () => true } = {}) {
    const session = current;
    if (!session?.loaded) throw new CloudWorkspaceError('workspace_not_loaded', '工作区尚未加载');
    assertActive(session);
    if (session.error) throw session.error;
    if (dirty(session) || session.saving || session.drain) throw new CloudWorkspaceError('save_in_progress', '请先等待当前修改保存');
    const sequence = session.sequence, revision = session.revision;
    let remote;
    try { remote = readEnvelope(await request(session, 'GET')); assertActive(session); }
    catch (error) { if (error.identityLost) return fail(session, error); throw error; }
    // A refresh may overlap a new edit. Never replace that newer in-memory draft.
    if (!shouldApply() || session.sequence !== sequence || session.revision !== revision || dirty(session) || session.saving || session.drain) throw new CloudWorkspaceError('refresh_superseded', '读取期间有新修改，请保存后再刷新');
    if (remote.revision < revision) throw invalidResponse();
    adoptBase(session, remote);
    session.latest = { workspace: remote.workspace, sequence: ++session.sequence };
    backup(session); emit(session, 'saved', '已读取最新作品'); return result(session);
  }
  async function flush() {
    const session = current;
    if (!session) throw new CloudWorkspaceError('workspace_not_loaded', '工作区尚未加载');
    if (session.loading) await session.loading;
    assertActive(session);
    if (session.error) throw session.error;
    if (!session.loaded) throw new CloudWorkspaceError('workspace_not_loaded', '工作区尚未加载');
    return await startDrain(session);
  }
  async function retry(manual = true) {
    const session = current;
    if (!session) throw new CloudWorkspaceError('workspace_not_loaded', '工作区尚未加载');
    if (session.error && !session.error.retryable) throw session.error;
    if (session.error?.retryAt > Date.now()) throw session.error;
    if (session.error && !session.loaded) return load(session.account);
    stopRetry(session); if (manual) session.retryCount = 0;
    session.error = null; return flush();
  }
  function canDiscardRejected(session) {
    const rejected = session?.rejected;
    return !!rejected && session.loaded && !session.saving && !session.drain && !session.recovery
      && session.error === rejected.error && session.revision === rejected.revision && session.latest.sequence === rejected.sequence;
  }
  function discardRejected() {
    const session = current;
    if (!session?.loaded) throw new CloudWorkspaceError('workspace_not_loaded', '工作区尚未加载');
    if (!canDiscardRejected(session)) throw new CloudWorkspaceError('rejection_not_discardable', '这次保存结果尚不能安全放弃，或失败后已有新修改。请保留并导出草稿');
    clearTimeout(session.timer); stopRetry(session);
    const workspace = session.confirmed;
    session.latest = { workspace, sequence: ++session.sequence };
    session.sent = null; session.rejected = null; session.error = null; session.recovered = false; session.retryCount = 0;
    backup(session); emit(session, 'saved', '未应用的修改已放弃，已恢复上次确认保存的内容');
    return result(session);
  }
  // On reload the confirmed workspace is already remote. Identify local
  // edits against the draft's own original base, never against that remote.
  function conflictChanges() {
    const session = current;
    if (!session?.loaded || !saveState(session).conflict) return null;
    const base = session.recoveryRecord?.base ?? session.confirmed;
    const draft = session.recovery ?? session.latest.workspace;
    const changes = workspaceChanges(base, draft, textOf);
    const removed = new Set(changes.deleteDocumentIds);
    changes.deletedNames = base.documents.filter(item => removed.has(item.id)).map(item => item.name);
    if (changes.templates) {
      const old = new Map(base.templates.map(item => [item.id,item]));
      changes.templateChanges = [];
      for (const item of draft.templates) {
        if (!old.has(item.id) || !sameValue(item,old.get(item.id))) changes.templateChanges.push('修改模板「'+item.name+'」');
        old.delete(item.id);
      }
      for (const item of old.values()) changes.templateChanges.push('删除模板「'+item.name+'」');
    }
    return clone(changes);
  }
  function assertCanResolve(session) {
    if (!session?.loaded) throw new CloudWorkspaceError('workspace_not_loaded', '工作区尚未加载');
    if (session.saving || session.drain || session.resolving) throw new CloudWorkspaceError('save_in_progress', '请等待保存结束');
  }
  function finishResolution(session, remote, copyId = null) {
    assertActive(session);
    clearTimeout(session.timer); stopRetry(session); adoptBase(session, remote);
    session.latest = { workspace: remote.workspace, sequence: ++session.sequence };
    session.sent = null; session.recovery = null; session.recoveryRecord = null; session.error = null; session.recovered = false;
    session.review = null; session.copyAttempt = null; session.rejected = null; session.retryCount = 0;
    if (copyId) session.lastSavedAt = new Date().toISOString();
    backup(session); emit(session, 'saved', copyId ? '已保留云端原件并另存草稿' : '已采用云端版本');
    return Object.assign(result(session), copyId ? {copyId} : {});
  }
  async function previewConflict() {
    const session = current;
    assertCanResolve(session);
    const draft = singleChangedDocument(conflictChanges());
    if (!draft) throw new CloudWorkspaceError('multiple_changes', '请先下载完整空间备份');
    // No view can write a workspace supplied by the caller. A new review,
    // an account reset or a discard invalidates the previous opaque token.
    const token = {};
    session.review = {token};
    let remote;
    try { remote = readEnvelope(await request(session, 'GET')); assertActive(session); }
    catch (error) { if (error.identityLost) return fail(session, error); throw error; }
    if (session.review?.token !== token) throw cancelled();
    if (remote.revision < session.revision) throw invalidResponse();
    const original = remote.workspace.documents.find(item => item.id === draft.id) ?? null;
    const view = {token, draft, original:clone(original), revision:remote.revision};
    try {
      const plan = prepareConflictCopy(remote.workspace, draft, session.copyAttempt);
      session.review = {token, remote, ...plan};
      return {...view, name:plan.attempt.name, exists:plan.exists};
    } catch (error) {
      session.review = null;
      return {...view, blocked:error.message};
    }
  }
  async function saveConflictCopy(token) {
    const session = current;
    assertCanResolve(session);
    const review = session.review;
    if (!review?.remote || token !== review.token || !saveState(session).conflict) {
      throw new CloudWorkspaceError('review_expired', '版本已变化，请重新核对');
    }
    session.resolving = true; session.review = null;
    const {remote, candidate, attempt, exists} = review;
    try {
      if (exists) {
        // The existing copy may itself have been edited since this preview.
        const latest = readEnvelope(await request(session, 'GET')); assertActive(session);
        if (latest.revision !== remote.revision || !sameWorkspace(latest.workspace, remote.workspace)) {
          throw new CloudWorkspaceError('review_expired', '副本所在空间又有修改，请重新核对');
        }
        return finishResolution(session, latest, attempt.id);
      }
      // Persist the exact copy identity before the CAS. If the response is
      // lost, checking the same ID after reload cannot create a second copy.
      session.copyAttempt = attempt;
      backup(session); await awaitBackup(); assertActive(session);
      if (draftStore && !session.backupAvailable) throw new CloudWorkspaceError('recovery_unavailable', '无法写入标签页恢复记录，请先下载草稿');
      const saved = await writeWorkspace(session, candidate, remote.revision, remote.workspace);
      assertActive(session);
      if (saved.revision !== remote.revision + 1 || !sameWorkspace(saved.workspace, candidate)) throw invalidResponse();
      return finishResolution(session, saved, attempt.id);
    } catch (error) {
      if (error.identityLost) return fail(session, error);
      if (error.code === 'revision_conflict') throw new CloudWorkspaceError('review_expired', '预览后云端又有修改，请重新核对后再另存');
      throw error;
    } finally { session.resolving = false; }
  }
  async function discardRecovery() {
    const session = current;
    assertCanResolve(session);
    if (!saveState(session).conflict) return result(session);
    session.review = null; session.resolving = true;
    try {
      const remote = readEnvelope(await request(session, 'GET')); assertActive(session);
      if (remote.revision < session.revision) throw invalidResponse();
      return finishResolution(session, remote);
    } catch (error) { if (error.identityLost) return fail(session, error); throw error; }
    finally { session.resolving = false; }
  }
  return {
    load, conflictChanges, previewConflict, saveConflictCopy, enqueue, enqueueDocument, flush, retry, refresh, reset, discardRecovery, discardRejected, awaitBackup,
    getCapabilities: () => ({ incremental: false, documentDelta: false, history: false, trash: false, ...current?.capabilities }),
    getLimits: () => ({ ...current?.limits }),
    getSnapshot: () => current?.latest ? clone(current.latest.workspace) : null,
    getRevision: () => current?.revision ?? null,
    hasPending: () => dirty(current), getSaveState: () => saveState(),
    getRecovery: () => current?.recovery ? clone(current.recovery) : current?.error?.code === 'revision_conflict' ? clone(current.latest.workspace) : null,
    getError: () => current?.error ? { code: current.error.code, message: current.error.message, retryable: current.error.retryable, status: current.error.status, retryAt: current.error.retryAt, discardable: canDiscardRejected(current) } : null,
  };
}
