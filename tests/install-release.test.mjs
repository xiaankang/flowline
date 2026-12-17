import test from 'node:test';
import assert from 'node:assert/strict';
import { truncate, mkdtemp, writeFile, readFile, copyFile, rm, chmod, mkdir, symlink, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { releaseIdentity, sha256, archiveConfigPath, releaseConfigFingerprint, archiveImageFingerprint } from '../scripts/package-release.mjs';
import { imageConfigFingerprint } from '../scripts/image-identity.mjs';
import { desktopAssets, installerNames, recordInstaller } from '../desktop/publish.mjs';
import { releaseAssets, uploadReleaseAssets } from '../scripts/publish-release-assets.mjs';

const sha = 'a'.repeat(40), version = '1.3.2';
async function temporary(t) { const dir = await mkdtemp(path.join(os.tmpdir(), 'flowline-release-test-')); t.after(() => rm(dir, { recursive: true, force: true })); return dir; }
const archiveFiles = ['VERSION', 'REVISION', 'PLATFORM', 'IMAGE_FINGERPRINT', 'flowline.sh', 'compose.yaml', 'image.tar.gz'];
async function packFixture(dir, arch, { checksumMembers = true, duplicate = false, releaseVersion = version } = {}) {
  const { name } = releaseIdentity(releaseVersion, sha, arch), folder = path.join(dir, name), archive = name + '.tar.gz';
  if (checksumMembers) await writeFile(path.join(folder, 'SHA256SUMS'), (await Promise.all(archiveFiles.map(async file => `${await sha256(path.join(folder, file))}  ${file}\n`))).join(''));
  const tar = spawnSync('tar', ['-czf', path.join(dir, archive), '-C', dir, name, ...(duplicate ? [name + '/VERSION'] : [])], { encoding: 'utf8' });
  assert.equal(tar.status, 0, tar.stderr);
  await writeFile(path.join(dir, archive + '.sha256'), `${await sha256(path.join(dir, archive))}  ${archive}\n`);
}
async function fixture(t, releaseVersion = version) {
  const dir = await temporary(t);
  for (const arch of ['amd64', 'arm64']) {
    const { name } = releaseIdentity(releaseVersion, sha, arch), folder = path.join(dir, name);
    await mkdir(folder);
    const values = { VERSION: releaseVersion, REVISION: sha, PLATFORM: arch, IMAGE_FINGERPRINT: 'sha256:' + 'c'.repeat(64), 'flowline.sh': '#!/bin/sh\nexit 0', 'compose.yaml': 'services: {}', 'image.tar.gz': 'synthetic image for archive validation' };
    for (const [file, value] of Object.entries(values)) await writeFile(path.join(folder, file), value + '\n');
    await packFixture(dir, arch, { releaseVersion });
  }
  return dir;
}
test('release identity rejects shell/path injection and unknown architectures', () => {
  assert.equal(releaseIdentity(version, sha, 'arm64').image, 'flowline:1.3.2-arm64');
  for (const args of [['../1', sha, 'arm64'], [version, 'HEAD', 'arm64'], [version, sha, 'x64']]) assert.throws(() => releaseIdentity(...args));
});
test('Docker save config paths require exactly one image and a digest-addressed member', () => {
  const legacy = 'c'.repeat(64) + '.json', oci = 'blobs/sha256/' + 'd'.repeat(64);
  assert.equal(archiveConfigPath([{ Config: legacy }]), legacy);
  assert.equal(archiveConfigPath([{ Config: oci }]), oci);
  for (const manifest of [null, {}, [], [{ Config: legacy }, { Config: oci }], [null], [[]], [{}], [{ Config: 1 }]]) assert.throws(() => archiveConfigPath(manifest), /one image/);
  for (const Config of ['../' + legacy, '/' + legacy, './' + legacy, 'blobs/sha256/../' + legacy, 'blobs\\sha256\\' + 'c'.repeat(64), 'manifest.json', 'c'.repeat(63) + '.json', 'C'.repeat(64) + '.json', legacy + '\n', oci + '\r\n']) assert.throws(() => archiveConfigPath([{ Config }]), /safe config path/);
});
const savedConfig = () => ({ os: 'linux', architecture: 'arm64', rootfs: { type: 'layers', diff_ids: ['sha256:' + 'd'.repeat(64)] }, config: { Env: ['NODE_ENV=production'], User: 'node', Labels: { 'org.opencontainers.image.version': version, 'org.opencontainers.image.revision': sha } } });
test('saved raw config must match the release platform, version and exact commit before fingerprinting', () => {
  const expected = { version, revision: sha, arch: 'arm64' }, config = savedConfig();
  assert.equal(releaseConfigFingerprint(config, expected), imageConfigFingerprint(config));
  for (const changed of [null, { ...config, os: 'windows' }, { ...config, architecture: 'amd64' }, { ...config, config: { ...config.config, Labels: {} } }, { ...config, config: { ...config.config, Labels: { ...config.config.Labels, 'org.opencontainers.image.version': '0.0.1' } } }, { ...config, config: { ...config.config, Labels: { ...config.config.Labels, 'org.opencontainers.image.revision': 'b'.repeat(40) } } }]) assert.throws(() => releaseConfigFingerprint(changed, expected), /release commit\/version\/platform/);
  assert.throws(() => releaseConfigFingerprint({ ...config, rootfs: {} }, expected), /Invalid Docker image metadata/);
});
test('fingerprint reads bounded raw config from real legacy and OCI tar archives without extracting paths', async t => {
  const dir = await temporary(t), expected = { version, revision: sha, arch: 'arm64' }, config = savedConfig();
  const bytes = JSON.stringify(config), digest = createHash('sha256').update(bytes).digest('hex');
  async function archive(member, content = bytes) {
    const source = path.join(dir, 'source'); await mkdir(path.dirname(path.join(source, member)), { recursive: true });
    await writeFile(path.join(source, member), content);
    await writeFile(path.join(source, 'manifest.json'), JSON.stringify([{ Config: member, RepoTags: ['flowline:' + version + '-arm64'], Layers: [] }]));
    const filename = path.join(dir, 'image.tar');
    const packed = spawnSync('tar', ['-cf', filename, '-C', source, 'manifest.json', member], { encoding: 'utf8' });
    assert.equal(packed.status, 0, packed.stderr); return filename;
  }
  for (const member of [digest + '.json', 'blobs/sha256/' + digest]) assert.equal(archiveImageFingerprint(await archive(member), expected), imageConfigFingerprint(config));
  assert.throws(() => archiveImageFingerprint(path.join(dir, 'missing.tar'), expected), /Cannot read bounded/);
  const mismatched = await archive('0'.repeat(64) + '.json');
  assert.throws(() => archiveImageFingerprint(mismatched, expected), /does not match its digest path/);
  const oversized = JSON.stringify({ ...config, unused: 'x'.repeat(512 * 1024) }), oversizedDigest = createHash('sha256').update(oversized).digest('hex');
  const largeArchive = await archive(oversizedDigest + '.json', oversized);
  assert.throws(() => archiveImageFingerprint(largeArchive, expected), /Cannot read bounded/);
});
test('both installation archives must be complete and checksummed before network writes', async t => {
  const dir = await fixture(t);
  assert.equal((await releaseAssets(dir, version, sha)).length, 4);
  await writeFile(path.join(dir, `flowline-v${version}-linux-arm64.tar.gz`), 'corrupted');
  let calls = 0;
  await assert.rejects(uploadReleaseAssets({ version, sha }, dir, { fetchImpl: () => { calls++; } }), /checksum/);
  assert.equal(calls, 0);
});
test('recomputed outer checksums cannot publish a bundle from another commit, version or architecture', async t => {
  for (const [field, value] of [['REVISION', 'b'.repeat(40)], ['VERSION', '0.1.0'], ['PLATFORM', 'amd64'], ['IMAGE_FINGERPRINT', 'not-an-image-fingerprint']]) {
    const dir = await fixture(t), folder = path.join(dir, `flowline-v${version}-linux-arm64`);
    await writeFile(path.join(folder, field), value + '\n');
    // Model an archive renamed to the expected release with all checksums refreshed.
    await packFixture(dir, 'arm64');
    let calls = 0;
    await assert.rejects(uploadReleaseAssets({ version, sha }, dir, { fetchImpl: () => { calls++; } }), /metadata does not match/);
    assert.equal(calls, 0);
  }
});
test('archive member tampering and incomplete checksum manifests fail before publication', async t => {
  const dir = await fixture(t), folder = path.join(dir, `flowline-v${version}-linux-arm64`);
  await writeFile(path.join(folder, 'image.tar.gz'), 'changed image');
  await packFixture(dir, 'arm64', { checksumMembers: false });
  await assert.rejects(releaseAssets(dir, version, sha), /member checksum mismatch/);
  await writeFile(path.join(folder, 'SHA256SUMS'), `${await sha256(path.join(folder, 'VERSION'))}  VERSION\n`);
  await packFixture(dir, 'arm64', { checksumMembers: false });
  await assert.rejects(releaseAssets(dir, version, sha), /SHA256SUMS is incomplete/);
});
test('new release archives require the portable image fingerprint instead of an engine image id', async t => {
  const dir = await fixture(t), folder = path.join(dir, `flowline-v${version}-linux-arm64`);
  await copyFile(path.join(folder, 'IMAGE_FINGERPRINT'), path.join(folder, 'IMAGE_ID'));
  await unlink(path.join(folder, 'IMAGE_FINGERPRINT'));
  await packFixture(dir, 'arm64', { checksumMembers: false });
  await assert.rejects(releaseAssets(dir, version, sha), /missing, duplicate or unexpected paths/);
});
test('archive inventory rejects extra paths, duplicate members and links without extracting files', async t => {
  const dir = await fixture(t), folder = path.join(dir, `flowline-v${version}-linux-arm64`);
  await writeFile(path.join(folder, 'unexpected.txt'), 'must not publish');
  await packFixture(dir, 'arm64');
  await assert.rejects(releaseAssets(dir, version, sha), /unexpected paths/);
  await unlink(path.join(folder, 'unexpected.txt'));
  await packFixture(dir, 'arm64', { duplicate: true });
  await assert.rejects(releaseAssets(dir, version, sha), /duplicate/);
  const protectedFile = path.join(dir, 'protected-file'); await writeFile(protectedFile, 'untouched');
  await unlink(path.join(folder, 'flowline.sh')); await symlink(protectedFile, path.join(folder, 'flowline.sh'));
  await packFixture(dir, 'arm64', { checksumMembers: false });
  await assert.rejects(releaseAssets(dir, version, sha), /regular files/);
  assert.equal(await readFile(protectedFile, 'utf8'), 'untouched');
});
for (const [version, count] of [['1.8.0', 4], ['2.0.1', 4], ['2.0.0', 10]]) test(`v${version} publishes exactly ${count} assets, verifies retries and never overwrites`, async t => {
  const dir = await fixture(t, version), assets = await releaseAssets(dir, version, sha);
  const tag = 'v' + version;
  const plan = { repository: 'example/flowline', sha, version, tag, name: 'Flowline ' + tag, body: 'Release notes', commitTitle: 'release: ' + tag };
  const release = { id: 42, target_commitish: sha, tag_name: plan.tag, name: plan.name, body: plan.body, draft: false, prerelease: false };
  let posted = 0;
  const published = [];
  const fetchImpl = async (url, options = {}) => {
    const route = new URL(url).pathname;
    if (route.endsWith('/git/ref/heads/main')) return Response.json({ ref: 'refs/heads/main', object: { type: 'commit', sha } });
    if (route.endsWith('/git/ref/tags/' + tag)) return Response.json({ ref: 'refs/tags/' + tag, object: { type: 'commit', sha } });
    if (route.endsWith('/commits/' + sha)) return Response.json({ sha, commit: { message: plan.commitTitle } });
    if (route.endsWith('/releases/tags/' + tag)) return Response.json(release);
    if (options.method === 'POST') {
      posted++;
      const name = new URL(url).searchParams.get('name'), expected = assets.find(asset => asset.name === name);
      assert.equal(options.body.size, expected.size);
      const actual = { name, size: expected.size, digest: expected.digest, state: 'uploaded' };
      published.push(actual); return Response.json(actual);
    }
    if (route.endsWith('/releases/42/assets')) return Response.json(published);
    throw new Error('Unexpected GitHub request');
  };
  const options = { token: 'test-token', fetchImpl };
  const offline = { token: 'test-token', fetchImpl: () => { throw new Error('premature request'); } };
  await assert.rejects(uploadReleaseAssets({ ...plan, scope: count === 10 ? 'docker' : 'full' }, dir, offline), /scope/);
  if (count === 10) {
    await assert.rejects(uploadReleaseAssets(plan, dir, offline), /ENOENT/);
    for (const name of installerNames(version)) {
      await writeFile(path.join(dir, name), 'test');
      await truncate(path.join(dir, name), 10_000_000);
      await recordInstaller(dir, name, version, sha);
    }
    assets.push(...await desktopAssets(dir, version, sha));
  } else if (version === '2.0.1') {
    // An old or partial installer in the download directory must never get picked up.
    await writeFile(path.join(dir, installerNames(version)[0]), 'stale');
  }
  const uploaded = await uploadReleaseAssets(plan, dir, options);
  assert.equal(uploaded.length, count);
  assert.equal(posted, count);
  assert.deepEqual(published.map(item => item.name), assets.map(item => item.name));
  await uploadReleaseAssets(plan, dir, options);
  assert.equal(posted, count);
  published.push({ name: 'unplanned.zip' });
  await assert.rejects(uploadReleaseAssets(plan, dir, options), /Unexpected release asset/);
  published.pop();
  published.at(-1).digest = 'sha256:' + '0'.repeat(64);
  await assert.rejects(uploadReleaseAssets(plan, dir, options), /refusing to overwrite/);
  assert.equal(posted, count);
});

async function installer(t, env = {}) {
  const dir = await temporary(t);
  await copyFile(new URL('../deploy/flowline.sh', import.meta.url), path.join(dir, 'flowline.sh'));
  for (const [file, value] of Object.entries({ VERSION: version, PLATFORM: 'arm64', IMAGE_FINGERPRINT: 'sha256:' + 'c'.repeat(64), REVISION: sha, 'image.tar.gz': 'fixture', 'compose.yaml': 'services: {}' })) await writeFile(path.join(dir, file), value + '\n');
  const files = ['flowline.sh', 'VERSION', 'PLATFORM', 'IMAGE_FINGERPRINT', 'REVISION', 'image.tar.gz', 'compose.yaml'];
  await writeFile(path.join(dir, 'SHA256SUMS'), (await Promise.all(files.map(async file => `${await sha256(path.join(dir, file))}  ${file}\n`))).join(''));
  await writeFile(path.join(dir, 'docker'), `#!/bin/sh
printf '%s\\n' "$*" >> "$TEST_LOG"
case "$*" in
 'compose version') exit 0 ;;
 'info --format {{.Architecture}}') echo "\${TEST_ARCH:-arm64}" ;;
 ps*) [ -z "\${TEST_EXISTING:-}" ] || echo abcdef123456 ;;
 'image inspect'*'{{json .}}') echo '{}' ;;
 'image inspect'*'org.opencontainers.image.version'*) echo ${version} ;;
 'image inspect'*) echo ${sha} ;;
 'inspect'*'{{json .Config.Env}}') echo '[]' ;;
 'inspect'*'{{.Image}}') echo sha256:old ;;
 'inspect'*'{{json .Mounts}}') echo '[]' ;;
 'inspect'*'/app/data'*) echo flowline-local_flowline-data ;;
 'run'*'scripts/image-identity.mjs'*) cat >/dev/null; echo "\${TEST_FINGERPRINT:-sha256:${'c'.repeat(64)}}" ;;
 'run'*) cat >/dev/null; echo '{}' ;;
 'exec'*'scripts/backup.mjs'*) echo 'backup failed' >&2; exit 1 ;;
esac
`);
  await chmod(path.join(dir, 'docker'), 0o700);
  return { dir, run(command) { return spawnSync('sh', [path.join(dir, 'flowline.sh'), command], { encoding: 'utf8', timeout: 10000, env: { ...process.env, PATH: dir + path.delimiter + process.env.PATH, TEST_LOG: path.join(dir, 'calls.log'), ...env } }); }, async calls() { return readFile(path.join(dir, 'calls.log'), 'utf8'); } };
}
test('installer rejects wrong platform before docker load or service recreation', async t => {
  const instance = await installer(t, { TEST_ARCH: 'amd64' });
  assert.notEqual(instance.run('install').status, 0);
  assert.doesNotMatch(await instance.calls(), /load|up -d/);
});
test('installer rejects tampered files and refuses install over an existing service', async t => {
  const instance = await installer(t, { TEST_EXISTING: 'yes' });
  assert.match(instance.run('install').stderr, /Use upgrade/);
  assert.doesNotMatch(await instance.calls(), /load|up -d/);
  await writeFile(path.join(instance.dir, 'image.tar.gz'), 'changed');
  assert.notEqual(instance.run('install').status, 0);
  assert.doesNotMatch(await instance.calls(), /load|up -d/);
});
test('installer rejects a mismatched loaded-image fingerprint before backup or service recreation', async t => {
  const instance = await installer(t, { TEST_EXISTING: 'yes', TEST_FINGERPRINT: 'sha256:' + 'b'.repeat(64) });
  const result = instance.run('upgrade');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /IMAGE_FINGERPRINT/);
  const calls = await instance.calls();
  assert.match(calls, /scripts\/image-identity.mjs/);
  assert.doesNotMatch(calls, /scripts\/backup.mjs|up -d|\b(stop|down)\b|^rm |^volume rm/m);
});
test('failed pre-upgrade backup leaves the existing container untouched', async t => {
  const instance = await installer(t, { TEST_EXISTING: 'yes' });
  const result = instance.run('upgrade');
  assert.notEqual(result.status, 0, result.stdout);
  assert.match(await instance.calls(), /scripts\/backup.mjs/);
  assert.doesNotMatch(await instance.calls(), /up -d|\b(stop|down)\b|^rm |^volume rm/m);
});
