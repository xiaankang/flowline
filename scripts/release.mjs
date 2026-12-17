import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const SHA = /^[a-f0-9]{40}$/;
const title = message => typeof message === 'string' ? message.split(/\r?\n/, 1)[0] : '';
const refuse = message => { throw new Error(`Refusing release: ${message}`); };

export function releaseScope(version) {
  const parts = typeof version === 'string' && VERSION.exec(version);
  if (!parts) refuse('package version must be a stable semantic version');
  const [, major, minor, patch] = parts;
  return major !== '0' && minor === '0' && patch === '0' ? 'full' : 'docker';
}

/** A release is an explicit, versioned main-branch push, never a PR or manual run. */
export function releasePlan({ env, event, packageJson, changelog }) {
  if (env.GITHUB_ACTIONS !== 'true' || env.GITHUB_EVENT_NAME !== 'push' || env.GITHUB_REF !== 'refs/heads/main' || event?.ref !== 'refs/heads/main' || event.deleted) refuse('only a main-branch push may publish');
  const repository = env.GITHUB_REPOSITORY, sha = env.GITHUB_SHA, version = packageJson?.version;
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository || '') || event.repository?.full_name !== repository || event.repository?.default_branch !== 'main') refuse('repository does not match the push');
  if (!SHA.test(sha || '') || event.after !== sha || event.head_commit?.id !== sha) refuse('push does not identify the tested commit');
  const scope = releaseScope(version);
  const tag = `v${version}`, commitTitle = `release: ${tag}`;
  if (title(event.head_commit?.message) !== commitTitle) refuse('commit title must exactly match package version');
  const sections = [...String(changelog).matchAll(/^## ([^\r\n]+)\r?$/gm)];
  const newest = sections[0], headingVersion = newest?.[1].match(/^((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))(?:[ \t].*)?$/)?.[1];
  if (headingVersion !== version) refuse('newest CHANGELOG section must match package version');
  const notes = String(changelog).slice(newest.index, sections[1]?.index ?? undefined).trim();
  if (!notes.slice(newest[0].length).trim()) refuse('release notes must not be empty');
  const body = scope === 'full' ? notes : notes +
    `\n\n本版仅提供 Linux Docker 部署包（amd64、arm64）。[下载 Windows 和 macOS 桌面版](https://github.com/${repository}/blob/main/desktop/README.md)`;
  return Object.freeze({ repository, sha, version, scope, tag, commitTitle, name: `Flowline ${tag}`, body });
}

export async function readReleasePlan(env = process.env) {
  if (!env.GITHUB_EVENT_PATH) refuse('GitHub push event is missing');
  const [event, packageJson, changelog] = await Promise.all([
    readFile(env.GITHUB_EVENT_PATH, 'utf8').then(JSON.parse),
    readFile(new URL('../package.json', import.meta.url), 'utf8').then(JSON.parse),
    readFile(new URL('../CHANGELOG.md', import.meta.url), 'utf8'),
  ]);
  return releasePlan({ env, event, packageJson, changelog });
}

/** Publish only after the CI job has passed. All writes are create-only. */
export async function publishRelease(plan, { token, fetchImpl = fetch } = {}) {
  if (typeof token !== 'string' || !token.trim()) refuse('GITHUB_TOKEN is missing');
  const prefix = `/repos/${plan.repository.split('/').map(encodeURIComponent).join('/')}`;
  async function request(route, { method = 'GET', body, missing = false, race = false } = {}) {
    let response;
    try {
      response = await fetchImpl(`https://api.github.com${prefix}${route}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(30000),
        headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch { throw new Error('GitHub request failed before a verified response'); }
    if (missing && response.status === 404) return null;
    if (race && [409, 422].includes(response.status)) return null;
    // Do not print response bodies, request headers or credentials on failure.
    if (!response.ok) throw new Error(`GitHub ${method} ${route} failed: HTTP ${response.status}`);
    try { return await response.json(); } catch { throw new Error('GitHub returned an invalid JSON response'); }
  }
  async function assertMain() {
    const ref = await request('/git/ref/heads/main');
    if (ref?.ref !== 'refs/heads/main' || ref.object?.type !== 'commit' || ref.object.sha !== plan.sha) refuse('main has advanced from the tested commit');
  }
  async function tagCommit() {
    const ref = await request(`/git/ref/tags/${encodeURIComponent(plan.tag)}`, { missing: true });
    if (!ref) return null;
    if (ref.ref !== `refs/tags/${plan.tag}`) refuse('tag reference is unexpected');
    let object = ref.object;
    const seen = new Set();
    while (object?.type === 'tag') {
      if (!SHA.test(object.sha || '') || seen.has(object.sha) || seen.size >= 8) refuse('annotated tag chain is invalid');
      seen.add(object.sha);
      const annotation = await request(`/git/tags/${object.sha}`);
      if (annotation?.sha !== object.sha) refuse('annotated tag response is unexpected');
      object = annotation.object;
    }
    if (object?.type !== 'commit' || !SHA.test(object.sha || '')) refuse('tag does not point to a commit');
    if (object.sha !== plan.sha) refuse('existing tag points to another commit');
    return object.sha;
  }
  function assertRelease(release) {
    if (!release || release.tag_name !== plan.tag || release.target_commitish !== plan.sha || release.name !== plan.name || release.body !== plan.body || release.draft !== false || release.prerelease !== false) refuse('existing release does not match this tested version and notes');
    return release;
  }
  const releaseRoute = `/releases/tags/${encodeURIComponent(plan.tag)}`;
  await assertMain();
  const commit = await request(`/commits/${plan.sha}`);
  if (commit?.sha !== plan.sha || title(commit.commit?.message) !== plan.commitTitle) refuse('remote commit title does not match the release');
  let existingTag = await tagCommit();
  const existingRelease = await request(releaseRoute, { missing: true });
  if (existingRelease) {
    assertRelease(existingRelease);
    if (!existingTag) refuse('existing release has no matching tag');
    await assertMain();
    if (!await tagCommit()) refuse('existing release tag could not be confirmed');
    return { created: false, tag: plan.tag, sha: plan.sha, url: `https://github.com/${plan.repository}/releases/tag/${plan.tag}` };
  }
  if (!existingTag) {
    await assertMain();
    // Creating the ref separately prevents POST /releases from adopting a
    // conflicting tag created after our first read. Never move an existing tag.
    await request('/git/refs', { method: 'POST', body: { ref: `refs/tags/${plan.tag}`, sha: plan.sha }, race: true });
    existingTag = await tagCommit();
    if (!existingTag) refuse('tag creation was not confirmed');
  }
  await assertMain();
  if (!await tagCommit()) refuse('tag disappeared before publishing');
  const created = await request('/releases', { method: 'POST', body: { tag_name: plan.tag, target_commitish: plan.sha, name: plan.name, body: plan.body, draft: false, prerelease: false }, race: true });
  if (created) assertRelease(created);
  assertRelease(await request(releaseRoute));
  if (!await tagCommit()) refuse('published tag could not be confirmed');
  return { created: !!created, tag: plan.tag, sha: plan.sha, url: `https://github.com/${plan.repository}/releases/tag/${plan.tag}` };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3 || process.argv[2] !== '--plan') refuse('expected --plan');
    const plan = await readReleasePlan();
    console.log('scope=' + plan.scope);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
