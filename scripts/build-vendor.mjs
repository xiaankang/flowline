import { build } from 'esbuild';
import path from 'node:path';
const root=path.resolve(import.meta.dirname,'..');
await build({stdin:{contents:"export * from 'yjs';",resolveDir:root,sourcefile:'vendor-yjs-entry.js'},outfile:path.join(root,'dist/vendor-yjs.js'),bundle:true,format:'esm',platform:'browser',target:'es2022',minify:true,legalComments:'eof',logLevel:'silent'});
console.log('Built locally hosted Yjs module');
await build({stdin:{contents:"export { default } from 'elkjs/lib/elk.bundled.js';",resolveDir:root,sourcefile:'vendor-elk-entry.js'},outfile:path.join(root,'dist/vendor-elk.js'),bundle:true,format:'esm',platform:'browser',target:'es2022',minify:true,legalComments:'eof',logLevel:'silent'});
await build({stdin:{contents:"export { Inflate, strFromU8, strToU8 } from 'fflate';",resolveDir:root,sourcefile:'vendor-compression-entry.js'},outfile:path.join(root,'dist/vendor-compression.js'),bundle:true,format:'esm',platform:'browser',target:'es2022',minify:true,legalComments:'eof',logLevel:'silent'});
