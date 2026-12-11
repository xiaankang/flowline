/**
 * Explicit local acceptance against the downloaded public v1.3.0 ARM artifact
 * and its actual Mac Docker 29 containerd load. No synthetic second Engine.
 * Run: node tests/integration/image-identity-public.mjs
 * Missing artifact/image fails; this is intentionally outside npm test's glob.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { imageFingerprint } from '../../scripts/image-identity.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const folder = path.join(root, 'output/github-v130/flowline-v1.3.0-linux-arm64'), archive = path.join(folder, 'image.tar.gz');
try {
  await access(archive);
  const read = name => execFileSync('tar', ['-xOf', archive, name], { encoding: 'utf8', maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  const manifest = JSON.parse(read('manifest.json'))[0], configText = read(manifest.Config), config = JSON.parse(configText);
  const savedId = (await readFile(path.join(folder, 'IMAGE_ID'), 'utf8')).trim();
  assert.equal('sha256:' + createHash('sha256').update(configText).digest('hex'), savedId);
  const loadedId = 'sha256:add28a076a806b2022bcdb785b13912256f31507050a56d55f52d479bd58e5c5';
  const actual = JSON.parse(execFileSync('docker', ['image', 'inspect', loadedId], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }))[0];
  const descriptor = JSON.parse(read('blobs/sha256/' + actual.Id.slice(7)));
  assert.notEqual(actual.Id, savedId); assert.equal(descriptor.config.digest, savedId);
  const archiveMetadata = { Os: config.os, Architecture: config.architecture, RootFS: { Type: config.rootfs.type, Layers: config.rootfs.diff_ids }, Config: config.config };
  assert.equal(imageFingerprint(archiveMetadata), imageFingerprint(actual));
  console.log(JSON.stringify({ passed: true, source: 'public GitHub v1.3.0 ARM archive', target: 'actual Mac Docker 29 containerd load', distinctEngineIds: true, fingerprint: imageFingerprint(actual) }));
} catch {
  console.error('Public image acceptance failed: require the downloaded v1.3.0 ARM archive and its loaded containerd image; both must match.');
  process.exitCode = 1;
}
