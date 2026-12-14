const PREFIX = 'flowline.cloud-draft.v1:';
const invalidDraft = () => new Error('本标签页恢复草稿格式无效，原数据已保留，请先导出当前修改');

/**
 * Account-bound recovery for refreshes in this tab, not a durable backup after
 * closing it. Call only after identity/permission verification. CloudWorkspace
 * owns record validation and reconciliation; this adapter never reads other
 * accounts, touches browser-local workspaces, or hides storage failures.
 */
export function createCloudDraftStore({ getStorage = () => globalThis.sessionStorage } = {}) {
  function key(subject) {
    if (typeof subject !== 'string' || !subject.trim() || subject.length > 512 || /[\u0000-\u0020\u007f]/.test(subject)) {
      throw new TypeError('恢复草稿需要有效的账号标识');
    }
    return PREFIX + encodeURIComponent(subject);
  }
  function storage() {
    const value = getStorage();
    if (!value || typeof value.getItem !== 'function' || typeof value.setItem !== 'function' || typeof value.removeItem !== 'function') {
      throw new Error('当前浏览器不支持标签页恢复草稿，请先导出备份');
    }
    return value;
  }
  return {
    read(subject) {
      const name = key(subject), raw = storage().getItem(name);
      if (raw === null) return null;
      // Parse failures must remain visible and leave the source untouched.
      const envelope = JSON.parse(raw);
      if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope) || envelope.version !== 1 || envelope.subject !== subject || !Object.hasOwn(envelope, 'record')) {
        throw invalidDraft();
      }
      return envelope.record;
    },
    write(subject, record) {
      const name = key(subject);
      const serialized = JSON.stringify({ version: 1, subject, record });
      if (!Object.hasOwn(JSON.parse(serialized), 'record')) throw invalidDraft();
      storage().setItem(name, serialized);
      return true;
    },
    remove(subject) {
      const name = key(subject);
      storage().removeItem(name);
      return true;
    },
  };
}

const POINTER_PREFIX = 'flowline.draft-writer.v3:';
const OLD_POINTER = 'flowline.draft-writer.v2';
const RETENTION_MS = 30 * 86400000;
const validSlot = value => typeof value === 'string' && /^[a-zA-Z0-9-]{1,80}$/.test(value);
function subjectKey(subject) {
  if (typeof subject !== 'string' || !subject.trim() || subject.length > 512 || /[\u0000-\u0020\u007f]/.test(subject)) throw new TypeError('恢复草稿需要有效的账号标识');
  return encodeURIComponent(subject);
}

/** Intern unchanged documents across base/latest/sent instead of storing three
 * complete large workspaces. This is a storage encoding, not a workspace DTO. */
export function packDraftRecord(record, serialize = JSON.stringify) {
  if (!record || !record.base || !record.latest || !Array.isArray(record.base.documents) || !Array.isArray(record.latest.documents)) return { format: 'plain', value: record };
  const payloads = [], positions = new Map();
  const intern = value => {
    const text = serialize(value);
    if (typeof text !== 'string') throw invalidDraft();
    if (!positions.has(text)) { positions.set(text, payloads.length); payloads.push(text); }
    return positions.get(text);
  };
  const packWorkspace = workspace => ({ ...workspace, documents: workspace.documents.map(intern), templates: intern(workspace.templates) });
  return { format: 'workspace-pool-v1', payloads, value: { ...record, base: packWorkspace(record.base), latest: packWorkspace(record.latest), ...(record.sent ? { sent: { ...record.sent, workspace: packWorkspace(record.sent.workspace) } } : {}) } };
}

export function unpackDraftRecord(packed) {
  if (packed?.format === 'plain') return structuredClone(packed.value);
  if (packed?.format !== 'workspace-pool-v1' || !Array.isArray(packed.payloads) || !packed.value) throw invalidDraft();
  const unpack = reference => {
    if (!Number.isSafeInteger(reference) || reference < 0 || reference >= packed.payloads.length || typeof packed.payloads[reference] !== 'string') throw invalidDraft();
    return JSON.parse(packed.payloads[reference]);
  };
  const unpackWorkspace = workspace => {
    if (!workspace || !Array.isArray(workspace.documents)) throw invalidDraft();
    return { ...workspace, documents: workspace.documents.map(unpack), templates: unpack(workspace.templates) };
  };
  const record = structuredClone(packed.value);
  return { ...record, base: unpackWorkspace(record.base), latest: unpackWorkspace(record.latest), ...(record.sent ? { sent: { ...record.sent, workspace: unpackWorkspace(record.sent.workspace) } } : {}) };
}

/** Small transactional adapter, separately injectable for failure/race tests. */
export function createIndexedDraftBackend(indexedDB, keyRange = globalThis.IDBKeyRange) {
  let connection;
  function database() {
    if (!connection) connection = new Promise((resolve, reject) => {
      let rejected = false;
      const request = indexedDB.open('flowline-recovery-v2', 2);
      request.onupgradeneeded = () => {
        const store = request.result.objectStoreNames.contains('drafts') ? request.transaction.objectStore('drafts') : request.result.createObjectStore('drafts', { keyPath: 'id' });
        if (!store.indexNames.contains('subject_updated')) store.createIndex('subject_updated', ['subject', 'updatedAt']);
      };
      const fail = error => { rejected = true; connection = null; reject(error); };
      request.onerror = () => fail(request.error || new Error('恢复草稿数据库暂不可用'));
      request.onblocked = () => fail(new Error('恢复草稿数据库被旧页面占用，请关闭旧页面后重试'));
      request.onsuccess = () => {
        if (rejected) { request.result.close(); return; }
        request.result.onversionchange = () => { request.result.close(); connection = null; };
        resolve(request.result);
      };
    });
    return connection;
  }
  async function transaction(mode, operation) {
    const db = await database();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('drafts', mode, { durability: mode === 'readwrite' ? 'strict' : 'default' }); let value;
      tx.oncomplete = () => resolve(value);
      tx.onabort = tx.onerror = () => reject(tx.error || new Error('恢复草稿写入失败'));
      try { operation(tx.objectStore('drafts'), result => { value = result; }); }
      catch (error) { tx.abort(); reject(error); }
    });
  }
  return {
    read(id) { return transaction('readonly', (store, done) => { const request = store.get(id); request.onsuccess = () => done(request.result || null); }); },
    write(row) { return transaction('readwrite', store => store.put(row)); },
    expired(subject, before, limit = 100) {
      return transaction('readonly', (store, done) => {
        const ids = [];
        const request = store.index('subject_updated').openKeyCursor(keyRange.bound([subject, 0], [subject, before]));
        request.onsuccess = () => { const cursor = request.result; if (!cursor || ids.length >= limit) { done(ids); return; } ids.push(cursor.primaryKey); cursor.continue(); };
      });
    },
    removeExpired(subject, id, before) {
      return transaction('readwrite', store => {
        const request = store.get(id);
        request.onsuccess = () => { const row = request.result; if (row?.subject === subject && row.coordination === 'web-lock-v1' && Number.isFinite(row.updatedAt) && row.updatedAt <= before) store.delete(id); };
      });
    },
    async close() { const previous = connection; connection = null; if (previous) (await previous).close(); },
  };
}

/** Account-bound large drafts. A live tab owns a Web Lock on its draft slot:
 * reloads reuse that slot, while duplicated tabs copy into independent slots.
 * The per-account pointer is published only AFTER its record commits. Abandoned
 * records expire after 30 days only when no live tab holds their lock. Browsers
 * without Web Locks preserve copies and never perform destructive cleanup. */
export function createPersistentDraftStore({ indexedDB = globalThis.indexedDB, getStorage = () => globalThis.sessionStorage, uuid = () => globalThis.crypto.randomUUID(), locks = globalThis.navigator?.locks, now = Date.now, backend = null } = {}) {
  if (!indexedDB && !backend) return createCloudDraftStore({ getStorage });
  const store = backend || createIndexedDraftBackend(indexedDB), legacy = createCloudDraftStore({ getStorage });
  const subjects = new Map(); let queue = Promise.resolve(), lastTask = queue, disposed = false;
  const locking = !!locks && typeof locks.request === 'function';
  const rowId = (subject, slot) => `${slot}:${subjectKey(subject)}`;
  const lockName = id => `flowline-recovery:${id}`;
  async function hold(id) {
    if (!locking) return { release() {} };
    let ready, rejectReady, release;
    const acquired = new Promise((resolve, reject) => { ready = resolve; rejectReady = reject; });
    const held = new Promise(resolve => { release = resolve; });
    Promise.resolve(locks.request(lockName(id), { mode: 'exclusive', ifAvailable: true }, lock => {
      if (!lock) { ready(null); return; }
      ready({ release }); return held;
    })).catch(rejectReady);
    return acquired;
  }
  async function stateFor(subject) {
    if (disposed) throw new Error('恢复草稿存储已关闭');
    const encoded = subjectKey(subject);
    if (subjects.has(subject)) return subjects.get(subject);
    const storage = getStorage(), key = POINTER_PREFIX + encoded, previous = storage.getItem(key);
    let sourceSlot = validSlot(previous) ? previous : null;
    // Read legacy global pointers once per account, but never reuse their slots:
    // the older implementation did not protect active writers with Web Locks.
    if (!sourceSlot) { const old = storage.getItem(OLD_POINTER); if (validSlot(old)) sourceSlot = old; }
    if (validSlot(previous) && locking) {
      const lease = await hold(rowId(subject, previous));
      if (lease) {
        let saved;
        try { saved = await store.read(rowId(subject, previous)); } catch (error) { lease.release(); throw error; }
        if (!saved || saved.coordination === 'web-lock-v1') { const state = { key, id: rowId(subject, previous), slot: previous, lease, sourceId: null, allowLegacy: false, published: true, cleaned: false }; subjects.set(subject, state); return state; }
        lease.release();
      }
    }
    for (let attempt = 0; attempt < 5; attempt++) {
      const slot = uuid(); if (!validSlot(slot)) throw new Error('恢复草稿编号生成失败');
      const id = rowId(subject, slot);
      if (slot === sourceSlot || await store.read(id)) continue;
      const lease = await hold(id); if (!lease) continue;
      // Check again under the lease, including a rare UUID collision with a
      // writer that completed between the first read and lock acquisition.
      try { if (await store.read(id)) { lease.release(); continue; } } catch (error) { lease.release(); throw error; }
      const state = { key, id, slot, lease, sourceId: sourceSlot ? rowId(subject, sourceSlot) : null, allowLegacy: !validSlot(previous), published: false, cleaned: false };
      subjects.set(subject, state); return state;
    }
    throw new Error('暂时无法创建独立的恢复草稿，请重试');
  }
  function checked(row, subject, id) {
    if (!row) return null;
    if (row.id !== id || row.subject !== subject) throw invalidDraft();
    if (row.version === 1 && Object.hasOwn(row, 'record')) return structuredClone(row.record);
    if (row.version === 2 && Object.hasOwn(row, 'packed')) return unpackDraftRecord(row.packed);
    throw invalidDraft();
  }
  async function publish(subject, state, record, packed = packDraftRecord(record)) {
    await store.write({ id: state.id, version: 2, subject, packed, coordination: locking ? 'web-lock-v1' : 'isolated', updatedAt: now() });
    // A failed transaction, interrupted migration, or quota error leaves the
    // prior account pointer and its source draft untouched.
    getStorage().setItem(state.key, state.slot); state.published = true;
  }
  async function cleanup(subject, state) {
    if (!locking || state.cleaned) return;
    state.cleaned = true;
    const before = now() - RETENTION_MS;
    try {
      for (const id of await store.expired(subject, before, 100)) {
        if (id === state.id || typeof id !== 'string' || !id.endsWith(`:${subjectKey(subject)}`)) continue;
        const lease = await hold(id); if (!lease) continue;
        try { await store.removeExpired(subject, id, before); } finally { lease.release(); }
      }
    } catch { /* Cleanup cannot invalidate a successfully committed recovery record. */ }
  }
  function serial(operation) {
    const result = queue.then(operation); queue = result.catch(() => {}); lastTask = result; return result;
  }
  function writePacked(subject, packed) {
    return serial(async () => {
      const state = await stateFor(subject);
      await publish(subject, state, null, packed);
      legacy.remove(subject); await cleanup(subject, state); return true;
    });
  }
  return {
    read(subject) {
      return serial(async () => {
        const state = await stateFor(subject), own = await store.read(state.id);
        let record;
        if (own) record = checked(own, subject, state.id);
        else {
          const source = state.sourceId ? await store.read(state.sourceId) : null;
          record = source ? checked(source, subject, state.sourceId) : state.allowLegacy ? legacy.read(subject) : null;
        }
        // Refresh the lease timestamp even if no write follows. A null record is
        // a tombstone and must never fall back to a stale legacy draft.
        await publish(subject, state, record);
        legacy.remove(subject);
        await cleanup(subject, state);
        return record;
      });
    },
    write(subject, record) {
      if (record === undefined) return Promise.reject(invalidDraft());
      return writePacked(subject, packDraftRecord(structuredClone(record)));
    },
    writeSnapshot(subject, record, serialize) {
      // Pack synchronously before crossing the async storage queue. The cloud
      // adapter provides immutable snapshots and cached document strings.
      return writePacked(subject, packDraftRecord(record, serialize));
    },
    remove(subject) {
      return serial(async () => { const state = await stateFor(subject); await publish(subject, state, null); legacy.remove(subject); await cleanup(subject, state); return true; });
    },
    flush: () => lastTask,
    async dispose() { disposed = true; await queue; for (const state of subjects.values()) state.lease.release(); subjects.clear(); await store.close?.(); },
  };
}
