import { desktopAssets } from '../desktop/publish.mjs';
import { openAsBlob } from 'node:fs';
import { readFile, lstat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { releaseIdentity, sha256 } from './package-release.mjs';
import { readReleasePlan, releaseScope, publishRelease } from './release.mjs';

const bundleFiles = ['VERSION', 'REVISION', 'PLATFORM', 'IMAGE_FINGERPRINT', 'flowline.sh', 'compose.yaml', 'image.tar.gz'];

// Read only explicitly named archive members. Nothing is extracted to disk.
// The image is hashed as a stream rather than buffered in memory.
async function readTar(args, { collect = false, maximum = 2_000_000_000 } = {}) {
  const child = spawn('tar', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  const hash = createHash('sha256'), chunks = [];
  let bytes = 0;
  const finished = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve() : reject(new Error('Release archive cannot be read safely')));
  });
  const timeout = setTimeout(() => child.kill('SIGKILL'), 120_000);
  try {
    await Promise.all([
      finished,
      (async () => { for await (const chunk of child.stdout) { bytes += chunk.length; if (bytes > maximum) { child.kill('SIGKILL'); throw new Error('Release archive member exceeds its size limit'); } hash.update(chunk); if (collect) chunks.push(chunk); } })(),
      (async () => { for await (const _ of child.stderr) { /* avoid printing archive-controlled text */ } })(),
    ]);
    return { bytes, sha256: hash.digest('hex'), ...(collect ? { text: Buffer.concat(chunks).toString('utf8') } : {}) };
  } finally { clearTimeout(timeout); if (child.exitCode === null) child.kill('SIGKILL'); }
}

export async function validateReleaseArchive(filename, version, revision, arch) {
  const { name } = releaseIdentity(version, revision, arch);
  const inventory = (await readTar(['-tzf', filename], { collect: true, maximum: 16_384 })).text.trimEnd().split('\n');
  const expected = [name + '/', ...[...bundleFiles, 'SHA256SUMS'].map(file => name + '/' + file)];
  if (inventory.length !== expected.length || new Set(inventory).size !== expected.length || expected.some(file => !inventory.includes(file))) throw new Error('Release archive contains missing, duplicate or unexpected paths');
  const detailed = (await readTar(['-tvzf', filename], { collect: true, maximum: 32_768 })).text.trimEnd().split('\n');
  // Both GNU and BSD tar put the entry type first in verbose listings.
  // Reject symlinks, hardlinks, devices and other special entries before reading.
  if (detailed.length !== expected.length || detailed.some(line => !['-', 'd'].includes(line[0])) || detailed.filter(line => line[0] === 'd').length !== 1) throw new Error('Release archive entries must be regular files in one directory');
  const member = file => ['-xzOf', filename, name + '/' + file];
  const sums = (await readTar(member('SHA256SUMS'), { collect: true, maximum: 8192 })).text;
  if (!sums.endsWith('\n')) throw new Error('Invalid release archive SHA256SUMS');
  const hashes = new Map();
  for (const line of sums.slice(0, -1).split('\n')) {
    const match = /^([a-f0-9]{64})  ([A-Za-z0-9_.-]+)$/.exec(line);
    if (!match || !bundleFiles.includes(match[2]) || hashes.has(match[2])) throw new Error('Invalid release archive SHA256SUMS');
    hashes.set(match[2], match[1]);
  }
  if (hashes.size !== bundleFiles.length) throw new Error('Release archive SHA256SUMS is incomplete');
  const metadata = {};
  for (const file of bundleFiles) {
    const identity = ['VERSION', 'REVISION', 'PLATFORM', 'IMAGE_FINGERPRINT'].includes(file);
    const actual = await readTar(member(file), { collect: identity, maximum: identity ? 256 : file === 'image.tar.gz' ? 2_000_000_000 : 1_000_000 });
    if (!actual.bytes || actual.sha256 !== hashes.get(file)) throw new Error('Release archive member checksum mismatch: ' + file);
    if (identity) metadata[file] = actual.text;
  }
  if (metadata.VERSION !== version + '\n' || metadata.REVISION !== revision + '\n' || metadata.PLATFORM !== arch + '\n' || !/^sha256:[a-f0-9]{64}\n$/.test(metadata.IMAGE_FINGERPRINT)) throw new Error('Release archive metadata does not match its version, commit or platform');
  return metadata;
}

/** Validate both architectures completely before uploading anything. Never replace an asset. */
export async function releaseAssets(directory, version, revision) {
  const assets = [];
  for (const arch of ['amd64', 'arm64']) {
    const { name } = releaseIdentity(version, revision, arch), archive = name + '.tar.gz';
    const checksumStat = await lstat(path.join(directory, archive + '.sha256'));
    if (!checksumStat.isFile() || checksumStat.isSymbolicLink() || checksumStat.size > 256) throw new Error('Invalid release archive checksum file');
    const archiveStat = await lstat(path.join(directory, archive));
    if (!archiveStat.isFile() || archiveStat.isSymbolicLink() || archiveStat.size < 1 || archiveStat.size > 2_000_000_000) throw new Error('Release asset size is invalid');
    const digest = await sha256(path.join(directory, archive));
    if (await readFile(path.join(directory, archive + '.sha256'), 'utf8') !== `${digest}  ${archive}\n`) throw new Error('Release archive checksum mismatch');
    await validateReleaseArchive(path.join(directory, archive), version, revision, arch);
    for (const file of [archive, archive + '.sha256']) {
      const filename = path.join(directory, file), size = (await lstat(filename)).size;
      if (size < 1 || size > 2_000_000_000) throw new Error('Release asset size is invalid');
      assets.push({ name: file, filename, size, digest: 'sha256:' + await sha256(filename) });
    }
  }
  return assets;
}
export async function uploadReleaseAssets(plan, directory, { token, fetchImpl = fetch } = {}) {
  const scope = releaseScope(plan.version);
  if (plan.scope !== undefined && plan.scope !== scope) throw new Error('Release scope does not match its version');
  const assets = await releaseAssets(directory, plan.version, plan.sha);
  if (scope === 'full') assets.push(...await desktopAssets(directory, plan.version, plan.sha));
  // Reuse the create-only publisher's commit, tag, notes and main-branch checks.
  await publishRelease(plan, { token, fetchImpl });
  const base = `https://api.github.com/repos/${plan.repository}`;
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  async function request(url, options = {}) {
    let response;
    try { response = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(300_000), ...options, headers: { ...headers, ...options.headers } }); }
    catch { throw new Error('GitHub release asset transport failed'); }
    if (!response.ok) throw new Error(`GitHub release asset request failed: HTTP ${response.status}`);
    try { return await response.json(); } catch { throw new Error('GitHub release asset response is invalid'); }
  }
  const release = await request(`${base}/releases/tags/${plan.tag}`);
  if (!Number.isSafeInteger(release.id) || release.target_commitish !== plan.sha || release.draft || release.prerelease) throw new Error('Release changed before asset upload');
  const listed = await request(`${base}/releases/${release.id}/assets?per_page=100`);
  if (!Array.isArray(listed) || listed.length > assets.length || listed.some(item => !assets.some(asset => asset.name === item?.name))) throw new Error('Unexpected release asset list');
  const matches = (actual, expected) => actual?.name === expected.name && actual.state === 'uploaded' && actual.size === expected.size && actual.digest === expected.digest;
  for (const expected of assets) {
    const existing = listed.filter(item => item.name === expected.name);
    if (existing.length && (existing.length !== 1 || !matches(existing[0], expected))) throw new Error('An existing asset differs; refusing to overwrite it: ' + expected.name);
  }
  for (const expected of assets) {
    if (listed.some(item => item.name === expected.name)) continue;
    const created = await request(`https://uploads.github.com/repos/${plan.repository}/releases/${release.id}/assets?name=${encodeURIComponent(expected.name)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(expected.size) }, body: await openAsBlob(expected.filename),
    });
    if (!matches(created, expected)) throw new Error('Uploaded asset could not be verified: ' + expected.name);
  }
  const final = await request(`${base}/releases/${release.id}/assets?per_page=100`);
  if (!Array.isArray(final) || final.length !== assets.length || !assets.every(expected => final.filter(actual => matches(actual, expected)).length === 1)) throw new Error('Release asset readback failed');
  return assets.map(({ name, digest }) => ({ name, digest }));
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const plan = await readReleasePlan();
    if (plan.scope !== process.env.FLOWLINE_RELEASE_SCOPE) throw new Error('Release scope differs from the tested plan');
    const assets = await uploadReleaseAssets(plan, path.resolve('output/releases'), { token: process.env.GITHUB_TOKEN });
    console.log(JSON.stringify({ verifiedAssets: assets }, null, 2));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
