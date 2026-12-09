const KEY = 'flowline.library.v1';
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const clone = value => value === null ? null : JSON.parse(JSON.stringify(value));
const empty = () => ({ revision: 0, collections: [], placements: [] });

export class LibraryClientError extends Error {
  constructor(code, message, { status = 0, retryable = false, retryAt = 0, identityLost = false } = {}) {
    super(message); this.name = 'LibraryClientError'; this.code = code;
    Object.assign(this, { status, retryable, retryAt, identityLost });
  }
}
const fail = (code, message, options) => new LibraryClientError(code, message, options);
const cancelled = () => Object.assign(fail('cancelled', '作品集请求已取消，请在当前空间重新操作'), { name: 'AbortError' });
const invalidResponse = () => fail('invalid_response', '作品集返回内容无效，尚未确认修改。请重新加载后重试');
function object(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) throw invalidResponse();
}
function collectionId(value) {
  if (typeof value !== 'string' || !UUID.test(value)) throw fail('invalid_request', '作品集编号无效，请刷新列表后重试');
  return value.toLowerCase();
}
function collectionName(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || [...name].length > 60 || /[\u0000-\u001f\u007f]/u.test(name)) throw fail('invalid_request', '作品集名称应为 1–60 个字，不能包含换行或控制字符');
  return name;
}
function documentRef(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !['kind', 'id'].includes(key)) || !['private', 'collab'].includes(value.kind) || typeof value.id !== 'string' || !value.id.trim() || value.id.length > 128) throw fail('invalid_request', '作品编号或类型无效，请重新选择作品');
  return { kind: value.kind, documentId: value.kind === 'collab' ? collectionId(value.id) : value.id };
}
function timestamp(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) throw invalidResponse();
  return value;
}
function snapshot(value, mode) {
  try {
    object(value, ['revision', 'collections', 'placements']);
    if (!Number.isSafeInteger(value.revision) || value.revision < 0 || !Array.isArray(value.collections) || value.collections.length > 100 || !Array.isArray(value.placements)) throw invalidResponse();
    const ids = new Set(), references = new Set();
    const collections = value.collections.map(item => {
      object(item, ['id', 'name', 'createdAt', 'updatedAt']);
      const id = collectionId(item.id), name = collectionName(item.name);
      if (item.id !== id || item.name !== name || ids.has(id)) throw invalidResponse();
      ids.add(id);
      const createdAt = timestamp(item.createdAt), updatedAt = timestamp(item.updatedAt);
      if (Date.parse(updatedAt) < Date.parse(createdAt)) throw invalidResponse();
      return { id, name, createdAt, updatedAt };
    });
    const placements = value.placements.map(item => {
      object(item, ['kind', 'documentId', 'collectionId']);
      const ref = documentRef({ kind: item.kind, id: item.documentId }), id = collectionId(item.collectionId), key = JSON.stringify([ref.kind, ref.documentId]);
      if (ref.documentId !== item.documentId || item.collectionId !== id || !ids.has(id) || references.has(key) || (mode === 'local' && ref.kind !== 'private')) throw invalidResponse();
      references.add(key); return { ...ref, collectionId: id };
    });
    return { revision: value.revision, collections, placements };
  } catch { throw invalidResponse(); }
}
function httpError(response, body) {
  const status = response.status, code = typeof body?.error?.code === 'string' ? body.error.code : '';
  if (status === 401) return fail('unauthorized', '登录已失效，请重新登录后查看作品集', { status, identityLost: true });
  if (status === 409 && code === 'account_changed') return fail(code, '账号已切换，请重新加载当前账号的作品集', { status, identityLost: true });
  if (status === 403) return code === 'document_access_denied'
    ? fail(code, '这份作品已不可访问或在回收站中，请刷新作品列表', { status })
    : fail(code || 'access_denied', '当前账号没有访问权限，请重新登录或联系管理员', { status, identityLost: true });
  if (status === 429) {
    const raw = response.headers?.get('Retry-After'), parsed = /^\d+$/.test(raw || '') ? Number(raw) : Math.ceil((Date.parse(raw) - Date.now()) / 1000);
    const seconds = Number.isFinite(parsed) ? Math.min(86400, Math.max(1, parsed)) : 60;
    return fail('library_rate_limited', `整理作品过于频繁，请 ${seconds} 秒后重试`, { status, retryable: true, retryAt: Date.now() + seconds * 1000 });
  }
  if (status === 409) return fail(['collection_exists', 'collection_limit'].includes(code) ? code : 'revision_conflict', code === 'collection_limit' ? '最多创建 100 个作品集，请先整理现有作品集' : '作品集已有较新修改，已尝试刷新，请检查列表后重新操作', { status });
  if (status === 404) return fail(code || 'collection_not_found', '作品集已不存在，请刷新列表后重新选择', { status });
  if ([400, 413, 415].includes(status)) return fail('invalid_request', '作品集修改未被接受，请检查名称和所选作品后重试', { status });
  return fail('server_error', '作品集服务暂不可用，请稍后重新加载。已确认的数据保持不变', { status, retryable: true });
}

/** Personal organization only: never mutates diagram contents or collaboration permissions. */
export function createLibraryClient({ getContext, storage, fetchImpl = globalThis.fetch, timeoutMs = 20000, locks = globalThis.navigator?.locks } = {}) {
  if (typeof getContext !== 'function') throw new TypeError('作品集需要当前空间信息');
  const timeout = Number.isFinite(timeoutMs) ? Math.max(1, timeoutMs) : 20000;
  let current = null, epoch = 0;
  function context() {
    const value = getContext();
    if (!value || !['local', 'cloud'].includes(value.mode) || typeof value.scope !== 'string' || !value.scope.trim() || value.scope.length > 1024 || (value.mode === 'cloud' && (typeof value.subject !== 'string' || !value.subject || value.subject.length > 512 || /[\u0000-\u0020\u007f]/.test(value.subject)))) throw fail('invalid_context', '当前空间尚未就绪，请重新登录或返回作品工作台');
    return { scope: value.scope, mode: value.mode, subject: value.subject ?? null };
  }
  const same = (a, b) => a.scope === b.scope && a.mode === b.mode && a.subject === b.subject;
  const active = session => {
    try { return current === session && session.epoch === epoch && same(session.context, context()); }
    catch { return false; }
  };
  const assertActive = session => { if (!active(session)) throw cancelled(); };
  function reset() {
    const previous = current; current = null; epoch++;
    if (!previous) return;
    for (const controller of previous.controllers) controller.abort(cancelled());
    previous.controllers.clear(); previous.confirmed = null; previous.raw = null;
  }
  function sessionForContext() {
    let next;
    try { next = context(); } catch (error) { reset(); throw error; }
    if (!current || !same(current.context, next)) {
      reset(); current = { context: next, epoch, confirmed: null, raw: null, busy: false, loading: null, controllers: new Set(), rateError: null };
    }
    return current;
  }
  function localStorageForRead() {
    try {
      const selected = storage === undefined ? globalThis.localStorage : storage;
      if (!selected || typeof selected.getItem !== 'function' || typeof selected.setItem !== 'function') throw new Error();
      return selected;
    } catch { throw fail('storage_unavailable', '无法读取本地作品集，请检查浏览器存储权限后重试'); }
  }
  function readLocal() {
    const selected = localStorageForRead(); let raw;
    try { raw = selected.getItem(KEY); }
    catch { throw fail('storage_unavailable', '无法读取本地作品集，请检查浏览器存储权限后重试'); }
    if (raw === null) return { raw, value: empty(), storage: selected };
    try {
      const value = JSON.parse(raw); object(value, ['version', 'revision', 'collections', 'placements']);
      if (value.version !== 1) throw invalidResponse();
      const { version, ...data } = value;
      return { raw, value: snapshot(data, 'local'), storage: selected };
    } catch { throw fail('local_data_invalid', '本地作品集数据无法读取，原数据已保留，请先备份浏览器数据再修复'); }
  }
  async function request(session, method, route = '/api/library', body) {
    assertActive(session);
    if (typeof fetchImpl !== 'function') throw fail('network_unavailable', '当前环境无法访问云端，请检查网络后重试');
    const controller = new AbortController(); session.controllers.add(controller);
    let interrupt;
    const interrupted = new Promise((_, reject) => { interrupt = reject; });
    const abort = () => interrupt(controller.signal.reason || cancelled());
    controller.signal.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => controller.abort(fail('network_timeout', '作品集请求超时，修改结果尚未确认，请重新加载后重试', { retryable: true })), timeout);
    try {
      const operation = async () => {
        let response;
        try { response = await fetchImpl(route, { method, credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: controller.signal, headers: { Accept: 'application/json', 'X-Flowline-Workspace-Owner': session.context.subject, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); }
        catch { if (controller.signal.aborted) throw controller.signal.reason || cancelled(); throw fail('network_error', '网络连接失败，修改结果尚未确认，请检查网络并重新加载', { retryable: true }); }
        assertActive(session);
        if (!response || typeof response.json !== 'function' || typeof response.ok !== 'boolean') throw invalidResponse();
        let payload;
        try { payload = await response.json(); } catch { if (response.ok) throw invalidResponse(); }
        assertActive(session);
        if (!response.ok) throw httpError(response, payload);
        return snapshot(payload, 'cloud');
      };
      const value = await Promise.race([operation(), interrupted]); assertActive(session); return value;
    } finally { clearTimeout(timer); controller.signal.removeEventListener('abort', abort); session.controllers.delete(controller); }
  }
  function accept(session, value, raw) {
    assertActive(session);
    if (session.confirmed && value.revision < session.confirmed.revision) throw invalidResponse();
    session.confirmed = value;
    if (raw !== undefined) session.raw = raw;
    return clone(value);
  }
  function failure(session, error) {
    assertActive(session);
    if (error.identityLost) reset();
    else if (error.retryAt) session.rateError = error;
    throw error;
  }
  async function load() {
    const session = sessionForContext();
    if (session.busy) throw fail('library_busy', '正在整理作品，请等待本次操作完成');
    if (session.loading) { const value = await session.loading; assertActive(session); return clone(value); }
    const loading = Promise.resolve().then(async () => {
      assertActive(session);
      try {
        if (session.context.mode === 'cloud') return accept(session, await request(session, 'GET'));
        const stored = readLocal(); return accept(session, stored.value, stored.raw);
      } catch (error) { return failure(session, error); }
    });
    session.loading = loading;
    try { const value = await loading; assertActive(session); return clone(value); } finally { if (active(session) && session.loading === loading) session.loading = null; }
  }
  function mutate(value, operation) {
    const next = clone(value), time = new Date(Date.now()).toISOString();
    if (operation.type === 'create') next.collections.push({ id: operation.id, name: operation.name, createdAt: time, updatedAt: time });
    if (operation.type === 'rename') {
      const item = next.collections.find(item => item.id === operation.id);
      Object.assign(item, { name: operation.name, updatedAt: new Date(Math.max(Date.parse(item.updatedAt), Date.now())).toISOString() });
    }
    if (operation.type === 'delete') {
      next.collections = next.collections.filter(item => item.id !== operation.id);
      next.placements = next.placements.filter(item => item.collectionId !== operation.id);
    }
    if (operation.type === 'move') {
      next.placements = next.placements.filter(item => item.kind !== operation.kind || item.documentId !== operation.documentId);
      if (operation.collectionId !== null) next.placements.push({ kind: operation.kind, documentId: operation.documentId, collectionId: operation.collectionId });
    }
    next.revision++; return snapshot(next, 'local');
  }
  function acknowledged(value, operation) {
    const collection = value.collections.find(item => item.id === operation.id);
    if (operation.type === 'create' || operation.type === 'rename') return collection?.name === operation.name;
    if (operation.type === 'delete') return !collection;
    const placement = value.placements.find(item => item.kind === operation.kind && item.documentId === operation.documentId);
    return operation.collectionId === null ? !placement : placement?.collectionId === operation.collectionId;
  }
  async function write(operation) {
    const session = sessionForContext();
    if (session.busy || session.loading) throw fail('library_busy', '正在读取或整理作品，请等待本次操作完成');
    if (!session.confirmed) throw fail('library_not_loaded', '请先重新加载作品集，再进行整理');
    if (session.rateError?.retryAt > Date.now()) throw session.rateError;
    const before = session.confirmed, revision = before.revision;
    if (revision >= Number.MAX_SAFE_INTEGER) throw fail('revision_limit', '作品集版本号已达到上限，请导出备份并联系管理员');
    if (operation.type === 'create' && before.collections.length >= 100) throw fail('collection_limit', '最多创建 100 个作品集，请先整理现有作品集');
    const target = operation.type === 'move' ? operation.collectionId : operation.type === 'create' ? null : operation.id;
    if (target !== null && !before.collections.some(item => item.id === target)) throw fail('collection_not_found', '作品集不存在，请刷新列表后重新选择');
    if (session.context.mode === 'local' && operation.kind === 'collab') throw fail('local_collaboration_unsupported', '协作作品只能在登录后的云端工作台中整理');
    session.busy = true;
    try {
      if (session.context.mode === 'local') {
        const commit = () => {
          assertActive(session);
          const stored = readLocal();
          if (stored.raw !== session.raw) {
            accept(session, stored.value, stored.raw);
            throw fail('revision_conflict', '另一标签页已修改作品集，已刷新列表，请检查后重新操作', { status: 409 });
          }
          const next = mutate(before, operation), raw = JSON.stringify({ version: 1, ...next });
          assertActive(session);
          try { stored.storage.setItem(KEY, raw); }
          catch { throw fail('storage_unavailable', '本地作品集保存失败，原数据未修改。请检查存储权限或释放空间后重试'); }
          return accept(session, next, raw);
        };
        let value;
        try { value = locks && typeof locks.request === 'function' ? await locks.request(KEY, { mode: 'exclusive' }, async () => commit()) : commit(); }
        catch (error) { if (error instanceof LibraryClientError) throw error; throw fail('storage_unavailable', '无法锁定本地作品集，原数据未修改。请关闭其他编辑标签页并检查浏览器权限后重试'); }
        assertActive(session); return value;
      }
      const route = operation.type === 'create' ? '/api/library/collections' : operation.type === 'move' ? '/api/library/placements' : '/api/library/collections/' + encodeURIComponent(operation.id);
      const method = { create: 'POST', rename: 'PATCH', delete: 'DELETE', move: 'PUT' }[operation.type];
      const { type, ...data } = operation;
      if (type !== 'create') delete data.id;
      let value;
      try { value = await request(session, method, route, { ...data, expectedRevision: revision }); }
      catch (error) {
        if (error.status === 409 && !error.identityLost) {
          try { accept(session, await request(session, 'GET')); }
          catch (refreshError) {
            assertActive(session);
            if (refreshError.identityLost) throw refreshError;
            error.message += '；刷新未完成，请检查网络后重新加载';
            error.refreshError = refreshError.code;
          }
        }
        throw error;
      }
      if (value.revision !== revision + 1 || !acknowledged(value, operation)) throw invalidResponse();
      return accept(session, value);
    } catch (error) { return failure(session, error); }
    finally { if (active(session)) session.busy = false; }
  }
  return {
    load, reset,
    getSnapshot() { return clone(sessionForContext().confirmed); },
    async createCollection(name) { return write({ type: 'create', id: globalThis.crypto.randomUUID(), name: collectionName(name) }); },
    async renameCollection(id, name) { return write({ type: 'rename', id: collectionId(id), name: collectionName(name) }); },
    async deleteCollection(id) { return write({ type: 'delete', id: collectionId(id) }); },
    async move(ref, collection) { return write({ type: 'move', ...documentRef(ref), collectionId: collection === null ? null : collectionId(collection) }); },
  };
}
