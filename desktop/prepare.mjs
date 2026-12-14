import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, rm, writeFile, readFile, lstat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { prepareDesktopUI } from './prepare-ui.mjs';
import { prepareDesktopAuth } from './prepare-auth.mjs';
import { prepareDesktopRuntime } from './prepare-runtime.mjs';

const root = resolve(import.meta.dirname, '..');
const stage = join(import.meta.dirname, 'stage');
const { version } = JSON.parse(await readFile(join(root, 'package.json')));
if (version !== JSON.parse(await readFile(join(import.meta.dirname, 'package.json'))).version)
  throw new Error('The desktop version must match the server version');

const tracked = execFileSync('git', ['ls-files', '-z', '--', 'dist', 'server', 'worker', 'drizzle'],
  { cwd: root, encoding: 'utf8' }).split('\0');
const runtime = tracked.filter(file =>
  /^(dist\/[\w.-]+\.(?:css|html|js|svg|json)|drizzle\/\d+_\w+\.sql|server\/[\w-]+\.mjs|worker\/[\w-]+-api\.js|worker\/ai-rate-limit\.js)$/.test(file));
runtime.push('LICENSE', 'THIRD_PARTY_NOTICES.md', 'server.mjs',
  'dist/vendor-yjs.js', 'dist/vendor-compression.js', 'dist/vendor-elk.js',
  'desktop/main.mjs', 'desktop/service.mjs', 'desktop/personal.cjs', 'desktop/startup.mjs', 'desktop/connect.html', 'desktop/connect.cjs', 'desktop/origins.mjs');

await rm(stage, { recursive: true, force: true });
for (const file of runtime) {
  const src = join(root, file), dest = join(stage, file);
  if (!(await lstat(src)).isFile()) throw new Error('Expected a regular file: ' + file);
  await mkdir(dirname(dest), { recursive: true });
  await copyFile(src, dest);
}
await prepareDesktopAuth(join(stage, 'dist'));
await prepareDesktopUI(stage);
await prepareDesktopRuntime(stage);
await writeFile(join(stage, 'package.json'), JSON.stringify({
  name: 'flowline', productName: 'Flowline', version, main: 'desktop/main.mjs', type: 'module',
  author: 'Flowline contributors', description: 'Flowline 流线 · 流程图与思维导图', license: 'MIT',
}));
console.log('Staged Flowline', version, runtime.length, 'runtime files');
