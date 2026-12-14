import { test } from 'node:test';
import assert from 'node:assert/strict';
import { missingAssets } from '../publish.mjs';

const release = {
  tag_name: 'v1.4.0', name: 'Flowline v1.4.0', draft: false, prerelease: false,
  target_commitish: 'a2fead3faf41b6d55f6fac3021073144c3a18fc4',
  assets: [{ name: 'linux', id: 1, digest: 'sha256:original' }],
};
const binary = { name: 'Flowline.exe', state: 'uploaded', digest: 'sha256:test', size: 123 };
test('desktop publication only appends and rejects changed release identities and digests', () => {
  assert.deepEqual(missingAssets(release, [binary]), [binary]);
  const updated = { ...release, assets: [...release.assets, binary] };
  assert.deepEqual(missingAssets(updated, [binary], release.assets), []);
  for (const patch of [{draft:true},{prerelease:true},{target_commitish:'another'},{tag_name:'v1.4.1'},
    {assets:[binary]},{assets:[...release.assets, {...binary, digest:'sha256:changed'}]}])
    assert.throws(() => missingAssets({ ...updated, ...patch }, [binary], release.assets));
});
