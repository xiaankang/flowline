import test from 'node:test';
import assert from 'node:assert/strict';
import { installDashboardUI } from '../dist/dashboard-ui.js';

const settle = async () => { await new Promise(resolve => setImmediate(resolve)); await new Promise(resolve => setImmediate(resolve)); };
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const unescape = value => value.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

// DOM adapters leave the production event handlers, view derivation and async
// identity guards intact. Layout/focus behavior is covered by browser UAT.
function harness(hooks = {}) {
  const dom = { activeElement: null, createElement: tag => element(tag) };
  function element(tag = 'div') {
    const node = { tagName: tag.toUpperCase(), ownerDocument: dom, handlers: new Map(), dataset: {}, children: [], open: false, hidden: false, writes: 0,
      classList: { add() {} }, setAttribute() {},
      replaceChildren(...children) { this.children = children; },
      addEventListener(type, fn) { this.handlers.set(type, fn); },
      focus() { dom.activeElement = this; }, select() {},
      showModal() { this.open = true; }, close() { this.open = false; this.handlers.get('close')?.(); },
      querySelectorAll() { return []; },
      querySelector(selector) {
        if (selector === '[name="name"]' || selector === 'input') return this.fields?.name || null;
        if (selector === 'input,select,[data-dash-confirm]') return this.fields?.name || this.fields?.collection || null;
        if (selector === '[name="collection"]') return this.fields?.collection || null;
        return null;
      },
    };
    Object.defineProperty(node, 'innerHTML', { get: () => node.html || '', set(value) {
      node.html = value; node.writes++; node.fields = {};
      const name = value.match(/<input[^>]*name="name"[^>]*value="([^"]*)"/);
      if (name) node.fields.name = { value: unescape(name[1]), focus() {}, select() {} };
      const collection = value.match(/<select[^>]*name="collection"[^>]*>([\s\S]*?)<\/select>/);
      if (collection) node.fields.collection = { value: unescape(collection[1].match(/<option value="([^"]*)" selected/)?.[1] || ''), focus() {} };
    } });
    return node;
  }
  let value = { scope: 'account-a:cloud', mode: 'cloud', accountName: '测试作者', currentId: 'one', loading: false,
    documents: [{ id: 'one', name: '长篇大纲', kind: 'mind', updatedAt: '2026-12-09T05:00:00Z', nodes: [], edges: [] }, { id: 'two', name: '投稿流程', kind: 'flow', updatedAt: '2026-12-08T05:00:00Z', nodes: [], edges: [] }],
    rooms: [{ id: 'room', name: '合作创作', kind: 'mind', role: 'viewer', updatedAt: '2026-12-09T06:00:00Z' }],
    collections: [{ id: 'book', name: '我的小说' }], placements: [{ kind: 'private', documentId: 'one', collectionId: 'book' }, { kind: 'collab', documentId: 'room', collectionId: 'book' }],
  };
  const root = element('main'), calls = [];
  const options = { root, getState: () => value, preview: () => '<svg aria-hidden="true"></svg>',
    onOpen: async ref => calls.push(['open', ref]), onCreate: async kind => calls.push(['create', kind]),
    onRename: async (ref, name) => { calls.push(['rename', ref, name]); value.documents.find(item => item.id === ref.id).name = name; },
    onCopy: async ref => calls.push(['copy', ref]), onDelete: async ref => calls.push(['delete', ref]), onMove: async (ref, id) => calls.push(['move', ref, id]),
    onCreateCollection: async name => { calls.push(['collection-create', name]); value.collections.push({ id: 'created-' + value.collections.length, name }); return { collections: [...value.collections], placements: [...value.placements] }; }, onRenameCollection: async (id, name) => calls.push(['collection-rename', id, name]),
    onDeleteCollection: async id => { calls.push(['collection-delete', id]); value.collections = value.collections.filter(entry => entry.id !== id); },
    onRefresh: async () => { calls.push(['refresh']); }, onTrash: async kind => calls.push(['trash', kind]), onAccount: async () => calls.push(['account']), ...hooks,
  };
  const api = installDashboardUI(options), [shell, dialog] = root.children;
  function click(dataset) {
    const target = { dataset, disabled: false, closest: selector => selector === 'button' ? target : null };
    shell.handlers.get('click')({ target });
  }
  function inputName(name) { dialog.fields.name.value = name; dialog.handlers.get('input')({ target: { name: 'name', value: name } }); }
  return { api, root, shell, dialog, calls, click, inputName, html: () => shell.innerHTML, dialogHtml: () => dialog.innerHTML,
    state: () => value, replace: next => { value = next; }, submit: () => dialog.handlers.get('submit')({ preventDefault() {} }),
    close: () => dialog.handlers.get('cancel')({ preventDefault() {} }),
    dialogAction(selector) { dialog.handlers.get('click')({ target: { closest: value => value === selector ? {} : null } }); },
    search(text, composing = false) { shell.handlers.get('input')({ isComposing: composing, target: { matches: () => true, value: text } }); },
  };
}

test('views preserve private/collaborative identity, collection membership and read-only action boundaries', () => {
  const h = harness(); h.api.show('private');
  assert.equal(h.api.getView(), 'private'); assert.match(h.html(), /投稿流程/); assert.doesNotMatch(h.html(), /打开合作创作/);
  h.api.show('collab'); assert.match(h.html(), /仅查看/);
  assert.doesNotMatch(h.html(), /data-dash-action="(?:rename|delete|copy)"/);
  assert.match(h.html(), /data-dash-action="move"/);
  h.api.show('collection:book'); assert.match(h.html(), /长篇大纲/); assert.match(h.html(), /合作创作/); assert.doesNotMatch(h.html(), /打开投稿流程/);
  h.state().rooms[0].role = 'owner'; h.api.show('collab'); assert.match(h.html(), /所有者/); assert.doesNotMatch(h.html(), /房主/);
  h.api.show('trash'); assert.match(h.html(), /所有者可查看和恢复/); assert.doesNotMatch(h.html(), /房主/);
  h.api.show('mine'); assert.equal(h.api.getView(), 'private');
});

test('four creation choices invoke the host without opening or creating placeholder documents', async () => {
  const h = harness(); h.api.show();
  for (const kind of ['flow', 'mind', 'template', 'ai']) { h.click({ dashCreate: kind }); await settle(); }
  assert.deepEqual(h.calls, ['flow', 'mind', 'template', 'ai'].map(kind => ['create', kind]));
  assert.equal(h.state().documents.length, 2);
});

test('entering collaboration fetches newly invited works without showing a false empty state or duplicate requests', async () => {
  const pending = deferred(); let reads = 0;
  const h = harness({ onRefresh: async () => {
    reads++; await pending.promise;
    h.state().rooms = [{ id: 'invited', name: '朋友刚邀请的作品', role: 'editor' }];
    h.api.render();
  } });
  h.state().rooms = []; h.api.show('private');
  h.click({ dashView: 'collab' }); h.click({ dashView: 'collab' });
  assert.equal(reads, 1); assert.match(h.html(), /正在读取作品/);
  assert.doesNotMatch(h.html(), /暂时没有协作作品|0 份作品/);
  pending.resolve(); await settle();
  assert.match(h.html(), /打开朋友刚邀请的作品/); assert.match(h.html(), /可编辑/);
  assert.doesNotMatch(h.html(), /正在读取作品|正在更新/);
  h.api.render(); h.api.show('collab'); await settle(); assert.equal(reads, 1);
});

test('re-entering collaboration refreshes once while keeping the current search and layout', async () => {
  let reads = 0;
  const h = harness({ onRefresh: async () => { reads++; } }); h.api.show('collab');
  h.search('合作'); h.click({ dashLayout: 'list' });
  h.click({ dashView: 'collab' }); await settle();
  assert.equal(reads, 1); assert.match(h.html(), /value="合作"/); assert.match(h.html(), /dash-works is-list/);
  h.click({ dashView: 'private' }); h.click({ dashView: 'collab' }); await settle();
  assert.equal(reads, 2); assert.match(h.html(), /打开合作创作/); assert.match(h.html(), /dash-works is-list/);
});

test('a collaboration refresh failure is actionable and preserves the existing view until retry succeeds', async () => {
  let reads = 0;
  const h = harness({ onRefresh: async () => { if (++reads === 1) throw new Error('协作列表连接中断'); } });
  h.api.show('collab'); h.search('合作'); h.click({ dashView: 'collab' }); await settle();
  assert.match(h.html(), /协作列表连接中断/); assert.match(h.html(), /重新加载/);
  assert.match(h.html(), /value="合作"/); assert.match(h.html(), /打开合作创作/);
  h.click({ dashAction: 'refresh' }); await settle();
  assert.equal(reads, 2); assert.doesNotMatch(h.html(), /协作列表连接中断|正在更新/);
});

test('a stale collaboration refresh cannot publish an error or loading state into another account', async () => {
  const pending = deferred(), h = harness({ onRefresh: () => pending.promise });
  h.state().rooms = []; h.api.show(); h.click({ dashView: 'collab' });
  h.replace({ ...h.state(), scope: 'account-b:cloud', documents: [], rooms: [], accountName: '另一账号' }); h.api.render();
  pending.reject(new Error('旧账号协作错误')); await settle();
  assert.match(h.html(), /另一账号/); assert.doesNotMatch(h.html(), /旧账号协作错误|正在读取作品|正在更新/);
});

test('Chinese composition does not replace the search input until composition ends; names remain escaped', () => {
  const h = harness(); h.state().documents[0].name = '<img src=x onerror=alert(1)>中文'; h.api.show('private');
  assert.doesNotMatch(h.html(), /<img src=x/); assert.match(h.html(), /&lt;img/);
  const writes = h.shell.writes;
  h.shell.handlers.get('compositionstart')({ target: { matches: () => true } });
  h.search('中', true); h.search('中文', true); assert.equal(h.shell.writes, writes);
  h.shell.handlers.get('compositionend')({ target: { matches: () => true, value: '中文' } });
  assert.ok(h.shell.writes > writes); assert.doesNotMatch(h.html(), /打开投稿流程/);
});

test('rename submits one stable reference, refreshes authoritative state and prevents duplicate submission', async () => {
  const pending = deferred(); let attempts = 0;
  const h = harness({ onRename: async (ref, name) => { attempts++; assert.deepEqual(ref, { kind: 'private', id: 'one' }); await pending.promise; h.state().documents[0].name = name; } });
  h.api.show('private'); h.click({ dashAction: 'rename', dashKind: 'private', dashId: 'one' }); h.inputName('第二版大纲');
  h.submit(); h.submit(); assert.equal(attempts, 1); assert.match(h.dialogHtml(), /正在处理/);
  pending.resolve(); await settle(); assert.equal(h.dialog.open, false); assert.match(h.html(), /第二版大纲/); assert.deepEqual(h.calls, [['refresh']]);
});

test('identity changes and hide/show generations suppress old failures and refreshes', async () => {
  const pending = deferred(), h = harness({ onCopy: () => pending.promise });
  h.api.show('private'); h.click({ dashAction: 'copy', dashKind: 'private', dashId: 'one' });
  h.api.hide(); h.replace({ ...h.state(), scope: 'account-b:cloud', accountName: '另一账号', documents: [], rooms: [], collections: [], placements: [], currentId: null }); h.api.show();
  pending.reject(new Error('上一账号的错误')); await settle();
  assert.match(h.html(), /另一账号/); assert.doesNotMatch(h.html(), /上一账号的错误|长篇大纲/); assert.deepEqual(h.calls, []);
});

test('old visible buttons cannot start an operation after scope changes before render', async () => {
  const h = harness(); h.api.show('private');
  h.replace({ ...h.state(), scope: 'account-b:cloud' });
  h.click({ dashAction: 'copy', dashKind: 'private', dashId: 'one' }); await settle(); assert.deepEqual(h.calls, []);
});

test('an applied mutation with refresh failure closes the form and requests reload instead of allowing duplicate writes', async () => {
  const h = harness({ onRefresh: async () => { throw new Error('连接中断'); } }); h.api.show('private');
  h.click({ dashAction: 'rename', dashKind: 'private', dashId: 'one' }); h.inputName('已保存的新名字'); h.submit(); await settle();
  assert.equal(h.dialog.open, false); assert.match(h.html(), /操作已完成，但列表更新失败/); assert.match(h.html(), /已保存的新名字/);
  assert.equal(h.calls.filter(entry => entry[0] === 'rename').length, 1);
});

test('collection deletion only removes classification and preserves both kinds of work', async () => {
  const h = harness(); h.api.show('collection:book'); h.click({ dashAction: 'delete-collection', dashCollection: 'book' });
  assert.match(h.dialogHtml(), /作品仍会保留，只解除归类/); assert.equal(h.calls.length, 0);
  h.submit(); await settle(); assert.deepEqual(h.calls, [['collection-delete', 'book'], ['refresh']]);
  assert.equal(h.state().documents.length, 2); assert.equal(h.state().rooms.length, 1); assert.equal(h.api.getView(), 'private');
});

test('moving a read-only shared work uses classification only, including removing its placement', async () => {
  const h = harness(); h.api.show('collab'); h.click({ dashAction: 'move', dashKind: 'collab', dashId: 'room' });
  h.dialog.fields.collection.value = ''; h.submit(); await settle();
  assert.deepEqual(h.calls, [['move', { kind: 'collab', id: 'room' }, null], ['refresh']]);
});

test('moving with no collections creates the collection in context and then moves the same work', async () => {
  const h = harness(); h.state().collections = []; h.state().placements = []; h.api.show('private');
  h.click({ dashAction: 'move', dashKind: 'private', dashId: 'one' });
  assert.match(h.dialogHtml(), /创建并移动/); assert.ok(h.dialog.fields.name); assert.equal(h.dialog.fields.collection, undefined);
  h.inputName('第一本书'); h.submit(); await settle();
  assert.deepEqual(h.calls, [['collection-create', '第一本书'], ['move', { kind: 'private', id: 'one' }, 'created-0'], ['refresh']]);
  assert.equal(h.dialog.open, false);
});

test('a move dialog can create a collection without abandoning its current work or existing destination', async () => {
  const h = harness(); h.api.show('collab'); h.click({ dashAction: 'move', dashKind: 'collab', dashId: 'room' });
  assert.equal(h.dialog.fields.collection.value, 'book');
  h.dialogAction('[data-dash-move-create]'); h.inputName('朋友的项目');
  h.dialogAction('[data-dash-move-existing]'); assert.equal(h.dialog.fields.collection.value, 'book');
  h.dialogAction('[data-dash-move-create]'); assert.equal(h.dialog.fields.name.value, '朋友的项目');
  h.submit(); await settle();
  assert.deepEqual(h.calls, [['collection-create', '朋友的项目'], ['move', { kind: 'collab', id: 'room' }, 'created-1'], ['refresh']]);
});

test('failed inline creation keeps the name for correction and does not move the work', async () => {
  let attempts = 0;
  const h = harness({ onCreateCollection: async () => { attempts++; throw new Error('存储空间不足'); } });
  h.api.show(); h.click({ dashAction: 'move', dashKind: 'private', dashId: 'one' }); h.dialogAction('[data-dash-move-create]');
  h.inputName('保留这个名字'); h.submit(); await settle();
  assert.equal(h.dialog.open, true); assert.equal(h.dialog.fields.name.value, '保留这个名字'); assert.match(h.dialogHtml(), /存储空间不足/);
  assert.deepEqual(h.calls, []); assert.equal(attempts, 1);
});

test('a move failure after confirmed creation retries the created id without creating a duplicate', async () => {
  let moves = 0;
  const h = harness({ onMove: async (ref, id) => { moves++; h.calls.push(['move', ref, id]); if (moves === 1) throw new Error('移动暂时失败'); } });
  h.api.show(); h.click({ dashAction: 'move', dashKind: 'private', dashId: 'one' }); h.dialogAction('[data-dash-move-create]');
  h.inputName('新作品集'); h.submit(); await settle();
  assert.equal(h.dialog.open, true); assert.match(h.dialogHtml(), /不会重复创建/); assert.match(h.dialogHtml(), /移动暂时失败/);
  assert.equal(h.dialog.fields.name.value, '新作品集');
  h.submit(); h.submit(); await settle();
  assert.equal(h.dialog.open, false); assert.equal(h.calls.filter(call => call[0] === 'collection-create').length, 1);
  assert.deepEqual(h.calls.filter(call => call[0] === 'move').map(call => call[2]), ['created-1', 'created-1']);
});

test('a confirmed creation with an unusable response cannot be replayed from the same dialog', async () => {
  let creates = 0;
  const h = harness({ onCreateCollection: async () => { creates++; return {}; } });
  h.api.show(); h.click({ dashAction: 'move', dashKind: 'private', dashId: 'one' }); h.dialogAction('[data-dash-move-create]');
  h.inputName('结果待确认'); h.submit(); await settle(); h.submit(); await settle();
  assert.equal(creates, 1); assert.match(h.dialogHtml(), /刷新列表后选择作品集/); assert.deepEqual(h.calls, []);
});

test('closing the move dialog during creation prevents the follow-up move and preserves a replacement dialog', async () => {
  const created = deferred(), h = harness({ onCreateCollection: () => created.promise });
  h.api.show(); h.click({ dashAction: 'move', dashKind: 'private', dashId: 'one' }); h.dialogAction('[data-dash-move-create]');
  h.inputName('稍后创建'); h.submit(); h.close();
  created.resolve({ collections: [{ id: 'book', name: '我的小说' }, { id: 'new-book', name: '稍后创建' }] }); await settle();
  assert.equal(h.dialog.open, false); assert.deepEqual(h.calls, [['refresh']]);
  h.click({ dashAction: 'rename', dashKind: 'private', dashId: 'two' }); assert.match(h.dialogHtml(), /重命名作品/);
});

test('account or view changes while creating never move a document in the newer context', async () => {
  for (const change of ['account', 'view']) {
    const created = deferred(), h = harness({ onCreateCollection: () => created.promise });
    h.api.show(); h.click({ dashAction: 'move', dashKind: 'private', dashId: 'one' }); h.dialogAction('[data-dash-move-create]');
    h.inputName('原账号的作品集'); h.submit();
    if (change === 'account') h.replace({ ...h.state(), scope: 'account-b:cloud', documents: [], rooms: [], collections: [], placements: [] });
    h.api.show('private');
    created.resolve({ collections: [{ id: 'new-book', name: '原账号的作品集' }] }); await settle();
    assert.deepEqual(h.calls, change === 'view' ? [['refresh']] : []); assert.equal(h.dialog.open, false); assert.doesNotMatch(h.html(), /作品已移入新作品集/);
  }
});

test('inline collection names obey the same 60-codepoint boundary before any write', async () => {
  const h = harness(); h.state().collections = []; h.api.show(); h.click({ dashAction: 'move', dashKind: 'private', dashId: 'one' });
  h.inputName('📕'.repeat(61)); h.submit(); await settle();
  assert.match(h.dialogHtml(), /作品集名称最多 60 个字/); assert.deepEqual(h.calls, []);
});

test('anonymous and pending collaboration entry points describe their actual next step', async () => {
  const h = harness(); h.replace({ ...h.state(), mode: 'local', accountName: '', accountState: { authenticated: false }, rooms: [] }); h.api.show('collab');
  assert.match(h.html(), /登录 \/ 注册/); assert.doesNotMatch(h.html(), /打开账号与空间/);
  h.click({ dashAction: 'account' }); await settle(); assert.deepEqual(h.calls, [['account']]);
  h.replace({ ...h.state(), accountName: '刚注册的作者', accountState: { authenticated: true, role: 'pending' } }); h.api.render();
  assert.match(h.html(), /查看审核结果/); assert.match(h.html(), /无需重复注册/); assert.doesNotMatch(h.html(), /登录 \/ 注册/);
  h.api.show('trash'); assert.match(h.html(), /查看审核结果/);
});

test('an open form cannot submit after reset or identity switch', async () => {
  const h = harness(); h.api.show(); h.click({ dashAction: 'new-collection' }); h.inputName('旧账号合集');
  h.api.reset(); h.submit(); await settle(); assert.equal(h.api.isVisible(), false); assert.equal(h.dialog.open, false); assert.deepEqual(h.calls, []);
  h.api.show(); h.click({ dashAction: 'new-collection' }); h.inputName('另一个旧合集'); h.replace({ ...h.state(), scope: 'account-b:cloud' }); h.submit(); await settle(); assert.deepEqual(h.calls, []);
});

test('collection names use the shared 60 Unicode-codepoint boundary without splitting emoji', async () => {
  const h = harness(); h.api.show(); h.click({ dashAction: 'new-collection' });
  h.inputName('📕'.repeat(61)); h.submit(); await settle();
  assert.match(h.dialogHtml(), /作品集名称最多 60 个字/); assert.deepEqual(h.calls, []);
  h.inputName('📕'.repeat(60)); h.submit(); await settle();
  assert.deepEqual(h.calls, [['collection-create', '📕'.repeat(60)], ['refresh']]);
});

test('host error reconciliation is awaited before displaying the error and cannot update a changed identity', async () => {
  const reconcile = deferred(), handled = [];
  const h = harness({ onCopy: async () => { throw new Error('stale revision'); }, onError: async error => { handled.push(error.message); await reconcile.promise; } });
  h.api.show('private'); h.click({ dashAction: 'copy', dashKind: 'private', dashId: 'one' }); await settle();
  assert.deepEqual(handled, ['stale revision']); assert.doesNotMatch(h.html(), /stale revision/);
  h.replace({ ...h.state(), scope: 'account-b:cloud', documents: [], rooms: [] }); h.api.render();
  reconcile.resolve(); await settle(); assert.doesNotMatch(h.html(), /stale revision/);
});

test('loading and failed empty lists do not falsely invite creating a first work', () => {
  const h = harness(); h.replace({ ...h.state(), documents: [], rooms: [], currentId: null, loading: true }); h.api.show();
  assert.match(h.html(), /正在读取作品/); assert.doesNotMatch(h.html(), /从第一张图开始/);
  h.replace({ ...h.state(), loading: false, error: '服务暂不可用' }); h.api.render();
  assert.match(h.html(), /作品列表暂时无法显示/); assert.match(h.html(), /重新加载/); assert.doesNotMatch(h.html(), /从第一张图开始/);
});


test('type filters keep collaborative works and explain the private-only filter in mixed views', () => {
  const h = harness(); delete h.state().rooms[0].kind;
  h.state().rooms.push({ id: 'known-room', name: '已知类型协作图', kind: 'mind', role: 'editor' });
  h.api.show('recent');
  h.shell.handlers.get('change')({ target: { matches: selector => selector === '[data-dash-type]', value: 'flow' } });
  assert.match(h.html(), /打开投稿流程/);
  assert.doesNotMatch(h.html(), /aria-label="打开长篇大纲"/);
  assert.match(h.html(), /打开合作创作/); assert.match(h.html(), /打开已知类型协作图/);
  assert.match(h.html(), /类型筛选仅用于私人作品，协作作品仍显示/);
  h.api.show('collection:book');
  h.shell.handlers.get('change')({ target: { matches: () => true, value: 'flow' } });
  assert.match(h.html(), /打开合作创作/); assert.doesNotMatch(h.html(), /aria-label="打开长篇大纲"/);
});

test('collaborative view hides and clears a previous type filter before switching back', () => {
  const h = harness(); delete h.state().rooms[0].kind; h.api.show('private');
  h.shell.handlers.get('change')({ target: { matches: () => true, value: 'flow' } });
  assert.doesNotMatch(h.html(), /打开长篇大纲/);
  h.click({ dashView: 'collab' });
  assert.match(h.html(), /打开合作创作/);
  assert.doesNotMatch(h.html(), /data-dash-type|类型筛选仅用于私人作品|没有找到匹配/);
  h.api.show('private');
  assert.match(h.html(), /<option value="all" selected>/);
  assert.match(h.html(), /打开长篇大纲/); assert.match(h.html(), /打开投稿流程/);
});
