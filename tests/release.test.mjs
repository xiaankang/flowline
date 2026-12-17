import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { releasePlan, publishRelease } from '../scripts/release.mjs';

const SHA = 'a'.repeat(40), OTHER = 'b'.repeat(40), ANNOTATION = 'c'.repeat(40);
const TOKEN = 'test-token-must-never-appear-in-errors';
function input() {
  return {
    env: { GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main', GITHUB_REPOSITORY: 'example/flowline', GITHUB_SHA: SHA },
    event: { ref: 'refs/heads/main', after: SHA, head_commit: { id: SHA, message: 'release: v1.2.0\n\nVerified canvas release.' }, repository: { full_name: 'example/flowline', default_branch: 'main' } },
    packageJson: { version: '1.2.0' },
    changelog: '# 更新记录\n\n## 1.2.0 — 画布操作升级（2026-12-10）\n\n- 调整画布操作。\n\n## 1.1.5 — Earlier\n\n- Old notes.\n',
  };
}
const plan = () => releasePlan(input());
const ref = (name, sha = SHA, type = 'commit') => ({ ref: `refs/${name}`, object: { sha, type } });
const release = (p = plan()) => ({ id: 7, tag_name: p.tag, target_commitish: p.sha, name: p.name, body: p.body, draft: false, prerelease: false });

/** Stateful REST double: exercises recovery and conflicts against persisted refs/releases. */
function github({ tag = null, existing = null, hook } = {}) {
  const state = { main: SHA, tag, release: existing, commitTitle: 'release: v1.2.0', annotations: new Map(), requests: [], writes: [] };
  const fetchImpl = async (url, options) => {
    assert.ok(url.startsWith('https://api.github.com/repos/example/flowline/'));
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, `Bearer ${TOKEN}`);
    assert.ok(options.signal instanceof AbortSignal);
    const route = url.slice('https://api.github.com/repos/example/flowline'.length), method = options.method;
    const request = { route, method, body: options.body && JSON.parse(options.body) };
    state.requests.push(request);
    if (method !== 'GET') state.writes.push(request);
    const intercepted = await hook?.(request, state);
    if (intercepted) return intercepted;
    if (method === 'GET' && route === '/git/ref/heads/main') return Response.json(ref('heads/main', state.main));
    if (method === 'GET' && route === `/commits/${SHA}`) return Response.json({ sha: SHA, commit: { message: state.commitTitle } });
    if (method === 'GET' && route === '/git/ref/tags/v1.2.0') return state.tag ? Response.json(state.tag) : Response.json({}, { status: 404 });
    if (method === 'GET' && route.startsWith('/git/tags/')) {
      const data = state.annotations.get(route.slice('/git/tags/'.length));
      return Response.json(data || {}, { status: data ? 200 : 404 });
    }
    if (method === 'GET' && route === '/releases/tags/v1.2.0') return state.release ? Response.json(state.release) : Response.json({}, { status: 404 });
    if (method === 'POST' && route === '/git/refs') {
      if (state.tag) return Response.json({}, { status: 422 });
      assert.deepEqual(request.body, { ref: 'refs/tags/v1.2.0', sha: SHA });
      state.tag = ref('tags/v1.2.0', request.body.sha);
      return Response.json(state.tag, { status: 201 });
    }
    if (method === 'POST' && route === '/releases') {
      if (state.release) return Response.json({}, { status: 422 });
      let target = state.tag?.object;
      while (target?.type === 'tag') target = state.annotations.get(target.sha)?.object;
      assert.equal(target?.sha, SHA, 'tag must exist at the tested commit before publication');
      state.release = { id: 7, ...request.body };
      return Response.json(state.release, { status: 201 });
    }
    throw new Error(`Unexpected ${method} ${route}`);
  };
  return { state, fetchImpl, run: (p = plan()) => publishRelease(p, { token: TOKEN, fetchImpl }) };
}

test('release intent requires stable version, exact main push identity and newest notes', () => {
  const p = plan();
  assert.equal(p.tag, 'v1.2.0');
  assert.equal(p.sha, SHA);
  assert.match(p.body, /^## 1\.2\.0/);
  assert.doesNotMatch(p.body, /Old notes|1\.1\.5/);
  assert.ok(Object.isFrozen(p));
  const cases = [
    x => x.env.GITHUB_ACTIONS = 'false',
    x => x.env.GITHUB_EVENT_NAME = 'pull_request',
    x => x.env.GITHUB_EVENT_NAME = 'workflow_dispatch',
    x => x.env.GITHUB_REF = 'refs/heads/feature',
    x => x.event.ref = 'refs/heads/feature',
    x => x.event.deleted = true,
    x => x.event.repository.full_name = 'someone/other',
    x => x.env.GITHUB_REPOSITORY = 'example/flowline/extra',
    x => x.event.repository.default_branch = 'development',
    x => x.event.after = OTHER,
    x => x.event.head_commit.id = OTHER,
    x => x.env.GITHUB_SHA = 'short-sha',
    x => x.event.head_commit.message = 'release: v1.2.1',
    x => x.event.head_commit.message = 'release: v1.2.0 extra',
    x => x.event.head_commit.message = 'fix: v1.2.0',
    x => x.packageJson.version = '1.2.0-rc.1',
    x => x.packageJson.version = '01.2.0',
    x => x.changelog = '## 1.2.1\nnew\n## 1.2.0\nold',
    x => x.changelog = '## 1.2.0\n  \n## 1.1.5\nold',
    x => x.changelog = '',
  ];
  for (const mutate of cases) { const data = input(); mutate(data); assert.throws(() => releasePlan(data), /Refusing release/); }
});

test('only positive N.0.0 releases add desktop installers to the two Linux builds', () => {
  for (const [version, scope] of [['1.0.0', 'full'], ['2.0.0', 'full'], ['10.0.0', 'full'], ['0.0.0', 'docker'], ['1.8.0', 'docker'], ['2.0.1', 'docker'], ['10.10.0', 'docker']]) {
    const data = input();
    data.packageJson.version = version;
    data.event.head_commit.message = 'release: v' + version;
    data.changelog = '## ' + version + '\n\n- Release notes';
    const result = releasePlan(data);
    assert.equal(result.scope, scope, version);
    assert.equal(result.body.includes('https://github.com/example/flowline/blob/main/desktop/README.md'), scope === 'docker');
  }
});

test('fresh release creates only the exact tested tag and release, then reads them back', async () => {
  const api = github(), result = await api.run();
  assert.deepEqual(result, { created: true, tag: 'v1.2.0', sha: SHA, url: 'https://github.com/example/flowline/releases/tag/v1.2.0' });
  assert.deepEqual(api.state.writes.map(x => [x.method, x.route]), [['POST', '/git/refs'], ['POST', '/releases']]);
  assert.deepEqual(api.state.release, release());
  assert.ok(api.state.requests.findIndex(x => x.route === '/releases' && x.method === 'POST') < api.state.requests.findLastIndex(x => x.route === '/releases/tags/v1.2.0'));
  const repeat = await api.run();
  assert.equal(repeat.created, false);
  assert.equal(api.state.writes.length, 2, 'an identical rerun does not write or replace anything');
});

test('a previously created matching tag resumes an interrupted release without moving the tag', async () => {
  const api = github({ tag: ref('tags/v1.2.0') });
  assert.equal((await api.run()).created, true);
  assert.deepEqual(api.state.writes.map(x => x.route), ['/releases']);
});

test('an existing different tag is refused before any write', async () => {
  const api = github({ tag: ref('tags/v1.2.0', OTHER) });
  await assert.rejects(api.run(), /existing tag points to another commit/);
  assert.equal(api.state.writes.length, 0);
});

test('matching annotated tags are peeled and never rewritten', async () => {
  for (const existing of [null, release()]) {
    const api = github({ tag: ref('tags/v1.2.0', ANNOTATION, 'tag'), existing });
    api.state.annotations.set(ANNOTATION, { sha: ANNOTATION, object: { type: 'commit', sha: SHA } });
    assert.equal((await api.run()).created, !existing);
    assert.ok(api.state.writes.every(request => request.route === '/releases'));
    assert.equal(api.state.tag.object.sha, ANNOTATION);
  }
});

test('annotation cycles, deep chains, unexpected references and noncommit targets fail closed', async () => {
  const cases = [
    api => api.state.tag = ref('tags/other'),
    api => api.state.tag = ref('tags/v1.2.0', SHA, 'tree'),
    api => { api.state.tag = ref('tags/v1.2.0', ANNOTATION, 'tag'); api.state.annotations.set(ANNOTATION, { sha: ANNOTATION, object: { type: 'tag', sha: ANNOTATION } }); },
    api => { api.state.tag = ref('tags/v1.2.0', ANNOTATION, 'tag'); api.state.annotations.set(ANNOTATION, { sha: OTHER, object: { type: 'commit', sha: SHA } }); },
    api => { api.state.tag = ref('tags/v1.2.0', ANNOTATION, 'tag'); api.state.annotations.set(ANNOTATION, { sha: ANNOTATION, object: { type: 'commit', sha: OTHER } }); },
    api => { const chain = Array.from({ length: 10 }, (_, i) => (i + 1).toString(16).repeat(40)); api.state.tag = ref('tags/v1.2.0', chain[0], 'tag'); chain.forEach((sha, i) => api.state.annotations.set(sha, { sha, object: { type: 'tag', sha: chain[(i + 1) % chain.length] } })); },
  ];
  for (const configure of cases) { const api = github(); configure(api); await assert.rejects(api.run(), /Refusing release/); assert.equal(api.state.writes.length, 0); }
});

test('mismatched existing release fields are never updated or deleted', async () => {
  for (const patch of [{ target_commitish: OTHER }, { tag_name: 'v1.2.1' }, { name: 'different' }, { body: 'different' }, { draft: true }, { prerelease: true }]) {
    const api = github({ tag: ref('tags/v1.2.0'), existing: { ...release(), ...patch } });
    await assert.rejects(api.run(), /existing release does not match/);
    assert.equal(api.state.writes.length, 0);
  }
  const orphan = github({ existing: release() });
  await assert.rejects(orphan.run(), /existing release has no matching tag/);
  assert.equal(orphan.state.writes.length, 0);
});

test('remote main or release commit mismatch stops before any mutation', async () => {
  for (const setup of [api => api.state.main = OTHER, api => api.state.commitTitle = 'fix: ordinary work']) {
    const api = github(); setup(api); await assert.rejects(api.run(), /Refusing release/); assert.equal(api.state.writes.length, 0);
  }
});

test('idempotent rerun requires the matching tag to survive its final verification', async () => {
  const api = github({ tag: ref('tags/v1.2.0'), existing: release(), hook(request, state) { if (request.route === '/releases/tags/v1.2.0') state.tag = null; } });
  await assert.rejects(api.run(), /existing release tag could not be confirmed/);
  assert.equal(api.state.writes.length, 0);
});

test('main advancing during preflight stops tag creation', async () => {
  const api = github({ hook(request, state) { if (request.route === '/releases/tags/v1.2.0') state.main = OTHER; } });
  await assert.rejects(api.run(), /main has advanced/);
  assert.equal(api.state.writes.length, 0);
});

test('main advancing after tag creation leaves the tag but does not publish', async () => {
  const api = github({ hook(request, state) { if (request.route === '/git/ref/tags/v1.2.0' && state.tag) state.main = OTHER; } });
  await assert.rejects(api.run(), /main has advanced/);
  assert.deepEqual(api.state.writes.map(x => x.route), ['/git/refs']);
  assert.equal(api.state.tag.object.sha, SHA);
  assert.equal(api.state.release, null);
});

test('concurrent matching tag creation is accepted only after exact readback', async () => {
  for (const status of [409, 422]) {
    const api = github({ hook(request, state) { if (request.route === '/git/refs') { state.tag = ref('tags/v1.2.0'); return Response.json({}, { status }); } } });
    assert.equal((await api.run()).created, true);
    assert.equal(api.state.release.target_commitish, SHA);
  }
});

test('concurrent mismatched or missing tag after create conflict prevents publication', async () => {
  for (const tag of [ref('tags/v1.2.0', OTHER), null]) {
    const api = github({ hook(request, state) { if (request.route === '/git/refs') { state.tag = tag; return Response.json({}, { status: 422 }); } } });
    await assert.rejects(api.run(), /Refusing release/);
    assert.deepEqual(api.state.writes.map(x => x.route), ['/git/refs']);
    assert.equal(api.state.release, null);
  }
});

test('concurrent matching release is verified without overwriting it', async () => {
  const api = github({ tag: ref('tags/v1.2.0'), hook(request, state) { if (request.route === '/releases' && request.method === 'POST') { state.release = release(); return Response.json({}, { status: 422 }); } } });
  assert.equal((await api.run()).created, false);
  assert.deepEqual(api.state.writes.map(x => [x.method, x.route]), [['POST', '/releases']]);
});

test('a conflicting concurrent release is not mistaken for successful publication', async () => {
  const api = github({ tag: ref('tags/v1.2.0'), hook(request, state) { if (request.route === '/releases' && request.method === 'POST') { state.release = { ...release(), body: 'Other notes' }; return Response.json({}, { status: 422 }); } } });
  await assert.rejects(api.run(), /existing release does not match/);
  assert.equal(api.state.release.body, 'Other notes');
  assert.ok(api.state.writes.every(x => x.method === 'POST'));
});

test('missing or changed published tag fails the final verification', async () => {
  for (const tag of [null, ref('tags/v1.2.0', OTHER)]) {
    const api = github({ tag: ref('tags/v1.2.0'), hook(request, state) { if (request.route === '/releases/tags/v1.2.0' && state.release) state.tag = tag; } });
    await assert.rejects(api.run(), /Refusing release/);
  }
});

test('transport, malformed response and permission failures do not expose secrets or response bodies', async () => {
  const apis = [
    async () => { throw new Error(`network failure with ${TOKEN}`); },
    async () => new Response(TOKEN, { status: 403 }),
    async () => new Response(TOKEN, { status: 200 }),
  ];
  for (const fetchImpl of apis) {
    await assert.rejects(publishRelease(plan(), { token: TOKEN, fetchImpl }), error => { assert.doesNotMatch(error.message, new RegExp(TOKEN)); return /GitHub/.test(error.message); });
  }
  let calls = 0;
  await assert.rejects(publishRelease(plan(), { token: '', fetchImpl: () => { calls++; } }), /GITHUB_TOKEN is missing/);
  assert.equal(calls, 0);
});

test('CI release privileges are confined to the successful main-push release job', async () => {
  const workflow = await readFile(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const [testJob, releaseJob] = workflow.split('\n  release:\n');
  assert.match(testJob, /permissions:\n  contents: read/);
  assert.doesNotMatch(testJob, /contents: write|GITHUB_TOKEN:/);
  // The expression contains a colon followed by a space. Keep it inside a
  // folded YAML block: a plain unquoted scalar is rejected before any CI job runs.
  const intent = "github.event_name == 'push' && github.ref == 'refs/heads/main' && startsWith(github.event.head_commit.message, 'release: v')";
  assert.ok(testJob.includes('id: release_plan\n        if: >-\n          ' + intent));
  assert.match(testJob, /release_scope: \$\{\{ steps\.release_plan\.outputs\.scope \}\}/);
  assert.ok(testJob.includes('run: node scripts/release.mjs --plan >> "$GITHUB_OUTPUT"'));
  assert.ok(testJob.includes("  package:\n    if: needs.test.outputs.release_scope == 'docker' || needs.test.outputs.release_scope == 'full'\n    needs: [test, browser]"));
  assert.ok(testJob.includes("  desktop:\n    if: needs.test.outputs.release_scope == 'full'\n    needs: [test, browser]"));
  const condition = releaseJob.split('    needs:')[0].trim().replace(/\s+/g, ' ');
  assert.equal(condition, "if: >- always() && !cancelled() && " + intent +
    " && needs.test.result == 'success' && needs.browser.result == 'success' && needs.package.result == 'success'" +
    " && ((needs.test.outputs.release_scope == 'docker' && needs.desktop.result == 'skipped') ||" +
    " (needs.test.outputs.release_scope == 'full' && needs.desktop.result == 'success'))");
  assert.match(releaseJob, /needs: \[test, browser, package, desktop\]/);
  assert.ok(releaseJob.includes('FLOWLINE_RELEASE_SCOPE: ${{ needs.test.outputs.release_scope }}'));
  assert.match(releaseJob, /permissions:\n      contents: write/);
  assert.match(releaseJob, /ref: \$\{\{ github\.sha \}\}/);
  assert.match(releaseJob, /persist-credentials: false/);
  assert.match(testJob, /bash desktop\/test\/mac-install\.sh "desktop\/out\/\$INSTALLER" "\$OLD"/);
  assert.match(testJob, /node desktop\/test\/installed\.mjs "\$folder\/Flowline\.exe" "\$oldCopy\/Flowline\.exe"/);
  assert.match(testJob, /run: node desktop\/publish\.mjs/);
  assert.doesNotMatch(releaseJob, /run: node scripts\/release\.mjs/);
  assert.match(releaseJob, /run: node scripts\/publish-release-assets\.mjs/);
  assert.doesNotMatch(releaseJob, /\$\{\{\s*github\.event\.head_commit\.message/);
});
