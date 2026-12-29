import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mls-qr-'));
process.env.MUSIC_LIKES_SYNC_HOME = root;
after(() => fs.rm(root, { recursive: true, force: true }));
const { startQQMusicQrLogin, checkQQMusicQrLogin, completeQQMusicQrLogin, refreshQQCredentialHttp,
  hashQQGtk, hashPtqrToken, assertAllowedQQAuthUrl } = await import('../src/qq-auth-http.js');
const { verifyQQWriteAuth, parseCookie } = await import('../src/providers/qq.js');
const success = (data) => Response.json({ code: 0, req: { code: 0, data } });
const callback = 'https://y.qq.com/portal/wx_redirect.html';
const redirect = (location, headers = {}) => new Response(null, { status: 302, headers: { location, ...headers } });

function provider({ qq = [], wx = [], invalidState = false } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const { pathname, searchParams, hostname } = new URL(url);
    calls.push({ pathname, searchParams, hostname, ...init });
    switch (pathname) {
      case '/ptqrshow': return new Response('qr', { headers: { 'set-cookie': 'qrsig=fixture; Secure' } });
      case '/connect/qrconnect': return new Response('<img src="/connect/qrcode/fixture-uuid">');
      case '/connect/qrcode/fixture-uuid': return new Response('qr');
      case '/ptqrlogin': return new Response(`ptuiCB('${qq.shift() ?? 66}','0','https://ptlogin2.graph.qq.com/check_sig','0','ok','')`);
      case '/connect/l/qrconnect': {
        const code = wx.shift() ?? 408;
        if (typeof code === 'string') throw new DOMException('fixture', code);
        return new Response(`window.wx_errcode=${code};window.wx_code='fixture';`);
      }
      case '/check_sig': return redirect('https://graph.qq.com/oauth2.0/login_jump', { 'set-cookie': 'p_skey=fixture; Domain=.graph.qq.com; Secure' });
      case '/oauth2.0/login_jump': return new Response('ok');
      case '/oauth2.0/authorize': return redirect(`${callback}?code=fixture&state=${invalidState ? 'wrong' : init.body.get('state')}`);
      case '/cgi-bin/musicu.fcg': return success({ musicid: 42, musickey: 'fixture', refresh_key: 'fixture', openid: 'fixture', privateField: 'fixture' });
      default: throw new Error('unexpected request');
    }
  };
  return { calls, fetchImpl };
}

test('QQ scans, scoped redirects, OAuth state, single-use exchange and in-memory capture', async () => {
  const mock = provider({ qq: [66, 67, 0] });
  const qr = await startQQMusicQrLogin(mock);
  assert.equal(Date.parse(qr.expiresAt) - Date.parse(qr.createdAt), 120000);
  assert.match(qr.images.qq, /^data:image/);
  assert.match(qr.images.wechat, /^data:image/);
  assert.equal((await checkQQMusicQrLogin(qr.key)).waiting, true);
  assert.equal((await checkQQMusicQrLogin(qr.key)).code, 'scanned');
  const [first, second] = await Promise.all([checkQQMusicQrLogin(qr.key), checkQQMusicQrLogin(qr.key)]);
  assert.equal(first, second);
  assert.equal(first, await checkQQMusicQrLogin(qr.key));
  assert.equal(first.code, 'cookie_ready');
  assert.equal(first.capture.authMeta.loginType, 1);
  assert.equal(first.capture.authMeta.refresh_key, 'fixture');
  assert.equal(first.capture.authMeta.privateField, undefined);
  assert.equal(parseCookie(first.capture.cookie).qm_keyst, 'fixture');
  const poll = mock.calls.find((call) => call.pathname === '/ptqrlogin');
  assert.equal(poll.searchParams.get('ptqrtoken'), String(hashPtqrToken('fixture')));
  assert.equal(poll.headers.cookie, 'qrsig=fixture');
  const auth = mock.calls.filter((call) => call.pathname.endsWith('/authorize'));
  assert.equal(auth.length, 1);
  assert.equal(auth[0].headers.cookie, 'p_skey=fixture');
  assert.match(auth[0].body.get('state'), /^[a-f0-9]{24}$/);
  assert.equal(auth[0].body.get('g_tk'), String(hashQQGtk('fixture')));
  const exchange = mock.calls.filter((call) => call.hostname === 'u.y.qq.com');
  assert.equal(exchange.length, 1);
  assert.equal(exchange[0].headers.cookie, undefined);
  assert.equal(JSON.parse(exchange[0].body).req.method, 'QQLogin');
  for (const call of mock.calls) {
    assert.equal(call.redirect, call.hostname.endsWith('graph.qq.com') ? 'manual' : 'error');
  }
  assert.deepEqual(await fs.readdir(root), []);
  completeQQMusicQrLogin(qr.key);
  assert.equal((await checkQQMusicQrLogin(qr.key)).code, 'expired');
});

test('WeChat long polls survive transient aborts and reuse last scan status', async () => {
  const mock = provider({ wx: ['TimeoutError', 'AbortError', 404, 405] });
  const { key } = await startQQMusicQrLogin(mock);
  for (let i = 0; i < 3; i++) assert.equal((await checkQQMusicQrLogin(key)).waiting, true);
  const result = await checkQQMusicQrLogin(key);
  assert.equal(result.capture.authMeta.loginType, 2);
  assert.equal(mock.calls.filter((call) => call.hostname.startsWith('lp.')).at(-1).searchParams.get('last'), '404');
  const body = JSON.parse(mock.calls.at(-1).body);
  assert.equal(body.req.module, 'music.login.LoginServer');
  assert.equal(body.req.param.strAppid, 'wx48db31d50e334801');
  assert.equal(body.comm.g_tk, 5381);
});

test('simultaneous confirmations have one winner and wrong OAuth state never reaches exchange', async () => {
  const mock = provider({ qq: [0], wx: [405] });
  const { key } = await startQQMusicQrLogin(mock);
  const results = await Promise.all(Array.from({ length: 6 }, () => checkQQMusicQrLogin(key)));
  assert.ok(results.every((result) => result.done));
  assert.equal(mock.calls.filter((call) => call.hostname === 'u.y.qq.com').length, 1);
  const bad = provider({ qq: [0], invalidState: true });
  const qr = await startQQMusicQrLogin(bad);
  await assert.rejects(checkQQMusicQrLogin(qr.key), (error) => !/fixture|cookie|skey|keyst|refresh_key/i.test(error.message));
  assert.ok(!bad.calls.some((call) => call.hostname === 'u.y.qq.com'));
});

test('auth redirect allowlist is exact and errors redact URLs', () => {
  for (const url of ['http://graph.qq.com', 'https://graph.qq.com.evil.test', 'https://graph.qq.com:123', 'https://user:fixture@graph.qq.com', 'https://u.y.qq.com']) {
    assert.throws(() => assertAllowedQQAuthUrl(`${url}/?code=fixture`), (error) => !error.message.includes('fixture'));
  }
  assert.equal(assertAllowedQQAuthUrl(callback).hostname, 'y.qq.com');
});

test('silent renewal requires matching account and login type, valid business codes and a returned key', async () => {
  const cookie = 'uin=42; login_type=1; qm_keyst=fixture';
  const authMeta = { musicid: 42, str_musicid: '42', loginType: 1, refresh_key: 'fixture' };
  const requests = [];
  const fetchImpl = async (_, init) => {
    requests.push(JSON.parse(init.body).req.param);
    return success({ musicid: 42, musickey: 'fixture', refresh_token: 'rotated' });
  };
  for (const mismatched of [{ musicid: 41 }, { str_musicid: '41' }, { loginType: 2 }]) {
    assert.equal(await refreshQQCredentialHttp({ cookie, authMeta: { ...authMeta, ...mismatched }, fetchImpl }), null);
  }
  assert.equal(requests.length, 0);
  const result = await refreshQQCredentialHttp({ cookie, authMeta, fetchImpl });
  assert.equal(result.refreshed, true);
  assert.equal(result.authMeta.refresh_key, 'rotated');
  assert.equal(requests[0].loginMode, 2);
  assert.equal(requests[0].str_musicid, '42');
  await refreshQQCredentialHttp({ cookie: `${cookie}; psrf_qqrefresh_token=own`, authMeta: { ...authMeta, musicid: 41 }, fetchImpl });
  assert.equal(requests[1].refresh_key, 'own');
  for (const failure of [() => success({}), () => success({ musicid: 77, musickey: 'fixture' }),
    () => Response.json({ code: 0, req: { code: 1, data: { musickey: 'fixture' } } }), () => { throw new Error(cookie); }]) {
    assert.equal(await refreshQQCredentialHttp({ cookie, authMeta, fetchImpl: failure }), null);
  }
  const viaHeader = await refreshQQCredentialHttp({ cookie, authMeta, fetchImpl: async () => {
    const res = success({}); res.headers.set('set-cookie', 'qm_keyst=fixture; Secure'); return res;
  } });
  assert.equal(viaHeader.refreshed, true);
});

test('write auth distinguishes business denial, missing keys and upstream outage', async () => {
  const cookie = 'uin=42; qm_keyst=fixture';
  await assert.rejects(verifyQQWriteAuth('uin=42'), { authExpired: true });
  for (const code of [1000, -1, undefined]) {
    await assert.rejects(verifyQQWriteAuth(cookie, { fetchImpl: async () => Response.json({ code }) }), { authExpired: true });
  }
  await assert.rejects(verifyQQWriteAuth(cookie, { fetchImpl: async () => new Response(null, { status: 503 }) }), (e) => !e.authExpired);
  assert.ok(await verifyQQWriteAuth(cookie, { fetchImpl: async () => Response.json({ code: '0' }) }));
});
