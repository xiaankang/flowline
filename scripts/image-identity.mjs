import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
function canonical(value, depth = 0) {
  if (depth > 32) throw new Error('Invalid image configuration');
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map(item => canonical(item, depth + 1));
  if (object(value)) return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key], depth + 1)]));
  throw new Error('Invalid image configuration');
}

/** Engine IDs may identify either config or manifest; content and runtime config do not. */
export function imageFingerprint(metadata) {
  if (!object(metadata) || typeof metadata.Os !== 'string' || !/^[a-z0-9_-]{1,32}$/.test(metadata.Os) || typeof metadata.Architecture !== 'string' || !/^[a-z0-9_-]{1,32}$/.test(metadata.Architecture) || !object(metadata.RootFS) || metadata.RootFS.Type !== 'layers' || !Array.isArray(metadata.RootFS.Layers) || metadata.RootFS.Layers.length > 4096 || metadata.RootFS.Layers.some(layer => typeof layer !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(layer)) || !object(metadata.Config)) throw new Error('Invalid Docker image metadata');
  const content = { Os: metadata.Os, Architecture: metadata.Architecture, RootFS: { Type: metadata.RootFS.Type, Layers: metadata.RootFS.Layers }, Config: metadata.Config };
  const encoded = JSON.stringify(canonical(content));
  if (Buffer.byteLength(encoded) > 512 * 1024) throw new Error('Image configuration is too large');
  return 'sha256:' + createHash('sha256').update(encoded).digest('hex');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const chunks = []; let bytes = 0;
    for await (const chunk of process.stdin) {
      bytes += chunk.length; if (bytes > 512 * 1024) throw new Error('Input too large');
      chunks.push(chunk);
    }
    process.stdout.write(imageFingerprint(JSON.parse(Buffer.concat(chunks))) + '\n');
  } catch {
    // JSON errors can quote input. Never print inspect metadata, environment or stack.
    console.error('Cannot verify image fingerprint: invalid or oversized Docker inspect metadata');
    process.exitCode = 1;
  }
}
