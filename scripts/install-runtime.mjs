import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Preserve only application configuration and the existing loopback listener. */
export function installRuntime(container) {
  const values = container?.Config?.Env;
  if (!Array.isArray(values) || values.length > 1024 || values.some(item => typeof item !== 'string')) throw new Error('Invalid container environment');
  const environment = {};
  for (const item of values) {
    const equals = item.indexOf('='), name = item.slice(0, equals);
    if (equals < 1 || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error('Invalid environment entry');
    if (!name.startsWith('FLOWLINE_') && !['HOST', 'PORT', 'NODE_ENV'].includes(name)) continue;
    if (Object.hasOwn(environment, name)) throw new Error('Duplicate application environment entry');
    environment[name] = item.slice(equals + 1);
  }
  if (environment.PORT !== '4173' || environment.FLOWLINE_DATA_DIR !== '/app/data' || environment.HOST !== '0.0.0.0') throw new Error('Nonstandard container port, host or data path; use manual upgrade');
  const bindings = container?.HostConfig?.PortBindings;
  if (!bindings || Object.keys(bindings).length !== 1 || !Array.isArray(bindings['4173/tcp']) || bindings['4173/tcp'].length !== 1) throw new Error('Expected one TCP listener on container port 4173; use manual upgrade');
  const binding = bindings['4173/tcp'][0];
  if (!binding || !['127.0.0.1', '::1'].includes(binding.HostIp) || typeof binding.HostPort !== 'string' || !/^[1-9]\d{0,4}$/.test(binding.HostPort) || Number(binding.HostPort) > 65535) throw new Error('Expected one explicit loopback port; public or dynamic listeners require manual upgrade');
  // The bundle recreates only its standard data volume. Never silently discard
  // an operator's /backups bind mount or another custom persistent location.
  const mounts = container?.Mounts;
  const standardData = mount => mount?.Destination === '/app/data' && mount.Type === 'volume' && typeof mount.Name === 'string' && mount.Name.length > 0 && mount.RW === true;
  if (!Array.isArray(mounts) || mounts.filter(standardData).length !== 1 || mounts.some(mount => !standardData(mount) && !(mount?.Destination === '/tmp' && mount.Type === 'tmpfs')) || mounts.filter(mount => mount.Destination === '/tmp').length > 1) throw new Error('Custom or missing data mounts require manual upgrade; no container was replaced');
  const tmpfs = container.HostConfig.Tmpfs;
  if (tmpfs && (typeof tmpfs !== 'object' || Array.isArray(tmpfs) || Object.keys(tmpfs).some(destination => destination !== '/tmp'))) throw new Error('Custom tmpfs mounts require manual upgrade; no container was replaced');
  return { environment, ports: [{ target: 4173, published: binding.HostPort, host_ip: binding.HostIp, protocol: 'tcp' }] };
}

export function renderInstallRuntime(container) {
  const runtime = installRuntime(container);
  // Compose interpolates JSON/YAML values. $$ is its literal-dollar escape.
  const environment = Object.fromEntries(Object.entries(runtime.environment).map(([key, value]) => [key, value.replaceAll('$', () => '$$')]));
  // A plain list would merge the old port with compose.yaml's default port.
  return `services:\n  app:\n    environment: ${JSON.stringify(environment)}\n    ports: !override ${JSON.stringify(runtime.ports)}\n`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const chunks = []; let bytes = 0;
    for await (const chunk of process.stdin) {
      bytes += chunk.length; if (bytes > 512 * 1024) throw new Error('Container metadata is too large');
      chunks.push(chunk);
    }
    process.stdout.write(renderInstallRuntime(JSON.parse(Buffer.concat(chunks))));
  } catch (error) { console.error('Cannot preserve installation settings: ' + (error instanceof SyntaxError ? 'invalid container metadata' : error.message)); process.exitCode = 1; }
}
