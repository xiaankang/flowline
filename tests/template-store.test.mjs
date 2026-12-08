import test from 'node:test';
import assert from 'node:assert/strict';
import { createDiagram, createNode, clone, validateDiagram } from '../dist/model.js';
import { createTemplateStore, instantiateTemplate } from '../dist/template-store.js';

const KEY = 'flowline.templates.v1';
function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    writes: 0,
    quota: false,
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) {
      if (this.quota) { const error = new Error('quota'); error.name = 'QuotaExceededError'; throw error; }
      this.writes++;
      values.set(key, value);
    },
  };
}
function smallDiagram() {
  const diagram = createDiagram('blank');
  diagram.name = '测试画布';
  diagram.nodes.push(createNode('diamond', 25, 40, { label: '是否继续？', fill: '#ffeeaa' }));
  return diagram;
}

test('saved templates are snapshots independent of source, save result, and list results', () => {
  const storage = memoryStorage({ 'flowline.workspace.v1': 'workspace remains untouched' });
  const store = createTemplateStore(storage), diagram = createDiagram('flow');
  const original = clone(diagram);
  const saved = store.save(diagram, { name: '  我的发布流程  ', description: '  审核再发布  ' });
  assert.equal(saved.name, '我的发布流程'); assert.equal(saved.description, '审核再发布');
  assert.deepEqual(saved.diagram, original);
  diagram.nodes[0].label = '已修改源图'; diagram.edges[0].color = '#112233';
  saved.diagram.nodes[1].label = '修改返回值';
  const listed = store.list(); listed[0].diagram.nodes.splice(0, 1); listed[0].name = '修改列表';
  assert.deepEqual(store.list()[0].diagram, original);
  assert.equal(store.list()[0].name, '我的发布流程');
  assert.equal(storage.getItem('flowline.workspace.v1'), 'workspace remains untouched');
});

test('instances have fresh graph IDs, remapped edges, preserved style/geometry, and no shared objects', () => {
  const template = createDiagram('mind'), before = clone(template);
  const first = instantiateTemplate(template, { name: '  我的新导图  ' });
  const second = instantiateTemplate(template);
  assert.equal(first.name, '我的新导图'); assert.equal(second.name, template.name); assert.equal(first.kind, template.kind);
  const allIds = diagram => [diagram.id, ...diagram.nodes.map(node => node.id), ...diagram.edges.map(edge => edge.id)];
  const oldIds = new Set(allIds(template)), firstIds = new Set(allIds(first));
  assert.ok(allIds(first).every(id => !oldIds.has(id)));
  assert.ok(allIds(second).every(id => !oldIds.has(id) && !firstIds.has(id)));
  assert.equal(firstIds.size, allIds(first).length);
  const map = new Map(template.nodes.map((node, i) => [node.id, first.nodes[i].id]));
  template.nodes.forEach((node, i) => {
    const { id, ...rest } = node, { id: newId, ...actual } = first.nodes[i];
    assert.deepEqual(actual, rest);
  });
  template.edges.forEach((edge, i) => {
    assert.equal(first.edges[i].source, map.get(edge.source)); assert.equal(first.edges[i].target, map.get(edge.target));
    const { id, source, target, ...rest } = edge, { id: newId, source: newSource, target: newTarget, ...actual } = first.edges[i];
    assert.deepEqual(actual, rest);
  });
  assert.doesNotThrow(() => validateDiagram(first)); assert.doesNotThrow(() => validateDiagram(second));
  first.nodes[0].label = '只改第一个实例'; first.edges[0].label = '独立连线';
  assert.deepEqual(template, before); assert.deepEqual(second.nodes.map(node => node.label), before.nodes.map(node => node.label));
});

test('name, description, empty diagram and broken graph validation reject before writing', () => {
  const storage = memoryStorage(), store = createTemplateStore(storage), diagram = smallDiagram();
  for (const name of [undefined, '', '   ', '字'.repeat(81)]) assert.throws(() => store.save(diagram, { name }), /模板名称/);
  assert.throws(() => store.save(diagram, { name: '有效名称', description: '字'.repeat(201) }), /模板说明/);
  assert.throws(() => store.save(createDiagram('blank'), { name: '空图' }), /空白画布/);
  const invalid = createDiagram('flow'); invalid.edges[0].source = 'missing';
  assert.throws(() => instantiateTemplate(invalid), /不存在/);
  assert.throws(() => instantiateTemplate(diagram, { name: '   ' }), /文件名称/);
  assert.throws(() => instantiateTemplate(diagram, { name: '字'.repeat(121) }), /文件名称/);
  assert.equal(storage.writes, 0); assert.equal(storage.getItem(KEY), null);
});

test('each mutation rereads current storage and never writes the workspace key', () => {
  const storage = memoryStorage({ 'flowline.workspace.v1': 'unchanged' });
  const firstStore = createTemplateStore(storage), secondStore = createTemplateStore(storage), diagram = smallDiagram();
  const first = firstStore.save(diagram, { name: '窗口一' });
  const second = secondStore.save(diagram, { name: '窗口二' });
  assert.deepEqual(firstStore.list().map(entry => entry.id), [first.id, second.id]);
  assert.equal(firstStore.remove(first.id), true);
  assert.deepEqual(secondStore.list().map(entry => entry.id), [second.id]);
  const writes = storage.writes;
  assert.equal(secondStore.remove('missing-id'), false); assert.equal(storage.writes, writes);
  assert.equal(storage.getItem('flowline.workspace.v1'), 'unchanged');
});

test('capacity is enforced at 30 and list performs no writes', () => {
  const storage = memoryStorage(), store = createTemplateStore(storage), diagram = smallDiagram();
  for (let i = 0; i < 30; i++) store.save(diagram, { name: `模板 ${i}` });
  const before = storage.getItem(KEY), writes = storage.writes;
  assert.equal(store.list().length, 30); assert.equal(storage.writes, writes);
  assert.throws(() => store.save(diagram, { name: '第31份' }), /30/);
  assert.equal(storage.getItem(KEY), before); assert.equal(storage.writes, writes);
});

test('corrupt, unsupported, duplicate, or over-capacity libraries are preserved byte-for-byte', () => {
  const seed = memoryStorage(), seedStore = createTemplateStore(seed);
  seedStore.save(smallDiagram(), { name: '有效模板' });
  const valid = JSON.parse(seed.getItem(KEY));
  const damaged = [
    '{invalid JSON',
    JSON.stringify({ ...valid, version: 2 }),
    JSON.stringify({ version: 1 }),
    JSON.stringify({ version: 1, templates: [valid.templates[0], valid.templates[0]] }),
    JSON.stringify({ version: 1, templates: Array.from({ length: 31 }, (_, index) => ({ ...valid.templates[0], id: `template-${index}` })) }),
    JSON.stringify({ version: 1, templates: [{ ...valid.templates[0], kind: 'mind' }] }),
    JSON.stringify({ version: 1, templates: [{ ...valid.templates[0], createdAt: 'not-a-date' }] }),
    JSON.stringify({ version: 1, templates: [{ ...valid.templates[0], diagram: { ...valid.templates[0].diagram, nodes: [] } }] }),
  ];
  for (const raw of damaged) {
    const storage = memoryStorage({ [KEY]: raw }), store = createTemplateStore(storage);
    assert.throws(() => store.list(), /原有数据已保留/);
    assert.throws(() => store.save(smallDiagram(), { name: '不能覆盖' }), /原有数据已保留/);
    assert.throws(() => store.remove('missing'), /原有数据已保留/);
    assert.equal(storage.getItem(KEY), raw); assert.equal(storage.writes, 0);
  }
});

test('quota failures leave prior library intact on both save and remove', () => {
  const storage = memoryStorage(), store = createTemplateStore(storage), diagram = smallDiagram();
  const saved = store.save(diagram, { name: '已保存模板' });
  const before = storage.getItem(KEY), oldList = store.list();
  storage.quota = true;
  assert.throws(() => store.save(diagram, { name: '新模板' }), /存储空间不足.*未修改/);
  assert.throws(() => store.remove(saved.id), /存储空间不足.*未修改/);
  assert.equal(storage.getItem(KEY), before); assert.deepEqual(store.list(), oldList);
  assert.equal(store.remove('missing'), false);
});

test('read permission failures are explicit and never attempt writes', () => {
  let writes = 0;
  const store = createTemplateStore({ getItem() { throw new Error('Access denied'); }, setItem() { writes++; } });
  assert.throws(() => store.list(), /无法读取模板库.*存储权限/);
  assert.throws(() => store.save(smallDiagram(), { name: '模板' }), /无法读取模板库.*存储权限/);
  assert.throws(() => store.remove('any'), /无法读取模板库.*存储权限/);
  assert.equal(writes, 0);
});
