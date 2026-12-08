import { build } from 'esbuild';
import path from 'node:path';
const root=path.resolve(import.meta.dirname,'..');
await build({stdin:{contents:"export * from 'yjs';",resolveDir:root,sourcefile:'vendor-yjs-entry.js'},outfile:path.join(root,'dist/vendor-yjs.js'),bundle:true,format:'esm',platform:'browser',target:'es2022',minify:true,legalComments:'eof',logLevel:'silent'});
console.log('Built locally hosted Yjs module');
