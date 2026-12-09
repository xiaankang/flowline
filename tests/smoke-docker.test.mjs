import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { smokeTarget, validateSmokeRuntime } from '../scripts/smoke-docker.mjs';

const root = path.resolve('/tmp/flowline-smoke-target-tests');
const target = smokeTarget({ FLOWLINE_SMOKE_PROJECT: 'flowline-dashboard-v11-uat', FLOWLINE_SMOKE_PORT: '4182', FLOWLINE_SMOKE_OUTPUT: 'output/dashboard-v1.1/http' }, root);
function metadata() {
  return {
    labels: { 'com.docker.compose.project': target.project, 'com.docker.compose.service': 'app' },
    ports: { '4173/tcp': [{ HostIp: '127.0.0.1', HostPort: '4182' }] },
    mounts: [{ Type: 'volume', Name: target.project + '_flowline-data', Destination: '/app/data' }],
    running: true, startedAt: '2026-12-09T00:00:00.000Z',
  };
}

test('Docker smoke defaults retain CI target and dedicated override stays in the ignored output directory', () => {
  assert.deepEqual(smokeTarget({}, root), { project: 'flowline-uat', port: 4176, origin: 'http://localhost:4176', output: path.join(root, 'output/local-docker-20261207') });
  assert.equal(target.origin, 'http://localhost:4182'); assert.equal(target.output, path.join(root, 'output/dashboard-v1.1/http'));
});

test('Docker smoke rejects the normal local service, protected port and external artifact directories', () => {
  for (const env of [
    { FLOWLINE_SMOKE_PROJECT: 'flowline-local' }, { FLOWLINE_SMOKE_PROJECT: 'unrelated-uat' },
    { FLOWLINE_SMOKE_PORT: '4173' }, { FLOWLINE_SMOKE_PORT: '80' }, { FLOWLINE_SMOKE_PORT: '65536' }, { FLOWLINE_SMOKE_PORT: '4182.5' },
    { FLOWLINE_SMOKE_OUTPUT: '../private' }, { FLOWLINE_SMOKE_OUTPUT: 'output/../../private' }, { FLOWLINE_SMOKE_OUTPUT: 'output' },
  ]) assert.throws(() => smokeTarget(env, root), /Refusing/);
});

test('Docker smoke accepts only one loopback binding and its exact project-owned named volume', () => {
  assert.deepEqual(validateSmokeRuntime(metadata(), target), { startedAt: '2026-12-09T00:00:00.000Z', volume: target.project + '_flowline-data' });
  const mutations = [
    value => { value.labels['com.docker.compose.project'] = 'flowline-local'; },
    value => { value.labels['com.docker.compose.service'] = 'worker'; },
    value => { value.ports['4173/tcp'][0].HostIp = '0.0.0.0'; },
    value => { value.ports['4173/tcp'][0].HostPort = '4173'; },
    value => { value.ports['4173/tcp'].push({ HostIp: '0.0.0.0', HostPort: '4183' }); },
    value => { value.mounts[0].Name = 'flowline-local_flowline-data'; },
    value => { value.mounts[0].Type = 'bind'; },
    value => { value.mounts = []; },
    value => { value.running = false; },
    value => { value.startedAt = 'unknown'; },
  ];
  for (const mutate of mutations) { const candidate = metadata(); mutate(candidate); assert.throws(() => validateSmokeRuntime(candidate, target), /Refusing/); }
});
