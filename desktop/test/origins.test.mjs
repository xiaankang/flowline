import assert from 'node:assert/strict';
import test from 'node:test';
import { isSameSite, serverOrigin } from '../origins.mjs';

test('team endpoints are HTTPS sites or loopback and never include credentials', () => {
  assert.equal(serverOrigin('https://team.example.org:8443/'), 'https://team.example.org:8443');
  assert.equal(serverOrigin('http://localhost:4173'), 'http://localhost:4173');
  for (const input of [null, '', 'file:///etc', 'javascript:void(0)', 'http://localhost.example.org/',
    'http://site.example.org', 'https://team.example.org/auth', 'https://site.example.org/?token=1',
    'https://u:p@site.example.org/', 'https://site.example.org/#abc'])
    assert.equal(serverOrigin(input), null);
});
test('desktop authorization headers only reach the precise active origin', () => {
  const origin = 'http://127.0.0.1:59101';
  assert.ok(isSameSite(origin + '/api/workspace', origin));
  for (const url of ['http://127.0.0.1:59102', 'http://127.0.0.1.example.com:59101', 'file:///tmp/',
    'blob:' + origin + '/1', 'https://127.0.0.1:59101/', 'http://localhost:59101', 'invalid'])
    assert.equal(isSameSite(url, origin), false);
});
