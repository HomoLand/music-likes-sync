import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { once } from 'node:events';
import { spawn } from 'node:child_process';

async function localServer(t, snapshots = false) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mls-http-'));
  if (snapshots) {
    await fs.mkdir(path.join(root, 'data'));
    for (const platform of ['apple', 'qq']) {
      const tracks = [{ id: platform, title: platform, artist: platform, durationMs: 180000 }];
      await fs.writeFile(path.join(root, 'data', `${platform}.json`), JSON.stringify({ platform, tracks, method: 'musickit-api' }));
    }
  }
  const socket = net.createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  const app = new URL('../src/server.js', import.meta.url).href;
  const script = `
    let exchanges = 0, probes = 0;
    globalThis.fetch = async (url, init) => {
      if (${snapshots}) console.error('unexpected-provider-call');
      const { pathname } = new URL(url);
      if (pathname === '/connect/qrconnect') return new Response('<img src="/connect/qrcode/fixture">');
      if (pathname === '/connect/qrcode/fixture') return new Response('qr');
      if (pathname === '/connect/l/qrconnect') return new Response("window.wx_errcode=405;window.wx_code='fixture';");
      if (pathname.includes('getmyfav')) return Response.json({ code: ++probes === 1 ? 1000 : 0 });
      if (pathname === '/cgi-bin/musicu.fcg') {
        const body = JSON.parse(init.body);
        if (body.req?.method === 'Login') {
          if (++exchanges > 1) console.error('unexpected-provider-call');
          return Response.json({ code: 0, req: { code: 0, data: { musicid: 42, musickey: 'private-fixture', refresh_key: 'private-fixture' } } });
        }
        if (body.req_0?.method === 'GetPlaylistByUin') return Response.json({ req_0: { code: 0, data: { v_playlist: [{ dirId: 201, dirName: 'Favorites' }] } } });
      }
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
    assert.doesNotMatch(logs, /fixture-passphrase|private-fixture|unexpected-provider-call/);
  });
  await Promise.race([once(child.stdout, 'data'), closed.then(() => { throw new Error('Server exited early'); })]);
  return async (route, options = {}) => {
    const response = await fetch(`http://127.0.0.1:${port}${route}`, options);
    const text = await response.text();
    assert.doesNotMatch(text, /fixture-passphrase|private-fixture/);
    return { status: response.status, cookie: response.headers.get('set-cookie'), ...JSON.parse(text) };
  };
}

test('QR capture remains retryable until QQ write probe and playlist check both pass', async (t) => {
  const get = await localServer(t);
  const headers = { authorization: 'Bearer fixture-passphrase', 'content-type': 'application/json' };
  const post = (action, data) => get(`/api/qq/qr/${action}`, { method: 'POST', headers, body: JSON.stringify(data) });
  const { qr } = await post('start', { force: true });
  const key = qr.key;
  assert.equal((await post('check', { key })).status.code, 'credential_verifying');
  assert.equal((await get('/api/app/state', { headers })).data.validation.live.targets.qq.status, 'missing');
  assert.equal((await post('check', { key })).status.code, 'cookie_ready');
  assert.equal((await post('check', { key })).status.code, 'expired');
  assert.equal((await post('start', {})).status.code, 'credential_ready');
});

test('HTTP mode is authoritative, invalidates preview and rejects stale executions before contacting providers', async (t) => {
  const get = await localServer(t, true);
  const headers = { authorization: 'Bearer fixture-passphrase', 'content-type': 'application/json' };
  const post = (route, data) => get(route, { method: 'POST', headers, body: JSON.stringify(data) });
  const before = (await post('/api/sync/check', { mode: 'canonical_mirror' })).data;
  assert.equal(before.mode, 'union_convergence');
  const page = (await get('/api/sync/preview?target=apple&limit=1', { headers })).data;
  assert.equal(page.items[0].targetPlatform, 'apple');
  assert.equal(page.total, 1);
  assert.equal((await post('/api/sync/mode', { mode: 'invalid' })).status, 400);
  const switched = (await post('/api/sync/mode', { mode: 'canonical_mirror' })).data;
  assert.equal(switched.syncMode.id, 'canonical_mirror');
  assert.deepEqual(switched.autoSync.targets, ['qq']);
  assert.equal((await get('/api/sync/preview', { headers })).status, 409);
  assert.equal((await post('/api/sync/check', { mode: 'union_convergence' })).data.mode, 'canonical_mirror');
  const stale = await post('/api/sync/execute-additions', { previewId: before.previewId, dryRun: false });
  assert.equal(stale.status, 409);
  assert.match(stale.error, /预览/);
  // Identity review/apply routes must forward previewId (passing previewId clears preview-mismatch guard)
  const freshCheck = (await post('/api/sync/check', {})).data;
  const idReviewStale = await post('/api/ai/identity/review', { previewId: 'stale-id', consent: true });
  assert.equal(idReviewStale.status, 409);
  assert.match(idReviewStale.error, /同步预览已更新/);
  const idReviewFresh = await post('/api/ai/identity/review', { previewId: freshCheck.previewId, consent: true });
  assert.equal(idReviewFresh.status, 409);
  assert.doesNotMatch(idReviewFresh.error, /同步预览已更新/);
  const idApplyStale = await post('/api/ai/identity/apply', { previewId: 'stale-id', confirmText: 'APPLY HIGH CONFIDENCE AI IDENTITY DRAFTS' });
  assert.equal(idApplyStale.status, 409);
  assert.match(idApplyStale.error, /同步预览已更新/);
  const idApplyFresh = await post('/api/ai/identity/apply', { previewId: freshCheck.previewId, confirmText: 'APPLY HIGH CONFIDENCE AI IDENTITY DRAFTS' });
  assert.equal(idApplyFresh.status, 409);
  assert.doesNotMatch(idApplyFresh.error, /同步预览已更新/);
  assert.equal((await post('/api/qq/browser/open', {})).status, 404);
});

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
