// Only add installers to the existing web release. Never create/move a tag,
// overwrite a previous binary or give the build steps a repository write token.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const repo = 'xiaankang/flowline', tag = 'v1.4.0';
const base = 'a2fead3faf41b6d55f6fac3021073144c3a18fc4';
const installers = ['Flowline-1.4.0-Windows-x64-Setup.exe', 'Flowline-1.4.0-macOS-arm64.dmg', 'Flowline-1.4.0-macOS-x64.dmg'];

async function identity(directory, name) {
  const file = join(directory, name);
  const stat = await lstat(file);
  assert(stat.isFile() && stat.size > 0 && stat.size < 1_000_000_000);
  const hash = createHash('sha256');
  for await (const block of createReadStream(file)) hash.update(block);
  return { name, file, size: stat.size, digest: 'sha256:' + hash.digest('hex') };
}

export function missingAssets(release, expected, original = []) {
  assert.equal(release.target_commitish, base);
  assert.equal(release.tag_name, tag);
  assert.equal(release.name, 'Flowline ' + tag);
  assert.equal(release.draft, false);
  assert.equal(release.prerelease, false);
  const present = new Map(release.assets.map(a => [a.name, a]));
  assert.equal(present.size, release.assets.length);
  for (const old of original) {
    assert.equal(present.get(old.name)?.id, old.id);
    assert.equal(present.get(old.name)?.digest, old.digest);
  }
  return expected.filter(item => {
    const existing = present.get(item.name);
    if (!existing) return true;
    assert(existing.state === 'uploaded' && existing.digest === item.digest && existing.size === item.size,
      'Refusing to replace existing asset ' + item.name);
    return false;
  });
}

async function publish() {
  assert.equal(process.env.GITHUB_REPOSITORY, repo);
  assert.equal(process.env.GITHUB_REF, 'refs/heads/desktop/v1.4.0');
  assert.equal(process.env.GITHUB_EVENT_NAME, 'push');
  const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8' });
  const get = path => JSON.parse(gh('api', 'repos/' + repo + '/' + path));
  const read = () => get('releases/tags/' + tag);
  const directory = join(import.meta.dirname, 'out'), files = [];
  for (const name of installers) {
    const item = await identity(directory, name);
    assert(item.size > 10_000_000);
    const checksum = name + '.sha256';
    await writeFile(join(directory, checksum), item.digest.slice(7) + '  ' + name + '\n', { flag: 'wx' });
    files.push(item, await identity(directory, checksum));
  }
  assert.equal(get('git/ref/heads/desktop/v1.4.0').object.sha, process.env.GITHUB_SHA);
  assert.equal(get('git/ref/tags/' + tag).object.sha, base);
  const release = read();
  const missing = missingAssets(release, files);
  for (const file of missing) {
    gh('release', 'upload', tag, file.file, '--repo', repo);
    console.log('Added', file.name);
  }
  const final = read();
  assert.equal(release.id, final.id);
  assert.equal(missingAssets(final, files, release.assets).length, 0);
  console.log('Verified 3 desktop installers and their checksums. All original files intact.');
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await publish();
