import { readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Windows FlushFileBuffers needs a writable file handle. Sync the key file
// on every platform, and additionally persist the directory entry on POSIX.
export async function prepareDesktopRuntime(stageDir) {
  const name = join('server', 'model-settings.mjs');
  const file = await realpath(join(stageDir, name));
  if (file === await realpath(join(import.meta.dirname, '..', name))) throw new Error('Expected a staged desktop copy');
  const source = await readFile(file, 'utf8');
  const reopen = 'open(filename, constants.O_RDONLY | constants.O_NOFOLLOW)';
  const directorySync = /    const folder = await open\(directory, constants\.O_RDONLY \| constants\.O_DIRECTORY \| constants\.O_NOFOLLOW\);\r?\n    try \{ await folder\.sync\(\); \} finally \{ await folder\.close\(\); \}/;
  if (source.split(reopen).length !== 3 || !directorySync.test(source)) {
    throw new Error('Unexpected desktop key persistence implementation');
  }
  const desktop = source
    .replaceAll(reopen, "open(filename, (process.platform === 'win32' ? constants.O_RDWR : constants.O_RDONLY) | constants.O_NOFOLLOW)")
    .replace(directorySync, lines => [
      "    if (process.platform !== 'win32') {",
      ...lines.split(/\r?\n/).map(line => '  ' + line),
      '    }',
    ].join('\n'));
  await writeFile(file, desktop);
}
