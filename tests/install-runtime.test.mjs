import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, writeFile, readFile, mkdir, copyFile, readdir, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { installRuntime, renderInstallRuntime } from '../scripts/install-runtime.mjs';
import { imageFingerprint } from '../scripts/image-identity.mjs';

const fixture = () => ({ Config: { Env: ['NODE_ENV=production', 'HOST=0.0.0.0', 'PORT=4173', 'FLOWLINE_DATA_DIR=/app/data', 'FLOWLINE_PUBLIC_ORIGIN=http://localhost:4176', 'PATH=/do/not/copy', 'FLOWLINE_LLM_API_KEY=synthetic-$MISSING_FLOWLINE_TEST-${LITERAL}-$$-"quoted"-\\line\n中文'] }, HostConfig: { PortBindings: { '4173/tcp': [{ HostIp: '127.0.0.1', HostPort: '4176' }] } }, Mounts: [{ Destination: '/app/data', Type: 'volume', Name: 'flowline-local_flowline-data', RW: true }] });
const root = fileURLToPath(new URL('../', import.meta.url));

test('runtime export retains exact values and rejects public, dynamic or nonstandard listeners', () => {
  const input = fixture(), runtime = installRuntime(input);
  assert.equal(runtime.environment.FLOWLINE_LLM_API_KEY, input.Config.Env.at(-1).slice('FLOWLINE_LLM_API_KEY='.length));
  assert.equal(runtime.environment.PATH, undefined); assert.equal(runtime.ports[0].published, '4176');
  for (const host of ['', '0.0.0.0', '::', '192.168.0.1']) { const changed = fixture(); changed.HostConfig.PortBindings['4173/tcp'][0].HostIp = host; assert.throws(() => installRuntime(changed), /loopback/); }
  for (const port of ['', '0', '65536', '4176:4173', '4176\n', 'abc']) { const changed = fixture(); changed.HostConfig.PortBindings['4173/tcp'][0].HostPort = port; assert.throws(() => installRuntime(changed), /loopback/); }
  const extra = fixture(); extra.HostConfig.PortBindings['8080/tcp'] = [{ HostIp: '127.0.0.1', HostPort: '8080' }]; assert.throws(() => installRuntime(extra), /one TCP/);
  const duplicate = fixture(); duplicate.Config.Env.push('PORT=9999'); assert.throws(() => installRuntime(duplicate), /Duplicate/);
  const wrongPath = fixture(); wrongPath.Config.Env = wrongPath.Config.Env.map(item => item === 'FLOWLINE_DATA_DIR=/app/data' ? 'FLOWLINE_DATA_DIR=/elsewhere' : item); assert.throws(() => installRuntime(wrongPath), /manual upgrade/);
});

test('only the standard named data volume and optional tmp tmpfs permit automatic upgrade', () => {
  const normal = fixture(); normal.Mounts.push({ Destination: '/tmp', Type: 'tmpfs', RW: true }); normal.HostConfig.Tmpfs = { '/tmp': 'rw,size=64m' };
  assert.equal(installRuntime(normal).ports[0].published, '4176');
  for (const extra of [{ Destination: '/backups', Type: 'bind', Source: '/PRIVATE-PATH' }, { Destination: '/another-data', Type: 'volume', Name: 'extra-volume' }, { Destination: '/tmp', Type: 'bind', Source: '/PRIVATE-PATH' }]) {
    const custom = fixture(); custom.Mounts.push(extra); assert.throws(() => installRuntime(custom), /manual upgrade/);
  }
  for (const mounts of [undefined, [], [{ Destination: '/app/data', Type: 'bind', Source: '/PRIVATE-PATH', RW: true }], [{ ...fixture().Mounts[0], RW: false }]]) {
    const custom = fixture(); custom.Mounts = mounts; assert.throws(() => installRuntime(custom), /manual upgrade/);
  }
  const customTmpfs = fixture(); customTmpfs.HostConfig.Tmpfs = { '/backups': 'rw' }; assert.throws(() => installRuntime(customTmpfs), /manual upgrade/);
});

test('real Compose interpolation preserves dollar signs and overrides the default port with only 4176', async t => {
  const available = spawnSync('docker', ['compose', 'version'], { encoding: 'utf8' });
  if (available.status !== 0) { t.skip('Docker Compose plugin is unavailable'); return; }
  const dir = await mkdtemp(path.join(tmpdir(), 'flowline-runtime-compose-')); t.after(() => rm(dir, { recursive: true, force: true }));
  await copyFile(path.join(root, 'deploy/compose.release.yaml'), path.join(dir, 'compose.yaml'));
  await writeFile(path.join(dir, 'runtime.yaml'), renderInstallRuntime(fixture()));
  const result = JSON.parse(execFileSync('docker', ['compose', '-p', 'flowline-runtime-check', '-f', path.join(dir, 'compose.yaml'), '-f', path.join(dir, 'runtime.yaml'), 'config', '--format', 'json'], { cwd: dir, env: { ...process.env, FLOWLINE_IMAGE: 'synthetic:latest', FLOWLINE_PORT: '4173', FLOWLINE_PUBLIC_ORIGIN: 'http://localhost:4173', MISSING_FLOWLINE_TEST: 'must-not-interpolate', LITERAL: 'must-not-interpolate' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  // Compose config escapes dollars again so its output can itself be reused as YAML.
  assert.deepEqual(Object.fromEntries(Object.entries(result.services.app.environment).map(([key, value]) => [key, value.replaceAll('$$', '$')])), installRuntime(fixture()).environment);
  assert.equal(result.services.app.ports.length, 1); assert.equal(result.services.app.ports[0].published, '4176'); assert.equal(result.services.app.ports[0].host_ip, '127.0.0.1');
  const ipv6 = fixture(); ipv6.HostConfig.PortBindings['4173/tcp'][0].HostIp = '::1';
  await writeFile(path.join(dir, 'runtime.yaml'), renderInstallRuntime(ipv6));
  const v6 = JSON.parse(execFileSync('docker', ['compose', '-p', 'flowline-runtime-check', '-f', path.join(dir, 'compose.yaml'), '-f', path.join(dir, 'runtime.yaml'), 'config', '--format', 'json'], { cwd: dir, env: { ...process.env, FLOWLINE_IMAGE: 'synthetic:latest' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  assert.equal(v6.services.app.ports.length, 1); assert.equal(v6.services.app.ports[0].host_ip, '::1');
});

test('a real isolated container receives the original dollar, quote, newline and Unicode configuration', async t => {
  const available = spawnSync('docker', ['image', 'inspect', 'node:24-bookworm-slim'], { encoding: 'utf8' });
  if (available.status !== 0) { t.skip('Preinstalled Node Docker image is unavailable; no image is pulled by unit tests'); return; }
  const dir = await mkdtemp(path.join(tmpdir(), 'flowline-runtime-container-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const project = 'flowline-runtime-' + process.pid;
  // No mounts, no network and no published ports; run does not expose service ports.
  await writeFile(path.join(dir, 'compose.json'), JSON.stringify({ services: { app: { image: 'node:24-bookworm-slim', network_mode: 'none', read_only: true } } }));
  await writeFile(path.join(dir, 'runtime.yaml'), renderInstallRuntime(fixture()));
  const result = JSON.parse(execFileSync('docker', ['compose', '-p', project, '-f', path.join(dir, 'compose.json'), '-f', path.join(dir, 'runtime.yaml'), 'run', '--rm', '--no-deps', '--pull', 'never', '--entrypoint', 'node', 'app', '-e', 'process.stdout.write(JSON.stringify(Object.fromEntries(Object.entries(process.env).filter(([key])=>key.startsWith("FLOWLINE_")||["HOST","PORT","NODE_ENV"].includes(key)))))'], { cwd: dir, env: { ...process.env, MISSING_FLOWLINE_TEST: 'must-not-interpolate', LITERAL: 'must-not-interpolate' }, encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] }));
  assert.deepEqual(result, installRuntime(fixture()).environment);
});

async function installer(t, { fault = '', unsafeHost = false } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'flowline-installer-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const bundle = path.join(dir, 'bundle'), bin = path.join(dir, 'bin'), calls = path.join(dir, 'calls.jsonl');
  await mkdir(bundle); await mkdir(bin);
  const metadata = fixture(); if (unsafeHost) metadata.HostConfig.PortBindings['4173/tcp'][0].HostIp = '0.0.0.0';
  if (fault === 'custom_mount') metadata.Mounts.push({ Destination: '/backups', Type: 'bind', Source: '/PRIVATE-HOST-BACKUPS', RW: true });
  await writeFile(path.join(dir, 'inspect.json'), JSON.stringify(metadata));
  const image = { Os: 'linux', Architecture: 'arm64', RootFS: { Type: 'layers', Layers: ['sha256:' + 'b'.repeat(64)] }, Config: { User: 'node', Cmd: ['node', 'server.mjs'] } };
  const fingerprint = imageFingerprint(image);
  if (fault === 'fingerprint') image.Config.Cmd = ['node', 'different.mjs'];
  await writeFile(path.join(dir, 'image.json'), JSON.stringify(image));
  const files = { VERSION: '1.2.3\n', PLATFORM: 'arm64\n', IMAGE_FINGERPRINT: fingerprint + '\n', REVISION: 'a'.repeat(40) + '\n', 'image.tar.gz': 'synthetic image', 'compose.yaml': 'synthetic compose' };
  for (const [name, value] of Object.entries(files)) await writeFile(path.join(bundle, name), value);
  await copyFile(path.join(root, 'deploy/flowline.sh'), path.join(bundle, 'flowline.sh'));
  await writeFile(path.join(bundle, 'SHA256SUMS'), (await Promise.all([...Object.keys(files), 'flowline.sh'].map(async file => createHash('sha256').update(await readFile(path.join(bundle, file))).digest('hex') + '  ' + file + '\n'))).join(''));
  const helper = path.join(root, 'scripts/install-runtime.mjs');
  const identityHelper = path.join(root, 'scripts/image-identity.mjs');
  const mock = `#!/usr/bin/env node
const fs=require('node:fs'),cp=require('node:child_process');
const a=process.argv.slice(2);fs.appendFileSync(process.env.MOCK_CALLS,JSON.stringify(a)+'\\n');
const out=s=>process.stdout.write(s+'\\n');
if(a[0]==='compose'){if(a.includes('version'))out('v2.30.0');process.exit(0)}
if(a[0]==='info'){out('arm64');process.exit(0)}
if(a[0]==='ps'){out('old-container');process.exit(0)}
if(a[0]==='load')process.exit(0);
if(a[0]==='image'){out(a.at(-1).includes('json .}}')?fs.readFileSync(process.env.MOCK_IMAGE,'utf8'):a.at(-1).includes('revision')?'a'.repeat(40):'1.2.3');process.exit(0)}
if(a[0]==='inspect'){const f=a.at(-1);out(f.includes('json .}}')?fs.readFileSync(process.env.MOCK_INSPECT,'utf8'):f.includes('Mounts')?(f.includes('json')?'[]':'flowline-local_flowline-data'):'sha256:old');process.exit(0)}
if(a[0]==='run'&&a.includes('scripts/install-runtime.mjs')){const r=cp.spawnSync(process.execPath,[${JSON.stringify(helper)}],{input:fs.readFileSync(0),encoding:'utf8'});process.stdout.write(r.stdout);process.stderr.write(r.stderr);process.exit(r.status)}
if(a[0]==='run'&&a.includes('scripts/image-identity.mjs')){const r=cp.spawnSync(process.execPath,[${JSON.stringify(identityHelper)}],{input:fs.readFileSync(0),encoding:'utf8'});process.stdout.write(r.stdout);process.stderr.write(r.stderr);process.exit(r.status)}
if(a[0]==='run'&&a.includes('scripts/backup-set.mjs')){if(process.env.MOCK_FAULT==='verify')process.exit(1);out('{"ok":true}');process.exit(0)}
if(a[0]==='exec'&&a.includes('scripts/backup.mjs')){if(process.env.MOCK_FAULT==='backup')process.exit(1);out('backup complete');process.exit(0)}
if(a[0]==='exec'){if(a.some(s=>s.includes('mkdtempSync')))out('/app/data/backups/upgrade-Abc123');process.exit(0)}
if(a[0]==='cp'){fs.writeFileSync(a.at(-1),'synthetic backup');process.exit(0)}
process.stderr.write('Unexpected Docker command');process.exit(1);
`;
  await writeFile(path.join(bin, 'docker'), mock, { mode: 0o755 });
  const result = spawnSync('sh', [path.join(bundle, 'flowline.sh'), 'upgrade'], { cwd: dir, env: { ...process.env, PATH: bin + path.delimiter + process.env.PATH, FLOWLINE_PROJECT: 'flowline-local', FLOWLINE_BACKUP_DIR: '', MOCK_CALLS: calls, MOCK_INSPECT: path.join(dir, 'inspect.json'), MOCK_IMAGE: path.join(dir, 'image.json'), MOCK_FAULT: fault }, encoding: 'utf8' });
  return { dir, bundle, result, calls: (await readFile(calls, 'utf8')).trim().split('\n').map(JSON.parse) };
}

test('upgrade verifies a sibling backup, cleans only its temporary snapshot, then recreates with saved runtime', async t => {
  const run = await installer(t); assert.equal(run.result.status, 0, run.result.stderr);
  const backup = run.calls.find(args => args.includes('scripts/backup.mjs')); assert.equal(backup.at(-1), '/app/data/backups/upgrade-Abc123/flowline.sqlite');
  const verify = run.calls.findIndex(args => args.includes('scripts/backup-set.mjs'));
  const cleanup = run.calls.findIndex(args => args.some(value => value.includes('fs.rmdirSync')));
  const recreate = run.calls.findIndex(args => args[0] === 'compose' && args.includes('up'));
  assert.ok(verify >= 0 && cleanup > verify && recreate > cleanup); assert.equal(run.calls[cleanup].at(-1), '/app/data/backups/upgrade-Abc123');
  const cleanupScript = run.calls[cleanup][run.calls[cleanup].indexOf('-e') + 1];
  assert.match(cleanupScript, /"flowline\.sqlite-wal","flowline\.sqlite-shm"/);
  assert.ok(!cleanupScript.includes('recursive:true')); assert.ok(!cleanupScript.includes('"/app/data/flowline.sqlite"'));
  assert.ok(run.calls[recreate].includes('runtime.yaml')); assert.match(await readFile(path.join(run.bundle, 'runtime.yaml'), 'utf8'), /!override/);
  assert.equal((await readdir(path.join(run.dir, 'flowline-backups'))).length, 1);
  assert.ok(!run.result.stdout.includes('synthetic-$'));
});

for (const fault of ['backup', 'verify', 'unsafe_binding', 'custom_mount', 'fingerprint']) test(`upgrade ${fault} failure never cleans the temporary snapshot or recreates the container`, async t => {
  const run = await installer(t, { fault, unsafeHost: fault === 'unsafe_binding' }); assert.notEqual(run.result.status, 0);
  assert.ok(!run.calls.some(args => args[0] === 'compose' && args.includes('up')));
  assert.ok(!run.calls.some(args => args.some(value => value.includes('fs.rmdirSync'))));
  if (['unsafe_binding', 'custom_mount', 'fingerprint'].includes(fault)) assert.ok(!run.calls.some(args => args.includes('scripts/backup.mjs')));
  if (fault === 'custom_mount') { assert.match(run.result.stderr, /manual upgrade/); assert.ok(!run.result.stderr.includes('/PRIVATE-HOST-BACKUPS')); }
});

test('real temporary-backup cleanup removes legacy WAL sidecars while preserving the live database and other backups', async t => {
  const available = spawnSync('docker', ['image', 'inspect', 'node:24-bookworm-slim'], { encoding: 'utf8' });
  if (available.status !== 0) { t.skip('Preinstalled Node Docker image is unavailable'); return; }
  const run = await installer(t), cleanup = run.calls.find(args => args.some(value => value.includes('fs.rmdirSync')));
  const script = cleanup[cleanup.indexOf('-e') + 1], data = path.join(run.dir, 'isolated-data');
  await mkdir(path.join(data, 'backups', 'upgrade-Abc123'), { recursive: true });
  for (const name of ['flowline.sqlite', 'flowline.sqlite-wal', 'flowline.sqlite-shm']) await writeFile(path.join(data, name), 'live-' + name);
  await writeFile(path.join(data, 'backups', 'keep.sqlite'), 'other backup');
  for (const name of ['flowline.sqlite', 'flowline.sqlite-wal', 'flowline.sqlite-shm', 'flowline.sqlite.model-config-key', 'flowline.sqlite.manifest.json']) await writeFile(path.join(data, 'backups', 'upgrade-Abc123', name), 'temporary');
  execFileSync('docker', ['run', '--rm', '--network', 'none', '--read-only', '-v', `${data}:/app/data`, 'node:24-bookworm-slim', 'node', '-e', script, '/app/data/backups/upgrade-Abc123'], { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] });
  assert.deepEqual(await readdir(path.join(data, 'backups')), ['keep.sqlite']);
  for (const name of ['flowline.sqlite', 'flowline.sqlite-wal', 'flowline.sqlite-shm']) assert.equal(await readFile(path.join(data, name), 'utf8'), 'live-' + name);
});
