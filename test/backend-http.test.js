import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { once } from 'node:events';
import { spawn } from 'node:child_process';

async function localServer(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mls-http-'));
  const socket = net.createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  const app = new URL('../src/server.js', import.meta.url).href;
  const script = `
    globalThis.fetch = async (url) => {
      if (String(url).includes('amp-api.music.apple.com')) {
        await new Promise(resolve => setTimeout(resolve, 650));
        return new Response('', { status: 401 });
      }
      throw new Error('No external requests allowed');
    };
    await import(${JSON.stringify(app)});
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { cwd: root, env: {
    ...process.env, NODE_ENV: 'test', PORT: String(port), HOST: '127.0.0.1', MUSIC_LIKES_SYNC_HOME: root,
    MUSIC_LIKES_SYNC_ACCESS_TOKEN: 'fixture-passphrase', APPLE_DEVELOPER_TOKEN: 'mock-dev', BARK_URL: '',
    AI_API_KEY: '', OPENAI_API_KEY: '', DEEPSEEK_API_KEY: '', MUSIC_LIKES_SYNC_OTEL_ENABLED: '0',
  } });
  let logs = '';
  child.stdout.on('data', (chunk) => { logs += chunk; });
  child.stderr.on('data', (chunk) => { logs += chunk; });
  const closed = once(child, 'close');
  t.after(async () => {
    child.kill(); await closed; await fs.rm(root, { recursive: true, force: true });
    assert.doesNotMatch(logs, /fixture-passphrase|private-fixture/);
  });
  await Promise.race([once(child.stdout, 'data'), closed.then(() => { throw new Error('Server exited early'); })]);
  return async (route, options = {}) => {
    const response = await fetch(`http://127.0.0.1:${port}${route}`, options);
    const text = await response.text();
    assert.doesNotMatch(text, /fixture-passphrase|private-fixture/);
    return { status: response.status, cookie: response.headers.get('set-cookie'), ...JSON.parse(text) };
  };
}

test('HTTP sessions, isolated progress, cached state, secret handling and deletion guard', { timeout: 15000 }, async (t) => {
  const get = await localServer(t);
  const post = (route, data, headers) => get(route, {
    method: 'POST',
    body: JSON.stringify(data),
    headers: { 'content-type': 'application/json', ...headers },
  });
  assert.equal((await get('/healthz')).ok, true);
  assert.equal((await get('/api/auth/session')).authenticated, false);
  assert.equal((await get('/api/app/state')).status, 401);
  // CSRF / non-JSON protection
  assert.equal((await get('/api/auth/session', { method: 'POST', body: '{}', headers: { 'content-type': 'text/plain' } })).status, 415);
  assert.equal((await post('/api/auth/session', { token: 'fixture-passphrase' }, { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await post('/api/auth/session', { token: 'fixture-passphrase' }, { origin: 'https://evil.invalid' })).status, 403);
  assert.equal((await post('/api/auth/session', { token: 'incorrect' })).status, 401);
  const login = await post('/api/auth/session', { token: 'fixture-passphrase' });
  assert.match(login.cookie, /HttpOnly; SameSite=Lax; Path=\//);
  const headers = { cookie: login.cookie.split(';')[0] };
  const auth = { authorization: 'Bearer fixture-passphrase' };
  assert.equal((await get('/api/app/state', { headers: auth })).data.accessControl.enabled, true);
  assert.equal((await post('/api/mirror/apply', { dryRun: false, actions: ['remove'] }, headers)).status, 409);
  assert.equal((await post('/api/ai/provider', { provider: 'custom', baseUrl: 'https://example.invalid', apiKey: 'private-fixture-ai' }, headers)).data.hasSavedKey, true);
  assert.equal((await post('/api/ai/provider/test', { consent: true, baseUrl: 'https://other.invalid' }, headers)).status, 400);
  assert.equal((await post('/api/notify/bark', { url: 'https://example.invalid/private-fixture-bark' }, headers)).data.configured, true);
  assert.equal((await post('/api/apple/token', { musicUserToken: 'private-fixture-mut', skipVerify: true }, headers)).data.tokenSaved, true);
  assert.equal((await post('/api/qq/check-health', {}, headers)).data.status, 'missing');
  const state = (await get('/api/app/state', { headers })).data;
  assert.equal(state.platforms[0].authMode, 'http-token');
  assert.deepEqual(state.platforms.map((platform) => platform.platform), ['apple', 'qq']);
  assert.equal(state.latestPreview.buckets.length, 5);
  assert.equal(state.autoSync.aiAutoResolve, false);
  const refresh = post('/api/apple/refresh', {}, headers);
  const progress = async () => (await get('/api/sync/progress', { headers })).progress;
  for (let i = 0; i < 10 && !(await progress()).active; i++) await new Promise((resolve) => setTimeout(resolve, 20));
  const active = await progress();
  assert.equal(active.active, true);
  assert.ok((await post('/api/sync/media', {}, headers)).status >= 400);
  assert.equal((await progress()).active, true);
  assert.equal((await progress()).runToken, active.runToken);
  assert.equal((await refresh).status, 409);
  assert.equal((await progress()).active, false);
  assert.equal((await get('/api/apple/token', { method: 'DELETE', headers })).data.tokenSaved, false);
  await get('/api/auth/session', { method: 'DELETE', headers });
  assert.equal((await get('/api/app/state', { headers })).status, 401);
});
