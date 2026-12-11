/**
 * Explicit local acceptance against downloaded public v1.3.0/v1.3.1 ARM artifacts
 * and their actual Mac Docker 29 containerd loads. No synthetic second Engine.
 * Run: node tests/integration/image-identity-public.mjs
 * Missing artifact/image fails; this is intentionally outside npm test's glob.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { imageFingerprint, imageConfigFingerprint } from '../../scripts/image-identity.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
async function readPublicConfig(folder) {
  const archive = path.join(folder, 'image.tar.gz');
  await access(archive);
  const read = name => execFileSync('tar', ['-xOf', archive, name], { encoding: 'utf8', maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  const manifest = JSON.parse(read('manifest.json'))[0], configText = read(manifest.Config), config = JSON.parse(configText);
  return { read, configText, config };
}
function inspect(image) {
  return JSON.parse(execFileSync('docker', ['image', 'inspect', image], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }))[0];
}
try {
  const folder = path.join(root, 'output/github-v130/flowline-v1.3.0-linux-arm64');
  const { read, configText, config } = await readPublicConfig(folder);
  const savedId = (await readFile(path.join(folder, 'IMAGE_ID'), 'utf8')).trim();
  assert.equal('sha256:' + createHash('sha256').update(configText).digest('hex'), savedId);
  const loadedId = 'sha256:add28a076a806b2022bcdb785b13912256f31507050a56d55f52d479bd58e5c5';
  const actual = inspect(loadedId);
  const descriptor = JSON.parse(read('blobs/sha256/' + actual.Id.slice(7)));
  assert.notEqual(actual.Id, savedId); assert.equal(descriptor.config.digest, savedId);
  assert.equal(imageConfigFingerprint(config), imageFingerprint(actual));
  // v1.3.0 shipped IMAGE_ID, not this fingerprint protocol. Only claim its
  // archive/runtime equivalence and the observed config-vs-manifest ID difference.
  console.log(JSON.stringify({ passed: true, source: 'public GitHub v1.3.0 ARM archive', target: 'actual Mac Docker 29 containerd load', distinctEngineIds: true, archiveRuntimeEquivalent: true }));

  const currentFolder = path.join(root, 'output/github-v131/flowline-v1.3.1-linux-arm64');
  const { config: currentConfig } = await readPublicConfig(currentFolder);
  const current = inspect('flowline:1.3.1-arm64');
  const revision = '97e4805a7a529604967ff87477c4f604819d63c2';
  assert.equal(current.Config.Labels['org.opencontainers.image.revision'], revision);
  assert.equal(currentConfig.config.Labels['org.opencontainers.image.revision'], revision);
  assert.deepEqual(current.Config, currentConfig.config);
  assert.deepEqual(current.RootFS.Layers, currentConfig.rootfs.diff_ids);
  const publishedFingerprint = (await readFile(path.join(currentFolder, 'IMAGE_FINGERPRINT'), 'utf8')).trim();
  assert.equal(publishedFingerprint, 'sha256:1825e83c9c15879d7d217572ba395c3663e2a4140ed34fe97ae4e5b9d43ae80f');
  assert.equal(imageConfigFingerprint(currentConfig), publishedFingerprint);
  assert.equal(imageFingerprint(current), publishedFingerprint);
  console.log(JSON.stringify({ passed: true, source: 'public GitHub v1.3.1 ARM archive and published CI fingerprint', target: 'actual Mac Docker 29 containerd load', missingEquivalentDefaultsNormalized: true, fingerprint: publishedFingerprint }));
} catch {
  console.error('Public image acceptance failed: require the downloaded v1.3.0 and v1.3.1 ARM archives and their loaded containerd images; archive, runtime and published v1.3.1 fingerprint must match.');
  process.exitCode = 1;
}
