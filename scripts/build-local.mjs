import { build } from 'esbuild';
import path from 'node:path';
const root = path.resolve(import.meta.dirname, '..');
// Frontend files are maintained source, served directly by the local server.
// Validate both import graphs without embedding configuration or credentials.
await build({ entryPoints: ['dist/app.js', 'dist/auth.js'].map(file => path.join(root, file)), bundle: true, write: false, outdir: 'unused', platform: 'browser', format: 'esm', target: 'es2022', logLevel: 'silent' });
await build({ entryPoints: [path.join(root, 'server.mjs')], bundle: true, write: false, platform: 'node', packages: 'external', format: 'esm', target: 'node24', logLevel: 'silent' });
console.log('Validated local server and browser modules; no deployment performed');
