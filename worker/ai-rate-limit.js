const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const GLOBAL_SUBJECT = 'global';
export const AI_LIMITS = Object.freeze({ requestsPerMinute: 6, requestsPerDay: 40, globalRequestsPerDay: 300, concurrentRequests: 1, globalConcurrentRequests: 4, minuteWindow: 'rolling', dayTimezone: 'UTC', scope: 'persistent-d1', leaseSeconds: 120 });

export class AiQuotaUnavailableError extends Error {
  constructor() { super('AI 使用额度暂时无法确认，请稍后重试'); this.name = 'AiQuotaUnavailableError'; }
}
const unavailable = () => new AiQuotaUnavailableError();
const secondsUntil = (future, now) => Math.max(1, Math.ceil((future - now) / 1000));
const validBatch = (results, count) => Array.isArray(results) && results.length === count && results.every(result => result?.success === true);

/** Identity itself never enters D1: only a domain-separated, irreversible SHA-256 digest. */
export async function hashAiUser(user) {
  const bytes = new TextEncoder().encode(`flowline-ai-quota-v1\u0000${user}`);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('');
}

/**
 * D1 batch is one SQLite transaction. The guarded lease INSERT and both quota
 * increments commit together; no read/modify/write window exists across workers.
 * Only hashes, counts and short-lived lease timestamps are stored, never prompts.
 */
export function createD1AiRateLimiter(db, { now = Date.now } = {}) {
  if (!db || typeof db.prepare !== 'function' || typeof db.batch !== 'function') throw unavailable();
  const bind = (sql, ...values) => db.prepare(sql).bind(...values);
  return {
    async status() {
      try {
        const checks = await db.batch([
          db.prepare('SELECT subject, utc_day, requests FROM ai_usage_days LIMIT 0'),
          db.prepare('SELECT token, user_hash, started_at, expires_at FROM ai_request_leases LIMIT 0'),
        ]);
        if (!validBatch(checks, 2)) throw unavailable();
        return { ...AI_LIMITS };
      } catch { throw unavailable(); }
    },
    async acquire(user) {
      const timestamp = now();
      if (!Number.isSafeInteger(timestamp) || timestamp < 0) throw unavailable();
      const day = Math.floor(timestamp / DAY_MS), cutoff = timestamp - MINUTE_MS;
      let userHash;
      try { userHash = await hashAiUser(user); } catch { throw unavailable(); }
      const subject = `user:${userHash}`;
      const token = crypto.randomUUID(), expiresAt = timestamp + AI_LIMITS.leaseSeconds * 1000;
      let records;
      try {
        const statements = [
          bind('DELETE FROM ai_request_leases WHERE started_at <= ? AND expires_at <= ?', cutoff, timestamp),
          // Keep yesterday while pre-midnight requests can still be in flight.
          bind('DELETE FROM ai_usage_days WHERE utc_day < ?', day - 1),
          bind(`INSERT INTO ai_request_leases (token, user_hash, started_at, expires_at)
            SELECT ?, ?, ?, ?
            WHERE NOT EXISTS (SELECT 1 FROM ai_request_leases WHERE user_hash = ? AND expires_at > ?)
              AND (SELECT COUNT(*) FROM ai_request_leases WHERE expires_at > ?) < ?
              AND (SELECT COUNT(*) FROM ai_request_leases WHERE user_hash = ? AND started_at > ?) < ?
              AND COALESCE((SELECT requests FROM ai_usage_days WHERE subject = ? AND utc_day = ?), 0) < ?
              AND COALESCE((SELECT requests FROM ai_usage_days WHERE subject = ? AND utc_day = ?), 0) < ?
            RETURNING token`, token, userHash, timestamp, expiresAt, userHash, timestamp, timestamp, AI_LIMITS.globalConcurrentRequests, userHash, cutoff, AI_LIMITS.requestsPerMinute, subject, day, AI_LIMITS.requestsPerDay, GLOBAL_SUBJECT, day, AI_LIMITS.globalRequestsPerDay),
          bind(`INSERT INTO ai_usage_days (subject, utc_day, requests)
            SELECT ?, ?, 1 WHERE EXISTS (SELECT 1 FROM ai_request_leases WHERE token = ?)
            ON CONFLICT(subject, utc_day) DO UPDATE SET requests = requests + 1`, subject, day, token),
          bind(`INSERT INTO ai_usage_days (subject, utc_day, requests)
            SELECT ?, ?, 1 WHERE EXISTS (SELECT 1 FROM ai_request_leases WHERE token = ?)
            ON CONFLICT(subject, utc_day) DO UPDATE SET requests = requests + 1`, GLOBAL_SUBJECT, day, token),
          bind(`SELECT
            (SELECT COUNT(*) FROM ai_request_leases WHERE user_hash = ? AND expires_at > ?) AS user_active,
            (SELECT COUNT(*) FROM ai_request_leases WHERE expires_at > ?) AS global_active,
            (SELECT COUNT(*) FROM ai_request_leases WHERE user_hash = ? AND started_at > ?) AS minute_count,
            (SELECT MIN(started_at) FROM ai_request_leases WHERE user_hash = ? AND started_at > ?) AS first_start,
            COALESCE((SELECT requests FROM ai_usage_days WHERE subject = ? AND utc_day = ?), 0) AS user_day,
            COALESCE((SELECT requests FROM ai_usage_days WHERE subject = ? AND utc_day = ?), 0) AS global_day`, userHash, timestamp, timestamp, userHash, cutoff, userHash, cutoff, subject, day, GLOBAL_SUBJECT, day),
        ];
        records = await db.batch(statements);
        if (!validBatch(records, statements.length)) throw unavailable();
      } catch { throw unavailable(); }
      if (records[2].results?.some(row => row.token === token)) {
        // A delayed DB response must not leave less time than the 80s provider
        // deadline plus a safety margin. Keep this uncertain lease until expiry.
        if (now() > expiresAt - 85_000) throw unavailable();
        let released = false;
        return { allowed: true, async release() {
          if (released) return;
          try {
            // Retain the start for the rolling minute window after releasing concurrency.
            const result = await bind('UPDATE ai_request_leases SET expires_at = 0 WHERE token = ? AND user_hash = ?', token, userHash).run();
            if (result?.success !== true) throw unavailable();
            released = true;
          } catch { throw unavailable(); }
        } };
      }
      const state = records[5].results?.[0];
      if (!state) throw unavailable();
      if (state.user_active >= AI_LIMITS.concurrentRequests) return { allowed: false, code: 'busy', retryAfter: 1 };
      if (state.global_active >= AI_LIMITS.globalConcurrentRequests) return { allowed: false, code: 'global_busy', retryAfter: 2 };
      if (state.minute_count >= AI_LIMITS.requestsPerMinute) return { allowed: false, code: 'rate_limited', retryAfter: secondsUntil(Number(state.first_start) + MINUTE_MS, timestamp) };
      if (state.user_day >= AI_LIMITS.requestsPerDay) return { allowed: false, code: 'daily_limit', retryAfter: secondsUntil((day + 1) * DAY_MS, timestamp) };
      if (state.global_day >= AI_LIMITS.globalRequestsPerDay) return { allowed: false, code: 'global_daily_limit', retryAfter: secondsUntil((day + 1) * DAY_MS, timestamp) };
      // Unknown/partial state must never permit a paid model request.
      throw unavailable();
    },
  };
}

/** Explicit test/local injection only. Production never chooses an in-memory limiter. */
export function createAiRateLimiter({ now = Date.now, limit = AI_LIMITS.requestsPerMinute, windowMs = MINUTE_MS } = {}) {
  const users = new Map(); let globalStarts = [], active = 0;
  return {
    async status() { return { ...AI_LIMITS, requestsPerMinute: limit, scope: 'explicit-local-memory' }; },
    acquire(user) {
      const timestamp = now(), day = Math.floor(timestamp / DAY_MS);
      for (const [id, state] of users) if (!state.active && state.day < day && state.starts.every(start => start <= timestamp - windowMs)) users.delete(id);
      globalStarts = globalStarts.filter(start => Math.floor(start / DAY_MS) === day);
      const state = users.get(user) || { starts: [], active: false, day, daily: 0 };
      if (state.day !== day) { state.day = day; state.daily = 0; }
      state.starts = state.starts.filter(start => start > timestamp - windowMs); users.set(user, state);
      if (state.active) return { allowed: false, code: 'busy', retryAfter: 1 };
      if (active >= AI_LIMITS.globalConcurrentRequests) return { allowed: false, code: 'global_busy', retryAfter: 2 };
      if (state.starts.length >= limit) return { allowed: false, code: 'rate_limited', retryAfter: secondsUntil(state.starts[0] + windowMs, timestamp) };
      if (state.daily >= AI_LIMITS.requestsPerDay) return { allowed: false, code: 'daily_limit', retryAfter: secondsUntil((day + 1) * DAY_MS, timestamp) };
      if (globalStarts.length >= AI_LIMITS.globalRequestsPerDay) return { allowed: false, code: 'global_daily_limit', retryAfter: secondsUntil((day + 1) * DAY_MS, timestamp) };
      state.starts.push(timestamp); state.daily++; state.active = true; globalStarts.push(timestamp); active++;
      let released = false;
      return { allowed: true, release() { if (!released) { released = true; state.active = false; active--; } } };
    },
  };
}
