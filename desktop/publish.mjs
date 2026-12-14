// The test runner records exactly what it installed. Only the release job has
// write access, and it rechecks all three artifacts against its own commit.
import { lstat, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { sha256 } from '../scripts/package-release.mjs';

export function installerNames(version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Invalid desktop version');
  return ['Windows-x64-Setup.exe', 'macOS-arm64.dmg', 'macOS-x64.dmg'].map(suffix => 'Flowline-' + version + '-' + suffix);
}

async function checkedSize(file, min, max) {
  const stat = await lstat(file);
  if (!stat.isFile() || stat.size < min || stat.size > max) throw new Error('Invalid desktop artifact ' + path.basename(file));
  return stat.size;
}

async function identity(directory, name, revision) {
  if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error('Invalid build revision');
  const filename = path.join(directory, name);
  const size = await checkedSize(filename, 10_000_000, 1_000_000_000);
  const digest = await sha256(filename);
  return {
    binary: { name, filename, size, digest: 'sha256:' + digest },
    checksum: digest + '  ' + name + '\n',
    manifest: JSON.stringify({ name, revision, sha256: digest }) + '\n',
  };
}

export async function recordInstaller(directory, name, version, revision) {
  if (!installerNames(version).includes(name)) throw new Error('Unexpected desktop installer name');
  const { binary, manifest, checksum } = await identity(directory, name, revision);
  await writeFile(binary.filename + '.sha256', checksum, { flag: 'wx' });
  await writeFile(binary.filename + '.build.json', manifest, { flag: 'wx' });
}

export async function desktopAssets(directory, version, revision) {
  const assets = [];
  for (const name of installerNames(version)) {
    const { binary, manifest, checksum } = await identity(directory, name, revision);
    const filename = binary.filename + '.sha256', metadata = binary.filename + '.build.json';
    const size = await checkedSize(filename, 1, 256);
    await checkedSize(metadata, 1, 512);
    if (await readFile(filename, 'utf8') !== checksum) throw new Error('Desktop checksum mismatch for ' + name);
    if (await readFile(metadata, 'utf8') !== manifest) throw new Error('Desktop build does not match tested revision for ' + name);
    assets.push(binary, { name: name + '.sha256', filename, size, digest: 'sha256:' + await sha256(filename) });
  }
  return assets;
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  await recordInstaller(path.join(import.meta.dirname, 'out'), process.env.INSTALLER, version, process.env.GITHUB_SHA);
}
