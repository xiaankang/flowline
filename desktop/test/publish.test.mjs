import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, truncate, writeFile, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { desktopAssets, installerNames, recordInstaller } from '../publish.mjs';

test('desktop publication requires all three tested installers from the same revision', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'flowline-installers-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const version = '1.5.0', sha = 'a'.repeat(40);
  const names = installerNames(version);
  assert.equal(names.length, 3);
  await assert.rejects(recordInstaller(dir, '../other.exe', version, sha), /name/);
  for (const name of names) {
    await writeFile(join(dir, name), 'test');
    await assert.rejects(recordInstaller(dir, name, version, sha), /Invalid desktop artifact/);
    await truncate(join(dir, name), 10_000_000);
    await recordInstaller(dir, name, version, sha);
  }
  const assets = await desktopAssets(dir, version, sha);
  assert.deepEqual(assets.map(a => a.name), names.flatMap(name => [name, name + '.sha256']));
  await assert.rejects(recordInstaller(dir, names[0], version, sha), /EEXIST/);
  await assert.rejects(desktopAssets(dir, version, 'b'.repeat(40)), /revision/);
  await appendFile(join(dir, names[0]), 'changed');
  await assert.rejects(desktopAssets(dir, version, sha), /checksum mismatch/);
  await rm(join(dir, names[0]));
  await assert.rejects(desktopAssets(dir, version, sha), /ENOENT/);
});
