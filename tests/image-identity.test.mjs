import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { imageFingerprint, imageConfigFingerprint } from '../scripts/image-identity.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const cli = path.join(root, 'scripts/image-identity.mjs');
const fixture = () => ({ Os: 'linux', Architecture: 'arm64', RootFS: { Type: 'layers', Layers: ['sha256:' + 'a'.repeat(64), 'sha256:' + 'b'.repeat(64)] }, Config: { User: 'node', WorkingDir: '/app', Cmd: ['node', 'server.mjs'], Env: ['A=first', 'A=second'], Labels: { revision: 'test', version: '1.3.1' }, Healthcheck: { Test: ['CMD', 'node', 'health.mjs'], Interval: 15000000000 } } });
const reordered = value => Array.isArray(value) ? value.map(reordered) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).reverse().map(key => [key, reordered(value[key])])) : value;

test('image content fingerprint ignores outer Engine identity but preserves all runtime configuration', () => {
  const source = fixture(), expected = imageFingerprint(source); assert.match(expected, /^sha256:[a-f0-9]{64}$/);
  assert.equal(imageFingerprint(reordered(source)), expected);
  assert.equal(imageFingerprint({ ...source, Id: 'sha256:' + '1'.repeat(64), Descriptor: { digest: 'sha256:' + '2'.repeat(64) }, RepoTags: ['other:tag'], Created: 'different', Metadata: { LastTagTime: 'later' } }), expected);
  for (const change of [m => { m.Os = 'freebsd'; }, m => { m.Architecture = 'amd64'; }, m => { m.RootFS.Layers.reverse(); }, m => { m.RootFS.Layers[0] = 'sha256:' + 'c'.repeat(64); }, m => { m.Config.Cmd.reverse(); }, m => { m.Config.Env.reverse(); }, m => { m.Config.User = 'root'; }, m => { m.Config.Labels.revision = 'changed'; }, m => { m.Config.Healthcheck.Interval++; }, m => { m.Config.NewRuntimeField = true; }]) {
    const changed = fixture(); change(changed); assert.notEqual(imageFingerprint(changed), expected);
  }
});

test('missing legacy defaults equal explicit defaults while all non-default values remain significant', () => {
  const defaults = { Hostname: '', Domainname: '', AttachStdin: false, AttachStdout: false, AttachStderr: false, Tty: false, OpenStdin: false, StdinOnce: false, Image: '', Volumes: null, OnBuild: null };
  const nonDefaults = { Hostname: 'custom-host', Domainname: 'example.test', AttachStdin: true, AttachStdout: true, AttachStderr: true, Tty: true, OpenStdin: true, StdinOnce: true, Image: 'parent:tag', Volumes: { '/data': {} }, OnBuild: ['RUN true'] };
  const source = fixture(), original = structuredClone(source), expected = imageFingerprint(source);
  assert.equal(imageFingerprint({ ...source, Config: { ...defaults, ...source.Config } }), expected);
  for (const [field, value] of Object.entries(defaults)) {
    assert.equal(imageFingerprint({ ...source, Config: { ...source.Config, [field]: value } }), expected, field + ' default');
    assert.notEqual(imageFingerprint({ ...source, Config: { ...defaults, ...source.Config, [field]: nonDefaults[field] } }), expected, field + ' explicit value');
  }
  assert.deepEqual(source, original, 'fingerprinting must not mutate caller metadata');
  assert.notEqual(imageFingerprint({ ...source, Config: { ...source.Config, UnknownRuntimeField: null } }), expected);
  const onBuild = { ...source, Config: { ...source.Config, OnBuild: ['RUN first', 'RUN second'] } };
  const before = imageFingerprint(onBuild); onBuild.Config.OnBuild.reverse(); assert.notEqual(imageFingerprint(onBuild), before);
});

test('raw docker save config uses the same complete fingerprint as inspect metadata', () => {
  const source = fixture(), raw = { os: source.Os, architecture: source.Architecture, rootfs: { type: source.RootFS.Type, diff_ids: source.RootFS.Layers }, config: source.Config, created: 'outer timestamp', history: [{ created_by: 'outer build metadata' }] };
  assert.equal(imageConfigFingerprint(raw), imageFingerprint(source));
  assert.equal(imageConfigFingerprint(reordered(raw)), imageFingerprint(source));
  const changed = structuredClone(raw); changed.config.Env.reverse(); assert.notEqual(imageConfigFingerprint(changed), imageConfigFingerprint(raw));
  for (const invalid of [null, [], {}, { ...raw, rootfs: null }, { ...raw, config: null }, { ...raw, rootfs: { ...raw.rootfs, diff_ids: ['invalid'] } }]) assert.throws(() => imageConfigFingerprint(invalid), /Invalid/);
});

test('CLI consumes one bounded inspect object, emits only a digest, and does not leak invalid input', () => {
  const valid = spawnSync(process.execPath, [cli], { input: JSON.stringify(fixture()), encoding: 'utf8' });
  assert.equal(valid.status, 0); assert.equal(valid.stdout, imageFingerprint(fixture()) + '\n'); assert.equal(valid.stderr, '');
  for (const input of ['{"Env":["SECRET-KEY"]', JSON.stringify([fixture()]), JSON.stringify({ ...fixture(), Os: 123 }), JSON.stringify({ ...fixture(), RootFS: { Type: 'layers', Layers: ['SECRET-KEY'] } }), JSON.stringify({ ...fixture(), Config: { Env: ['SECRET-KEY-' + 'a'.repeat(512 * 1024)] } })]) {
    const invalid = spawnSync(process.execPath, [cli], { input, encoding: 'utf8' });
    assert.notEqual(invalid.status, 0); assert.equal(invalid.stdout, ''); assert.doesNotMatch(invalid.stderr, /SECRET-KEY|SyntaxError| at /); assert.match(invalid.stderr, /invalid or oversized/);
  }
  assert.throws(() => imageFingerprint({ ...fixture(), Config: { value: undefined } }), /Invalid/);
  assert.throws(() => imageFingerprint({ ...fixture(), Config: { value: Infinity } }), /Invalid/);
});
