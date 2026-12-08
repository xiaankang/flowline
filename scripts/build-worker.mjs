import { build } from 'esbuild';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const directory = path.join(root, 'dist');
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json' };
const assets = {};
// Only explicit public text assets belong in the browser bundle. Never recurse
// into server outputs, environment files, screenshots, or workspace contents.
for (const entry of await readdir(directory, { withFileTypes: true })) {
  const extension = path.extname(entry.name);
  if (!entry.isFile() || !mime[extension] || entry.name.startsWith('.')) continue;
  assets['/' + entry.name] = { type: mime[extension], body: await readFile(path.join(directory, entry.name), 'utf8') };
}
if (!assets['/index.html']) throw new Error('Missing public entrypoint');
// Validate the real browser import graph as well as the server bundle.
await build({ entryPoints: [path.join(directory, 'app.js')], bundle: true, write: false, format: 'esm', platform: 'browser', target: 'es2022', logLevel: 'silent' });
await build({ entryPoints: [path.join(root, 'worker/index.js')], outfile: path.join(directory, 'server/index.js'), bundle: true, format: 'esm', platform: 'browser', target: 'es2022', minify: false, sourcemap: false,
  plugins: [{ name: 'flowline-public-assets', setup(builder) {
    builder.onResolve({ filter: /^flowline:assets$/ }, () => ({ path: 'assets', namespace: 'flowline' }));
    builder.onLoad({ filter: /.*/, namespace: 'flowline' }, () => ({ contents: `export default ${JSON.stringify(assets)};`, loader: 'js' }));
  } }],
});
const output = await readFile(path.join(directory, 'server/index.js'), 'utf8');
const worker = await import(`data:text/javascript;base64,${Buffer.from(output).toString('base64')}`);
if (typeof worker.default?.fetch !== 'function') throw new Error('Invalid Worker export');
const response = await worker.default.fetch(new Request('https://flowline.test/'), {});
if (response.status !== 200 || !(await response.text()).includes('Flowline')) throw new Error('Public assets unavailable');
const unauthorized = await worker.default.fetch(new Request('https://flowline.test/api/ai/status'), {});
if (unauthorized.status !== 401) throw new Error('AI endpoint must require identity');
console.log(`Built and validated Worker with ${Object.keys(assets).length} public assets`);
