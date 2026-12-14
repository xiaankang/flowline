import * as Y from './vendor-yjs.js';
import { applyDiagramDiff, materializeCollabDocument, encodeBase64, decodeBase64 } from './collab-model.js';
import { buildOutlineIndex } from './outline-model.js';
import { withRequestId } from './request-error.js';

const copy = value => value == null ? value : JSON.parse(JSON.stringify(value));
const noop = () => {};
const OPTIONAL_FIELDS = ['parentId', 'groupId', 'locked', 'isGroup', 'waypoints', 'labelOffsetX', 'labelOffsetY', 'autoRoute', 'lineJump'];
const optionalFieldKey = (type, id, key) => JSON.stringify([type, id, key]);
const groupMembershipKey = groupId => optionalFieldKey('groups', groupId, 'membership');
// A branch edit may reposition every sibling in its tree. Undoing only the
// coordinates still owned by this client would mix two incompatible layouts.
// Track the ordered hierarchy per root, independently of labels or style.
function changedMindLayouts(before, after) {
  const changed = new Set();
  if (before.kind !== 'mind' || after.kind !== 'mind') return changed;
  if (before.edges.length === after.edges.length && before.edges.every((edge, i) => {
    const next = after.edges[i];
    return edge.source === next.source && edge.target === next.target && edge.sourceSide === next.sourceSide;
  })) return changed;
  function trees(doc) {
    const { rows, incoming } = buildOutlineIndex(doc), result = new Map();
    let branch;
    for (const { id, depth } of rows) {
      if (!depth) { branch = []; result.set(id, branch); }
      else branch.push([id, depth, incoming.get(id)?.sourceSide]);
    }
    return result;
  }
  const previous = trees(before), current = trees(after);
  for (const root of new Set([...previous.keys(), ...current.keys()])) {
    if (JSON.stringify(previous.get(root) || []) !== JSON.stringify(current.get(root) || []))
      changed.add(optionalFieldKey('mind', root, 'layout'));
  }
  return changed;
}
function changedOptionalFields(base, next) {
  const changed = changedMindLayouts(base, next);
  for (const type of ['nodes', 'edges']) {
    const before = new Map(base[type].map(item => [item.id, item]));
    for (const item of next[type]) {
      const previous = before.get(item.id); if (!previous) continue;
      for (const key of OPTIONAL_FIELDS) if (JSON.stringify(previous[key]) !== JSON.stringify(item[key])) changed.add(optionalFieldKey(type, item.id, key));
    }
  }
  const beforeNodes = new Map(base.nodes.map(node => [node.id, node])), afterNodes = new Map(next.nodes.map(node => [node.id, node]));
  for (const id of new Set([...beforeNodes.keys(), ...afterNodes.keys()])) {
    const before = beforeNodes.get(id)?.groupId, after = afterNodes.get(id)?.groupId;
    if (before !== after) for (const groupId of [before, after]) if (groupId) changed.add(groupMembershipKey(groupId));
  }
  return changed;
}
export class CollabError extends Error {
  constructor(code, message, options = {}) { super(message); this.name = 'CollabError'; this.code = code; Object.assign(this, options); }
}
const cancelled = () => Object.assign(new CollabError('cancelled', '协作请求已取消'), { name: 'AbortError' });
const invalid = () => new CollabError('invalid_response', '协作服务返回的数据无效，当前修改已保留');
const canWrite = room => ['owner', 'editor'].includes(room?.role);
function checkedRoom(room, expectedId) {
  if (!room || room.id !== expectedId || typeof room.name !== 'string' || !['owner', 'editor', 'viewer'].includes(room.role)) throw invalid();
  const generation = room.generation === undefined ? 1 : room.generation;
  if (!Number.isSafeInteger(generation) || generation < 1) throw invalid();
  return { id: room.id, name: room.name, role: room.role, updatedAt: room.updatedAt, generation };
}
function responseError(response, body) {
  const code = body?.error?.code, status = response.status;
  if (status === 409 && code === 'room_generation_changed') return new CollabError(code, '协作图已被移入回收站或恢复，请重新打开。旧页面的未同步修改已保留，可导出副本', { accessLost: true });
  if (status === 410 && code === 'room_deleted') return new CollabError(code, '协作图已移入回收站，未同步修改已保留，可导出副本', { accessLost: true });
  if (status === 409 && code === 'snapshot_conflict') return new CollabError(code, '原图已被其他成员更新，本次修改未应用。请重新预览后重试', { snapshotConflict: body });
  if (status === 409 && code === 'history_conflict') return new CollabError(code, '其他成员已更新协作图，本次撤销已取消', { historyConflict: body });
  if (status === 403 && code === 'read_only') return new CollabError('read_only', '编辑权限已变更为只读。未同步修改仍保留，请导出副本', { readOnly: true });
  if (status === 401 || status === 403 || (status === 409 && code === 'account_changed')) return new CollabError(code || 'access_denied', '登录状态或协作权限已失效，请重新确认账号', { accessLost: true });
  if (status === 404) return new CollabError('room_not_found', '协作图不存在或已被移除', { accessLost: true });
  if (status === 413) return new CollabError('collab_too_large', '协作图或本次修改超过容量限制，未同步修改已保留，请导出副本');
  if (status === 429) {
    const raw = response.headers.get('Retry-After'), parsed = /^\d+$/.test(raw || '') ? Number(raw) : Math.ceil((Date.parse(raw) - Date.now()) / 1000);
    return new CollabError('rate_limited', '同步请求较多，稍后会自动重试', { retryable: true, retryAt: Date.now() + Math.min(86400, Math.max(1, Number.isFinite(parsed) ? parsed : 60)) * 1000 });
  }
  if (status >= 500 || (status === 409 && code === 'sync_busy')) return new CollabError(code || 'server_error', '协作服务暂不可用，修改已保留，正在等待重连', { retryable: true });
  return new CollabError(code || 'sync_failed', '协作同步失败，修改已保留，请导出副本后重新打开');
}

/** A memory-only Yjs provider. An epoch binds every request, draft and undo stack to one room/account. */
export function createCollabClient({ fetchImpl = globalThis.fetch, getAccount = () => null, canApplyRemote = () => true,
  onDocument = noop, onStatus = noop, onPresence = noop, onAccessLost = noop, onRole = noop,
  pollMs = 1000, presenceMs = 3000, timeoutMs = 15000 } = {}) {
  let current = null, epoch = 0;
  const call = (callback, ...args) => { try { callback(...args); } catch { /* View errors must not corrupt acknowledged state. */ } };
  const active = session => current === session && session.epoch === epoch;
  const snapshot = session => materializeCollabDocument(session.ydoc);
  const pending = session => !!session && (!!session.pending.length || !!session.snapshotWrite);
  function assertActive(session) {
    if (!active(session)) throw cancelled();
    if (getAccount()?.subject !== session.subject) {
      const error = new CollabError('account_changed', '账号已切换，协作空间已锁定', { accessLost: true });
      loseAccess(session, error); throw error;
    }
  }
  function emit(session, state, message, error = null) { if (active(session)) { session.status = state; session.message = message; call(onStatus, state, message, error); } }
  function publish(session, remote, reason) { if (active(session)) call(onDocument, snapshot(session), { remote, reason }); }
  function reset() {
    const old = current; current = null; epoch++;
    if (!old) return;
    clearTimeout(old.timer); old.timer = null;
    for (const controller of old.controllers) controller.abort(cancelled());
    old.controllers.clear(); old.pending = []; old.remote = []; old.remoteKeys.clear();
    old.undo?.destroy(); old.ydoc?.destroy();
  }
  function loseAccess(session, error) {
    if (!active(session)) return;
    const draft = session.loaded ? copy(session.snapshotWrite?.next || snapshot(session)) : null, room = copy(session.room), hasPending = pending(session), subject = session.subject;
    reset(); call(onStatus, 'error', error.message, error); call(onAccessLost, error, { diagram: draft, room, hasPending, subject });
  }
  function downgrade(session, room) {
    const wasWriter = canWrite(session.room); session.room = room;
    if (wasWriter && !canWrite(room)) {
      session.undo.clear();
      if (pending(session)) { session.unsyncedDraft = copy(session.snapshotWrite?.next || snapshot(session)); emit(session, 'error', '编辑权限已变更为只读。未同步修改仍保留，请导出副本'); }
    }
    call(onRole, room.role, copy(room));
  }
  async function request(session, method, suffix = '', body) {
    assertActive(session);
    const controller = new AbortController(); session.controllers.add(controller);
    let rejectAbort;
    const aborted = new Promise((_, reject) => { rejectAbort = reject; });
    const onAbort = () => rejectAbort(controller.signal.reason || cancelled());
    controller.signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => controller.abort(new CollabError('network_timeout', '协作连接超时，修改已保留', { retryable: true })), Math.max(1, timeoutMs));
    const work = async () => {
      let response;
      try {
        response = await fetchImpl(`/api/collab/rooms/${encodeURIComponent(session.id)}${suffix}`, {
          method, credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: controller.signal,
          headers: { Accept: 'application/json', 'X-Flowline-Workspace-Owner': session.subject, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
      } catch (error) {
        if (controller.signal.aborted) throw controller.signal.reason || cancelled();
        throw new CollabError('network_error', '网络连接中断，修改已保留，正在等待重连', { retryable: true });
      }
      assertActive(session);
      if (!response || typeof response.json !== 'function') throw invalid();
      if (response.status === 401) throw withRequestId(responseError(response), response);
      let payload; try { payload = await response.json(); } catch { if (response.ok) throw invalid(); }
      assertActive(session);
      if (!response.ok) throw withRequestId(responseError(response, payload), response, payload);
      return payload;
    };
    try { return await Promise.race([work(), aborted]); }
    finally { clearTimeout(timer); controller.signal.removeEventListener('abort', onAbort); session.controllers.delete(controller); }
  }
  function schedule(session, delay = pollMs) {
    if (!active(session) || session.paused || !session.loaded || session.timer !== null) return;
    session.timer = setTimeout(() => { session.timer = null; sync(session).catch(noop); }, Math.max(1, delay));
  }
  function fail(session, error) {
    if (!active(session)) throw cancelled();
    if (error.accessLost) { loseAccess(session, error); throw error; }
    if (error.readOnly) {
      downgrade(session, { ...session.room, role: 'viewer' }); session.error = error;
      emit(session, 'error', error.message, error); schedule(session); throw error;
    }
    session.error = error;
    if (error.retryable) {
      session.failures++; const delay = Math.max(error.retryAt ? error.retryAt - Date.now() : 0, Math.min(30000, 1000 * 2 ** Math.min(session.failures - 1, 5)));
      session.retryAt = Date.now() + delay; emit(session, 'reconnecting', error.message, error); schedule(session, delay);
    } else emit(session, 'error', error.message, error);
    throw error;
  }
  function protectHistory(session, touched, labels, destructiveLabels = new Set(), optionalFields = new Set()) {
    for (const item of [...session.undo.undoStack, ...session.undo.redoStack]) {
      if ([...(item.meta.get('structure') || [])].some(id => touched.has(id)) || [...(item.meta.get('restoreLabels') || [])].some(id => labels.has(id)) || [...(item.meta.get('sensitiveLabels') || [])].some(id => destructiveLabels.has(id)) || [...(item.meta.get('optionalFields') || [])].some(key => optionalFields.has(key))) item.meta.set('protected', true);
    }
  }
  function noteRemoteTransaction(session, transaction) {
    if (transaction.origin !== session.remoteOrigin) return;
    const roots = new Map([['nodes', session.ydoc.getMap('nodes')], ['edges', session.ydoc.getMap('edges')]]), touched = new Set(), labels = new Set(), destructiveLabels = new Set(), optionalFields = new Set();
    const touch = (type, id, label, entity, destructive = false) => {
      touched.add(`${type}:${id}`); if (label) labels.add(`${type}:${id}`); if (destructive) destructiveLabels.add(`${type}:${id}`);
      if (type === 'edges' && entity instanceof Y.Map) for (const endpoint of ['source', 'target']) if (typeof entity.get(endpoint) === 'string') touched.add(`nodes:${entity.get(endpoint)}`);
      // A peer's new/edited member depends on its containers. Undo must not
      // remove a group underneath that member and silently strip membership.
      if (type === 'nodes' && entity instanceof Y.Map) {
        const seen = new Set(); let parent = entity.get('parentId');
        while (typeof parent === 'string' && !seen.has(parent)) {
          seen.add(parent); touched.add(`nodes:${parent}`); parent = roots.get('nodes').get(parent)?.get('parentId');
        }
      }
    };
    // Materialized before/after JSON misses remote edits that were reverted
    // before polling. Yjs still changes the underlying field/character identity.
    // Observe actual changed types before deciding whether undo is safe.
    for (const [changed, keys] of transaction.changed) {
      for (const [type, root] of roots) {
        if (changed === root) { for (const id of keys) if (typeof id === 'string') { touch(type, id, true, root.get(id), true); for (const key of OPTIONAL_FIELDS) optionalFields.add(optionalFieldKey(type, id, key)); if(type==='nodes'){const groupId=root.get(id)?.get('groupId');if(groupId)optionalFields.add(groupMembershipKey(groupId));} } continue; }
        const text = changed instanceof Y.Text && changed._item?.parentSub === 'label';
        const entity = text ? changed._item.parent : changed;
        const deletedText = text && (transaction.changedParentTypes.get(changed) || []).some(event => event.target === changed && event.delta?.some(part => part.delete > 0));
        if (entity instanceof Y.Map && entity._item?.parent === root) {
          touch(type, entity._item.parentSub, text || keys.has('label'), entity, deletedText || (!text && keys.has('label')));
          if (!text) for (const key of keys) if (OPTIONAL_FIELDS.includes(key)) optionalFields.add(optionalFieldKey(type, entity._item.parentSub, key));
          if (!text && type === 'nodes' && keys.has('groupId')) {
            const previous = (transaction.changedParentTypes.get(entity) || []).find(event => event.target === entity)?.changes.keys.get('groupId')?.oldValue;
            for(const groupId of [previous,entity.get('groupId')])if(typeof groupId==='string')optionalFields.add(groupMembershipKey(groupId));
          }
        }
      }
    }
    protectHistory(session, touched, labels, destructiveLabels, optionalFields);
  }
  function sensitiveLabels(base, next, allChanges = false) {
    const result = new Set();
    for (const type of ['nodes', 'edges']) {
      const previous = new Map(base[type].map(item => [item.id, item]));
      for (const item of next[type]) {
        const before = previous.get(item.id)?.label, after = item.label;
        if (before === undefined || before === after) continue;
        let start = 0, end = 0;
        while (start < before.length && start < after.length && before[start] === after[start]) start++;
        while (end < before.length - start && end < after.length - start && before[before.length - end - 1] === after[after.length - end - 1]) end++;
        // Pure insertions can be undone by their own character IDs. Replacements
        // resurrect removed characters and therefore require peer-write protection.
        if (allChanges || before.length > start + end) result.add(`${type}:${item.id}`);
      }
    }
    return result;
  }
  function noteRemoteStructure(session, before, after) {
    const touched = new Set(), labels = new Set(), dependencies = changedMindLayouts(before, after);
    for (const type of ['nodes', 'edges']) {
      const previous = new Map(before[type].map(item => [item.id, item])), next = new Map(after[type].map(item => [item.id, item]));
      for (const id of new Set([...previous.keys(), ...next.keys()])) if (JSON.stringify(previous.get(id)) !== JSON.stringify(next.get(id))) {
        touched.add(`${type}:${id}`);
        if (previous.get(id)?.label !== next.get(id)?.label) labels.add(`${type}:${id}`);
        if (type === 'edges') for (const edge of [previous.get(id), next.get(id)]) if (edge) { touched.add(`nodes:${edge.source}`); touched.add(`nodes:${edge.target}`); }
        if (type === 'nodes') for (const [item, map] of [[previous.get(id), previous], [next.get(id), next]]) {
          const seen = new Set(); let parent = item?.parentId;
          while (parent && !seen.has(parent)) { seen.add(parent); touched.add(`nodes:${parent}`); parent = map.get(parent)?.parentId; }
        }
        if(type==='nodes'&&previous.get(id)?.groupId!==next.get(id)?.groupId)for(const groupId of [previous.get(id)?.groupId,next.get(id)?.groupId])if(groupId)dependencies.add(groupMembershipKey(groupId));
      }
    }
    protectHistory(session, touched, new Set(), new Set(), dependencies);
  }
  function drainRemote({ force = false } = {}) {
    const session = current;
    if (!session?.loaded || session.paused || !session.remote.length || session.unsyncedDraft || (!force && !canApplyRemote())) return false;
    assertActive(session);
    const updates = session.remote, before = snapshot(session);
    // Validate on a disposable copy before updating the live document; a bad
    // peer/server response must not poison the retained local draft.
    const candidate = new Y.Doc();
    try { Y.applyUpdate(candidate, Y.encodeStateAsUpdate(session.ydoc)); updates.forEach(bytes => Y.applyUpdate(candidate, bytes)); materializeCollabDocument(candidate); }
    finally { candidate.destroy(); }
    session.remote = []; session.remoteKeys.clear();
    session.ydoc.transact(() => updates.forEach(bytes => Y.applyUpdate(session.ydoc, bytes, session.remoteOrigin)), session.remoteOrigin);
    const after = snapshot(session); noteRemoteStructure(session, before, after);
    if (JSON.stringify(before) !== JSON.stringify(after)) publish(session, true, 'remote');
    return true;
  }
  function validateIncoming(session, bytes) {
    const candidate = new Y.Doc();
    try {
      Y.applyUpdate(candidate, Y.encodeStateAsUpdate(session.ydoc));
      session.remote.forEach(update => Y.applyUpdate(candidate, update));
      Y.applyUpdate(candidate, bytes);
      const value = materializeCollabDocument(candidate), before = snapshot(session);
      if (value.id !== before.id || value.kind !== before.kind) throw invalid();
    } finally { candidate.destroy(); }
  }
  function installUndo(session) {
    const meta = session.ydoc.getMap('meta'), nodes = session.ydoc.getMap('nodes'), edges = session.ydoc.getMap('edges');
    session.undo = new Y.UndoManager([meta, nodes, edges], {
      trackedOrigins: new Set([session.localOrigin, session.snapshotOrigin]), captureTimeout: 0,
      deleteFilter(item) {
        const parent = item.parent;
        // Yjs restores an old map value before deleting the local insertion.
        // Concurrent remote writes can prevent that restoration. Deleting the
        // still-current item would then remove a required graph field entirely.
        // Protect only metadata/entity fields, not root entities or Y.Text.
        const required = parent === meta || (parent instanceof Y.Map && (parent._item?.parent === nodes || parent._item?.parent === edges));
        if (required && !OPTIONAL_FIELDS.includes(item.parentSub) && parent._map.get(item.parentSub) === item) {
          session.historyBlocked?.push(item); return false;
        }
        return true;
      },
    });
    session.ydoc.on('afterTransaction', transaction => noteRemoteTransaction(session, transaction));
    session.undo.on('stack-item-added', () => {
      for (const stack of [session.undo.undoStack, session.undo.redoStack]) if (stack.length > 80) stack.splice(0, stack.length - 80);
    });
    session.ydoc.on('update', (bytes, origin) => {
      if (!active(session) || (origin !== session.localOrigin && origin !== session.undo)) return;
      session.pending.push({ bytes, sequence: ++session.sequence }); emit(session, 'pending', '有修改等待同步'); schedule(session, 100);
    });
  }
  function assertGeneration(session, room) {
    if (session.room && room.generation !== session.room.generation) throw new CollabError('room_generation_changed', '协作图已被移入回收站或恢复，请重新打开。旧页面的未同步修改已保留，可导出副本', { accessLost: true });
  }
  function cancelConflictingHistory(session, data) {
    if (!session.historyGuard) throw invalid();
    const room = checkedRoom(data.room, session.id); assertGeneration(session, room);
    const fresh = new Y.Doc();
    try {
      if (!Number.isSafeInteger(data.revision) || data.revision < session.revision) throw invalid();
      Y.applyUpdate(fresh, decodeBase64(data.state));
      const next = materializeCollabDocument(fresh), before = snapshot(session);
      if (next.id !== session.id || next.kind !== before.kind) throw invalid();
    } catch (error) { fresh.destroy(); throw error; }
    // Prior edits were flushed before history began, and editing is locked
    // until acknowledgement. Only the rejected undo is being discarded here.
    session.undo.destroy(); session.ydoc.destroy(); session.ydoc = fresh;
    session.pending = []; session.remote = []; session.remoteKeys.clear();
    session.historyGuard = null; session.historyBusy = false; session.revision = data.revision;
    session.error = null; session.failures = 0; session.retryAt = 0;
    installUndo(session); downgrade(session, room); publish(session, true, 'history-conflict');
    emit(session, 'synced', '已取消本次撤销，保留其他成员的修改；撤销历史已重置');
    return { room: copy(room), diagram: snapshot(session) };
  }
  async function sync(session) {
    assertActive(session);
    if (session.flight) return session.flight;
    if (session.paused) return { room: copy(session.room), diagram: snapshot(session) };
    if (session.error && !session.error.retryable && !session.error.readOnly) throw session.error;
    if (session.retryAt > Date.now()) { schedule(session, session.retryAt - Date.now()); throw session.error; }
    clearTimeout(session.timer); session.timer = null;
    session.flight = Promise.resolve().then(async () => {
      try {
        drainRemote();
        const snapshotWrite = canWrite(session.room) && !session.unsyncedDraft ? session.snapshotWrite : null;
        const sending = canWrite(session.room) && !session.unsyncedDraft ? [...session.pending] : [], last = sending.at(-1)?.sequence || 0;
        const body = { stateVector: encodeBase64(Y.encodeStateVector(session.ydoc)), clientId: session.clientId, generation: session.room.generation };
        if (sending.length || snapshotWrite) {
          const bytes = snapshotWrite ? snapshotWrite.bytes : Y.mergeUpdates(sending.map(item => item.bytes));
          if (bytes.byteLength > 262144) throw new CollabError('collab_too_large', '本次修改超过同步容量限制，未同步修改已保留，请导出副本');
          body.update = encodeBase64(bytes); emit(session, 'syncing', '正在同步协作修改…');
          if (session.historyGuard) body.historyRevision = session.historyGuard.revision;
          if (snapshotWrite) body.snapshotRevision = snapshotWrite.revision;
        }
        if (Date.now() - session.presenceAt >= presenceMs) body.presence = { selection: [...session.selection] };
        const data = await request(session, 'POST', '/sync', body);
        assertActive(session);
        const room = checkedRoom(data.room, session.id); assertGeneration(session, room);
        if (!Number.isSafeInteger(data.revision) || data.revision < session.revision || !Array.isArray(data.peers)) throw invalid();
        const bytes = decodeBase64(data.update);
        validateIncoming(session, bytes);
        if (room.role !== session.room.role) downgrade(session, room); else session.room = room;
        // A successful write acknowledgement belongs only to the captured batch.
        if (last) session.pending = session.pending.filter(item => item.sequence > last);
        if (session.historyGuard && last >= session.historyGuard.sequence) { session.historyGuard = null; session.historyBusy = false; }
        if (snapshotWrite) {
          // The proposal becomes visible and undoable only after its exact
          // revision write is acknowledged. Lost replies retry the same bytes.
          Y.applyUpdate(session.ydoc, snapshotWrite.bytes, session.snapshotOrigin);
          const item = session.undo.undoStack.at(-1);
          if (item) {
            item.meta.set('structure', new Set([...snapshotWrite.changes.added, ...snapshotWrite.changes.removed]));
            item.meta.set('sensitiveLabels', snapshotWrite.sensitiveLabels);
            item.meta.set('optionalFields', snapshotWrite.optionalFields);
            if (snapshotWrite.versionRestore) {
              item.meta.set('versionRestore', true); item.meta.set('restoreLabels', snapshotWrite.restoreLabels);
            }
          }
          session.undo.stopCapturing(); snapshotWrite.accepted = true; session.snapshotWrite = null;
        }
        if (!pending(session)) session.unsyncedDraft = null;
        session.revision = data.revision; session.error = null; session.failures = 0; session.retryAt = 0;
        if (body.presence) session.presenceAt = Date.now();
        if (!session.remoteKeys.has(data.update)) {
          session.remoteKeys.clear(); session.remoteKeys.add(data.update);
          session.remote = [Y.mergeUpdates([...session.remote, bytes])];
        }
        const peers = data.peers.filter(peer => peer && typeof peer.clientId === 'string' && typeof peer.name === 'string' && Array.isArray(peer.selection)).map(peer => ({ clientId: peer.clientId, name: peer.name, subject: typeof peer.subject === 'string' ? peer.subject : '', selection: peer.selection.filter(id => typeof id === 'string').slice(0, 50), seenAt: peer.seenAt }));
        session.peers = peers; call(onPresence, copy(peers));
        drainRemote({ force: !!snapshotWrite });
        if (snapshotWrite) publish(session, false, 'snapshot-applied');
        const writablePending = canWrite(room) && !session.unsyncedDraft;
        emit(session, pending(session) ? writablePending ? 'pending' : 'error' : 'synced', pending(session) ? writablePending ? '有修改等待同步' : '权限变更前的未同步修改已保留，请导出副本' : '协作内容已同步');
        assertActive(session);
        return { room: copy(session.room), diagram: snapshot(session) };
      } catch (error) {
        if (active(session) && error.snapshotConflict && session.snapshotWrite) {
          try {
            const data = error.snapshotConflict, room = checkedRoom(data.room, session.id), bytes = decodeBase64(data.state);
            assertGeneration(session, room);
            if (!Number.isSafeInteger(data.revision) || data.revision < session.revision) throw invalid();
            validateIncoming(session, bytes);
            session.snapshotWrite.conflict = error; session.snapshotWrite = null;
            session.revision = data.revision; session.error = null; session.failures = 0; session.retryAt = 0;
            session.remote = [bytes]; session.remoteKeys.clear(); downgrade(session, room);
            drainRemote({ force: true }); publish(session, true, 'snapshot-conflict'); emit(session, 'synced', error.message);
            return { room: copy(room), diagram: snapshot(session) };
          } catch (invalidError) { return fail(session, invalidError); }
        }
        if (active(session) && error.historyConflict && session.historyGuard) {
          try { return cancelConflictingHistory(session, error.historyConflict); } catch (invalidError) { return fail(session, invalidError); }
        }
        return fail(session, error);
      }
      finally { session.flight = null; if (active(session) && (!session.error || session.error.retryable || session.error.readOnly)) schedule(session, session.retryAt > Date.now() ? session.retryAt - Date.now() : pending(session) && canWrite(session.room) && !session.unsyncedDraft ? 100 : pollMs); }
    });
    return session.flight;
  }
  async function load(roomId) {
    reset(); const account = getAccount();
    if (!account?.authenticated || !account.allowed || typeof account.subject !== 'string' || !account.subject || typeof roomId !== 'string' || !roomId || roomId.length > 128) throw new CollabError('access_denied', '请先登录有权限的账号');
    const session = { epoch, id: roomId, subject: account.subject, room: null, loaded: false, ydoc: new Y.Doc(), localOrigin: {}, remoteOrigin: {}, snapshotOrigin: {}, undo: null,
      pending: [], remote: [], remoteKeys: new Set(), sequence: 0, selection: [], peers: [], presenceAt: 0, clientId: crypto.randomUUID(), revision: 0,
      flight: null, timer: null, controllers: new Set(), paused: false, error: null, failures: 0, retryAt: 0, unsyncedDraft: null, historyBusy: false, historyGuard: null, snapshotBusy: false, snapshotWrite: null };
    current = session; emit(session, 'loading', '正在读取协作图…');
    try {
      const data = await request(session, 'GET'); assertActive(session);
      session.room = checkedRoom(data.room, roomId);
      if (!Number.isSafeInteger(data.revision) || data.revision < 0) throw invalid();
      Y.applyUpdate(session.ydoc, decodeBase64(data.state), session.remoteOrigin);
      const diagram = snapshot(session); if (diagram.id !== roomId) throw invalid();
      session.revision = data.revision;
      installUndo(session);
      session.loaded = true; call(onRole, session.room.role, copy(session.room)); publish(session, false, 'load'); emit(session, 'synced', '协作图已载入'); schedule(session);
      return { room: copy(session.room), diagram };
    } catch (error) { return fail(session, error); }
  }
  function writable() {
    const session = current; if (!session?.loaded) throw new CollabError('not_loaded', '请先打开协作图');
    try { assertActive(session); } catch (error) { if (error.accessLost) loseAccess(session, error); throw error; }
    if (!canWrite(session.room) || session.unsyncedDraft) throw new CollabError('read_only', session.unsyncedDraft ? '权限变更前的草稿已保留，请导出后重新打开协作图' : '当前为只读权限，不能修改协作图');
    if (session.snapshotBusy || session.snapshotWrite) throw new CollabError('snapshot_busy', '正在确认修改，请等待同步结果');
    if (session.historyBusy) throw new CollabError('history_busy', '正在确认撤销或重做，请等待同步完成');
    return session;
  }
  function commit(base, next) {
    const session = writable();
    const changes = applyDiagramDiff(session.ydoc, base, next, session.localOrigin);
    if (changes.changed) {
      const item = session.undo.undoStack.at(-1);
      if (item) { item.meta.set('structure', new Set([...changes.added, ...changes.removed])); item.meta.set('sensitiveLabels', sensitiveLabels(base, next)); item.meta.set('optionalFields', changedOptionalFields(base, next)); }
      session.undo.stopCapturing(); publish(session, false, 'commit');
    }
    drainRemote(); return snapshot(session);
  }
  async function prepareVersionRestore() {
    const session = current;
    if (!session?.loaded) throw new CollabError('not_loaded', '请先打开协作图');
    assertActive(session);
    if (session.paused) throw new CollabError('paused', '请恢复协作连接后查看版本预览');
    if (session.historyBusy || session.snapshotBusy || session.snapshotWrite) throw new CollabError('history_busy', '请等待当前修改确认后查看版本预览');
    await flush(); await sync(session); assertActive(session); drainRemote({ force: true });
    return { diagram: snapshot(session), revision: session.revision, generation: session.room.generation };
  }
  async function restoreVersion(base, historical, preview) {
    if (!preview || !Number.isSafeInteger(preview.revision) || preview.revision < 0 || !Number.isSafeInteger(preview.generation) || preview.generation < 1) throw new CollabError('invalid_preview', '请重新打开版本预览后再恢复');
    return applySnapshot(copy(base), copy(historical), { versionRestore: true, revision: preview.revision, generation: preview.generation });
  }
  async function applySnapshot(base, next, options = {}) {
    const session = writable(), restoring = !!options.versionRestore;
    if (session.paused) throw new CollabError('paused', restoring ? '请恢复协作连接后恢复版本' : '请恢复协作连接后重试本次修改');
    session.snapshotBusy = true; emit(session, 'syncing', restoring ? '正在核对当前版本并保存恢复修改…' : '正在核对原图并保存本次修改…');
    try {
      await flush(); await sync(session); assertActive(session); drainRemote({ force: true });
      if (!canWrite(session.room) || session.unsyncedDraft) throw new CollabError('read_only', restoring ? '当前为只读权限，版本未恢复' : '当前为只读权限，本次修改未应用');
      if ((restoring && (options.revision !== session.revision || options.generation !== session.room.generation)) || JSON.stringify(snapshot(session)) !== JSON.stringify(base)) throw new CollabError('stale_snapshot', restoring ? '预览后协作图已更新，本次恢复未应用。请重新预览后重试' : '原图已被其他成员更新，本次修改未应用。请重试');
      const candidate = new Y.Doc();
      let bytes, changes;
      try {
        Y.applyUpdate(candidate, Y.encodeStateAsUpdate(session.ydoc));
        const vector = Y.encodeStateVector(candidate);
        changes = applyDiagramDiff(candidate, base, next, session.localOrigin);
        bytes = Y.encodeStateAsUpdate(candidate, vector);
      } finally { candidate.destroy(); }
      if (!changes.changed) return snapshot(session);
      const operation = { bytes, changes, next: copy(next), revision: session.revision, accepted: false, conflict: null, versionRestore: restoring, sensitiveLabels: sensitiveLabels(base, next), restoreLabels: restoring ? sensitiveLabels(base, next, true) : new Set(), optionalFields: changedOptionalFields(base, next) };
      session.snapshotWrite = operation;
      await flush(); assertActive(session);
      if (operation.conflict) throw operation.conflict;
      if (!operation.accepted) throw invalid();
      return snapshot(session);
    } finally {
      if (active(session)) { session.snapshotBusy = false; emit(session, session.status, session.message, session.error); }
    }
  }
  function history(direction) {
    const session = writable(); drainRemote();
    const stack = direction === 'undo' ? session.undo.undoStack : session.undo.redoStack;
    let skipped = false;
    while (stack.at(-1)?.meta.get('protected')) {
      const protectedItem = stack.pop(); skipped = true;
      if (protectedItem.meta.get('versionRestore')) { emit(session, 'synced', '已跳过包含同伴后续修改的恢复，未撤销更早的操作'); return null; }
      if (protectedItem.meta.get('optionalFields')?.size) { emit(session, 'synced', '已跳过包含同伴后续修改的操作，未撤销更早的操作'); return null; }
    }
    if (skipped) emit(session, 'pending', '已跳过包含同伴后续修改的操作，避免撤销他人内容');
    if (!stack.length) return null;
    // Optional geometry can legitimately disappear on undo, but only after
    // checking remote writes and committing against that same revision.
    if (stack.at(-1).meta.get('structure')?.size || stack.at(-1).meta.get('versionRestore') || stack.at(-1).meta.get('sensitiveLabels')?.size || stack.at(-1).meta.get('optionalFields')?.size) return guardedHistory(session, direction, stack.at(-1));
    return applyHistory(session, direction);
  }
  function applyHistory(session, direction) {
    const stack = direction === 'undo' ? session.undo.undoStack : session.undo.redoStack;
    // UndoManager otherwise keeps popping older entries when this item is a
    // no-op (including a blocked map deletion). Those entries have not passed
    // our peer-edit / structural-CAS checks, so execute exactly one item here.
    const earlier = stack.splice(0, stack.length - 1);
    session.historyBlocked = [];
    let performed;
    try { performed = session.undo[direction](); }
    finally { stack.unshift(...earlier); }
    const metadata = performed?.meta.get('structure'), versionRestore = performed?.meta.get('versionRestore'), labels = performed?.meta.get('sensitiveLabels'), restoreLabels = performed?.meta.get('restoreLabels');
    const other = direction === 'undo' ? session.undo.redoStack : session.undo.undoStack;
    if (other.length && metadata) other.at(-1).meta.set('structure', metadata);
    if (other.length && versionRestore) { other.at(-1).meta.set('versionRestore', true); other.at(-1).meta.set('restoreLabels', restoreLabels); }
    if (other.length && labels) other.at(-1).meta.set('sensitiveLabels', labels);
    if (other.length && performed?.meta.get('optionalFields')) other.at(-1).meta.set('optionalFields', performed.meta.get('optionalFields'));
    // Children of an intentionally removed entity may also hit the filter;
    // the parent deletion is valid and must not be reported as a conflict.
    const blocked = session.historyBlocked.some(item => !item.parent._item?.deleted && item.parent._map.get(item.parentSub) === item);
    session.historyBlocked = null;
    publish(session, false, direction);
    if (blocked) emit(session, pending(session) ? 'pending' : 'synced', '已保留存在协作冲突的字段，仅撤销或重做仍安全的修改');
    return snapshot(session);
  }
  async function guardedHistory(session, direction, item) {
    if (session.paused) throw new CollabError('paused', '请恢复协作连接后撤销或重做图形结构');
    session.historyBusy = true; emit(session, 'syncing', '正在确认撤销或重做，不会覆盖其他成员的修改…');
    try {
      await flush(); await sync(session); assertActive(session); drainRemote();
      const stack = direction === 'undo' ? session.undo.undoStack : session.undo.redoStack;
      if (!canWrite(session.room) || session.unsyncedDraft) throw new CollabError('read_only', '当前为只读权限，不能修改协作图');
      if (session.remote.length) throw new CollabError('history_busy', '请结束当前编辑后，再撤销或重做图形结构');
      if (stack.at(-1) !== item || item.meta.get('protected')) {
        if (stack.at(-1) === item) stack.pop();
        emit(session, 'synced', '已跳过包含同伴后续修改的操作，避免撤销他人内容'); return null;
      }
      session.historyGuard = { revision: session.revision, sequence: session.sequence + 1 };
      applyHistory(session, direction);
      if (session.sequence < session.historyGuard.sequence) session.historyGuard = null;
      await flush(); return snapshot(session);
    } finally {
      if (active(session) && !session.historyGuard) {
        session.historyBusy = false; emit(session, session.status, session.message, session.error);
      }
    }
  }
  async function flush() {
    const session = current; if (!session?.loaded) throw new CollabError('not_loaded', '请先打开协作图');
    // A heartbeat or previous batch may finish after a pause, downgrade or
    // room change. Recheck before draining each batch, without dropping it.
    for (;;) {
      assertActive(session);
      if (pending(session)) {
        if (!canWrite(session.room) || session.unsyncedDraft) throw new CollabError('read_only', '权限变更前的未同步修改不能上传，请导出副本');
        if (session.paused) throw new CollabError('paused', '协作同步已暂停，请恢复连接后保存');
      } else if (!session.flight) break;
      await (session.flight || sync(session));
    }
    drainRemote(); return { room: copy(session.room), diagram: snapshot(session) };
  }
  function retry() {
    const session = current; if (!session?.loaded) return Promise.reject(new CollabError('not_loaded', '请重新打开协作图'));
    if (session.retryAt > Date.now()) return Promise.reject(session.error);
    if (session.error && !session.error.retryable) return Promise.reject(session.error);
    session.error = null; session.retryAt = 0; return sync(session).then(() => { assertActive(session); return flush(); });
  }
  function pause() { const session = current; if (!session) return; session.paused = true; clearTimeout(session.timer); session.timer = null; emit(session, 'paused', '协作同步已暂停'); }
  function resume() { const session = current; if (!session?.loaded) return; session.paused = false; schedule(session, 1); }
  return { load, commit, applySnapshot, prepareVersionRestore, restoreVersion, getRevision: () => current?.loaded ? current.revision : null, undo: () => history('undo'), redo: () => history('redo'),
    canUndo: () => !!current?.loaded && canWrite(current.room) && !current.unsyncedDraft && !current.historyBusy && !current.snapshotBusy && !current.snapshotWrite && current.undo.undoStack.length > 0,
    canRedo: () => !!current?.loaded && canWrite(current.room) && !current.unsyncedDraft && !current.historyBusy && !current.snapshotBusy && !current.snapshotWrite && current.undo.redoStack.length > 0,
    isHistoryBusy: () => !!current?.historyBusy,
    isSnapshotBusy: () => !!current && (!!current.snapshotBusy || !!current.snapshotWrite),
    getPendingSnapshot: () => current?.snapshotWrite ? copy(current.snapshotWrite.next) : null,
    flush, retry, drainRemote, reset, pause, resume,
    getDoc: () => current?.loaded ? copy(current.unsyncedDraft || snapshot(current)) : null,
    getRoom: () => current?.loaded ? copy(current.room) : null,
    getError: () => current?.error ? { code: current.error.code, message: current.error.message, retryable: !!current.error.retryable, retryAt: current.retryAt } : null,
    hasPending: () => pending(current),
    setPresence({ selection = [] } = {}) { if (current) current.selection = [...new Set(selection.filter(id => typeof id === 'string'))].slice(0, 50); },
  };
}
