import { randomBytes } from 'node:crypto';

const CATEGORIES = ['auth', 'save', 'workspace', 'collab', 'ai', 'model_settings', 'account', 'health', 'diagnostics', 'other'];
const ERROR_KINDS = ['unauthorized', 'forbidden', 'not_found', 'conflict', 'rate_limited', 'invalid_request', 'server_error', 'aborted'];
export const DIAGNOSTIC_LIMITS = Object.freeze({ recentFailures: 20, slowRequestMs: 1000, categories: CATEGORIES.length });
const increment = (value, amount = 1) => Math.min(Number.MAX_SAFE_INTEGER, value + amount);
const empty = () => ({ requests: 0, failures: 0, totalDurationMs: 0, maxDurationMs: 0 });
const categoryFor = (method, pathname) => {
  if (pathname === '/api/health') return 'health';
  if (pathname === '/api/diagnostics') return 'diagnostics';
  if (pathname.startsWith('/api/auth/')) return 'auth';
  if (/^\/api\/(workspace|library)(\/|$)/.test(pathname)) return ['GET', 'HEAD'].includes(method) ? 'workspace' : 'save';
  if (/^\/api\/collab(\/|$)/.test(pathname)) return 'collab';
  if (/^\/api\/ai(\/|$)/.test(pathname)) return 'ai';
  if (/^\/api\/model-settings(\/|$)/.test(pathname)) return 'model_settings';
  if (/^\/api\/(account|admin)(\/|$)/.test(pathname)) return 'account';
  return 'other';
};
const errorKind = status => status === 499 ? 'aborted' : status >= 500 ? 'server_error'
  : ({ 401: 'unauthorized', 403: 'forbidden', 404: 'not_found', 409: 'conflict', 429: 'rate_limited' })[status] || 'invalid_request';

/** Fixed categories and a small ring of sanitized failures; never retains request data. */
export function createDiagnostics({ writeLog = line => process.stderr.write(line + '\n'), now = () => performance.now() } = {}) {
  const startedAt = new Date().toISOString(), started = now();
  const totals = empty(), categories = Object.fromEntries(CATEGORIES.map(name => [name, empty()]));
  const errors = Object.fromEntries(ERROR_KINDS.map(name => [name, 0]));
  const recentFailures = [];
  return {
    start(method, pathname) {
      const requestId = randomBytes(16).toString('hex');
      // These are the only request attributes retained. No URLs, IDs, headers or body.
      const track = typeof pathname === 'string' && pathname.startsWith('/api/');
      const category = track ? categoryFor(method, pathname) : 'other';
      const verb = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].includes(method) ? method : 'OTHER';
      const begin = now(); let completed = false;
      return { requestId, finish(status) {
        if (completed || !track) return;
        completed = true;
        // Observability must never change a successful response or persisted write.
        try {
          const durationMs = Math.min(86400000, Math.max(0, Math.round(now() - begin)));
          const failure = status >= 400;
          for (const metrics of [totals, categories[category]]) {
            metrics.requests = increment(metrics.requests);
            metrics.failures = increment(metrics.failures, failure ? 1 : 0);
            metrics.totalDurationMs = increment(metrics.totalDurationMs, durationMs);
            metrics.maxDurationMs = Math.max(metrics.maxDurationMs, durationMs);
          }
          if (!failure && durationMs < DIAGNOSTIC_LIMITS.slowRequestMs) return;
          const record = { event: failure ? 'api_error' : 'api_slow', requestId, category, method: verb, status, durationMs };
          if (failure) {
            record.errorKind = errorKind(status); errors[record.errorKind] = increment(errors[record.errorKind]);
            recentFailures.push(record); if (recentFailures.length > DIAGNOSTIC_LIMITS.recentFailures) recentFailures.shift();
          }
          try { writeLog(JSON.stringify(record)); } catch { /* Broken log sinks cannot break API requests. */ }
        } catch { /* Diagnostics are best-effort. */ }
      } };
    },
    snapshot() {
      const metrics = value => ({ ...value, averageDurationMs: value.requests ? Math.round(value.totalDurationMs / value.requests) : 0 });
      return {
        startedAt, uptimeSeconds: Math.max(0, Math.floor((now() - started) / 1000)),
        totals: metrics(totals), categories: Object.fromEntries(CATEGORIES.map(name => [name, metrics(categories[name])])),
        errors: { ...errors }, recentFailures: recentFailures.map(item => ({ ...item })), limits: { ...DIAGNOSTIC_LIMITS },
      };
    },
  };
}
