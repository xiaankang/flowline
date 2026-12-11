import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, writeFile, copyFile, lstat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { imageFingerprint } from './image-identity.mjs';

export function releaseIdentity(version, revision, arch) {
  if (!/^\d+\.\d+\.\d+$/.test(version) || !/^[a-f0-9]{40}$/.test(revision) || !['amd64', 'arm64'].includes(arch)) throw new Error('Invalid release version, revision or platform');
  return { name: `flowline-v${version}-linux-${arch}`, image: `flowline:${version}-${arch}` };
}
export async function sha256(filename) {
  const info = await lstat(filename);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error('Expected a regular release file');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest('hex');
}
const root = fileURLToPath(new URL('../', import.meta.url));
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arch = process.argv[2], revision = process.env.GITHUB_SHA || execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const { name, image } = releaseIdentity(version, revision, arch);
  const output = path.join(root, 'output', 'releases');
  await mkdir(output, { recursive: true });
  const folder = path.join(output, name);
  await mkdir(folder); // Never overwrite an already packaged release.
  const metadata = JSON.parse(execFileSync('docker', ['image', 'inspect', image], { encoding: 'utf8' }))[0];
  if (metadata.Architecture !== arch || metadata.Config.Labels?.['org.opencontainers.image.revision'] !== revision || metadata.Config.Labels?.['org.opencontainers.image.version'] !== version) throw new Error('Image does not match the release commit/version/platform');
  for (const [file, value] of Object.entries({ VERSION: version, REVISION: revision, PLATFORM: arch, IMAGE_FINGERPRINT: imageFingerprint(metadata) })) await writeFile(path.join(folder, file), value + '\n');
  await copyFile(path.join(root, 'deploy/flowline.sh'), path.join(folder, 'flowline.sh'));
  await copyFile(path.join(root, 'deploy/compose.release.yaml'), path.join(folder, 'compose.yaml'));
  execFileSync('docker', ['save', '-o', path.join(folder, 'image.tar'), image], { stdio: 'inherit' });
  execFileSync('gzip', ['-n', path.join(folder, 'image.tar')], { stdio: 'inherit' });
  const files = ['VERSION', 'REVISION', 'PLATFORM', 'IMAGE_FINGERPRINT', 'flowline.sh', 'compose.yaml', 'image.tar.gz'];
  await writeFile(path.join(folder, 'SHA256SUMS'), (await Promise.all(files.map(async file => `${await sha256(path.join(folder, file))}  ${file}\n`))).join(''));
  execFileSync('tar', ['-czf', path.join(output, name + '.tar.gz'), '-C', output, name], { stdio: 'inherit' });
  await writeFile(path.join(output, name + '.tar.gz.sha256'), `${await sha256(path.join(output, name + '.tar.gz'))}  ${name}.tar.gz\n`);
  console.log(`Packaged ${name}.tar.gz`);
}
