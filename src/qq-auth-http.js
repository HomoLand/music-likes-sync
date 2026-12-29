import { randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import { AuthSessionStore } from './auth-session.js';
import { parseCookie } from './providers/qq.js';
import { DATA_DIR, readJsonIfExists, readTextIfExists } from './utils.js';

const sessions = new AuthSessionStore();
const PT = 'https://ssl.ptlogin2.qq.com';
const WX = 'https://open.weixin.qq.com/connect';
const WX_APP = 'wx48db31d50e334801';
const CLIENT = '100497308';
const CALLBACK = 'https://y.qq.com/portal/wx_redirect.html';
const MUSIC = 'https://u.y.qq.com/cgi-bin/musicu.fcg';
const hosts = new Set(['ssl.ptlogin2.qq.com', 'ptlogin2.graph.qq.com', 'graph.qq.com', 'y.qq.com']);
const waiting = { done: false, waiting: true, code: 'waiting_for_scan', message: '请用手机 QQ 或微信扫码，并在手机上确认登录。' };
const expired = { done: false, waiting: false, code: 'expired', message: '二维码已失效，请重新扫码。' };

function hash(value, seed) {
  const text = String(value || '');
  for (let i = 0; i < text.length; i++) seed = (seed * 33 + text.charCodeAt(i)) & 0x7fffffff;
  return seed;
}
export const hashPtqrToken = (value) => hash(value, 0);
export const hashQQGtk = (value) => hash(value, 5381);

export function parsePtuiCB(text) {
  const fields = String(text).match(/ptuiCB\s*\(([^)]*)\)/)?.[1] || '';
  const values = Array.from(fields.matchAll(/(['"])(.*?)\1/g), (m) => m[2]);
  return { code: Number(values[0]), redirectUrl: values[2] || '' };
}

export function parseWechatPoll(text) {
  return { code: Number(text.match(/wx_errcode\s*=\s*(\d+)/)?.[1]), wxCode: text.match(/wx_code\s*=\s*['"]([^'"]+)/)?.[1] || '' };
}

export function assertAllowedQQAuthUrl(rawUrl) {
  let url;
  try { url = new URL(rawUrl); } catch { /* never expose the callback */ }
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port || !hosts.has(url.hostname)) {
    throw new Error('QQ 登录跳转地址不受信任。');
  }
  return url;
}

function setCookies(response) {
  return response.headers?.getSetCookie?.() || (response.headers?.get?.('set-cookie') || '').split(/,(?=\s*[^;,= ]+=)/).filter(Boolean);
}

function matches(host, domain) {
  return host === domain || host.endsWith(`.${domain}`);
}

// Host-only cookies never inherit to subdomains. Only accept parent domains within qq.com.
function storeCookies(jar, host, response) {
  for (const line of setCookies(response)) {
    const pair = line.split(';')[0];
    const index = pair.indexOf('=');
    if (index < 1) continue;
    const name = pair.slice(0, index).trim();
    const domain = line.match(/;\s*domain=\.?([^;\s]+)/i)?.[1].toLowerCase();
    if (domain && (!matches(domain, 'qq.com') || !matches(host, domain))) continue;
    const key = `${domain || host}:${name}`;
    if (/;\s*max-age=0\b/i.test(line)) jar.delete(key);
    else jar.set(key, { host, domain, name, value: pair.slice(index + 1) });
  }
}

function scopedCookie(jar, host) {
  return [...jar.values()].filter((entry) => entry.domain ? matches(host, entry.domain) : host === entry.host)
    .map(({ name, value }) => `${name}=${value}`).join('; ');
}

export function mergeQQAuthCookie(cookie, updates) {
  const fields = { ...parseCookie(cookie), ...(typeof updates === 'string' ? parseCookie(updates) : updates) };
  return Object.entries(fields).filter(([, value]) => value != null && !/[;\r\n]/.test(value))
    .map(([key, value]) => `${key}=${value}`).join('; ');
}

async function request(data, url, init = {}) {
  const host = new URL(url).hostname;
  const cookie = scopedCookie(data.jar, host);
  const response = await data.fetchImpl(String(url), {
    redirect: 'error', signal: AbortSignal.timeout(8000), ...init,
    headers: { ...init.headers, ...(cookie ? { cookie } : {}) },
  });
  if (!response.ok && !(init.redirect === 'manual' && [301, 302, 303, 307, 308].includes(response.status))) {
    throw Object.assign(new Error('登录服务暂时不可用。'), { status: response.status });
  }
  storeCookies(data.jar, host, response);
  return response;
}

async function image(data, url, signal) {
  const response = await request(data, url, { signal });
  const type = response.headers.get('content-type')?.match(/^image\/(png|jpeg|gif|webp)/)?.[0] || 'image/png';
  return `data:${type};base64,${Buffer.from(await response.arrayBuffer()).toString('base64')}`;
}

async function startQQ(data) {
  const url = `${PT}/ptqrshow?appid=716027609&e=2&l=M&s=3&d=72&v=4&t=${Math.random()}&daid=383&pt_3rd_aid=${CLIENT}`;
  const result = await image(data, url, AbortSignal.timeout(8000));
  const { qrsig } = parseCookie(scopedCookie(data.jar, 'ssl.ptlogin2.qq.com'));
  if (!qrsig) throw new Error('QQ 二维码不可用。');
  data.ptToken = hashPtqrToken(qrsig);
  return result;
}

async function startWechat(data) {
  const signal = AbortSignal.timeout(8000);
  const params = new URLSearchParams({ appid: WX_APP, redirect_uri: `${CALLBACK}?login_type=2&surl=https://y.qq.com/`,
    response_type: 'code', scope: 'snsapi_login', state: data.state });
  const html = await (await request(data, `${WX}/qrconnect?${params}`, { signal })).text();
  const uuid = html.match(/\/connect\/qrcode\/([\w-]+)/)?.[1];
  if (!uuid) throw new Error('微信二维码不可用。');
  const result = await image(data, `${WX}/qrcode/${uuid}`, signal);
  data.uuid = uuid;
  return result;
}

export async function startQQMusicQrLogin(options = {}) {
  sessions.clearPlatform('qq');
  const session = sessions.create('qq', { fetchImpl: options.fetchImpl || fetch, jar: new Map(), state: randomBytes(12).toString('hex') }, { ttlMs: 2 * 60 * 1000 });
  const [qq, wechat] = await Promise.allSettled([startQQ(session.data), startWechat(session.data)]);
  if (!qq.value && !wechat.value) {
    sessions.delete(session.id);
    throw new Error('获取登录二维码失败，请稍后重试。');
  }
  const { key, createdAt, expiresAt } = sessions.toPublic(session);
  return { key, createdAt, expiresAt, ...waiting, images: { qq: qq.value || '', wechat: wechat.value || '' } };
}

async function pollQQ(data) {
  const params = new URLSearchParams({ u1: 'https://graph.qq.com/oauth2.0/login_jump', ptqrtoken: data.ptToken,
    ptredirect: '0', h: '1', t: '1', g: '1', from_ui: '1', ptlang: '2052', action: `0-0-${Date.now()}`,
    js_ver: '22080914', js_type: '1', aid: '716027609', daid: '383', pt_3rd_aid: CLIENT });
  const response = await request(data, `${PT}/ptqrlogin?${params}`, { signal: AbortSignal.timeout(1800) });
  const { code, redirectUrl } = parsePtuiCB(await response.text());
  if (code === 0 && redirectUrl) return { channel: 'qq', redirectUrl };
  if (code === 65) delete data.ptToken;
  return { scanned: code === 67 };
}

async function pollWechat(data) {
  const url = `https://lp.open.weixin.qq.com/connect/l/qrconnect?uuid=${data.uuid}&last=${data.last || ''}`;
  const response = await request(data, url, { signal: AbortSignal.timeout(1500) });
  const { code, wxCode } = parseWechatPoll(await response.text());
  if (code === 405 && wxCode) return { channel: 'wechat', wxCode };
  if (code === 402 || code === 403) delete data.uuid;
  if (code === 404) data.last = code;
  return { scanned: code === 404 };
}

async function authorize(data, redirectUrl) {
  let url = assertAllowedQQAuthUrl(redirectUrl);
  let hops = 0;
  while (true) {
    const response = await request(data, url, { redirect: 'manual' });
    if (response.ok) break;
    const location = response.headers.get('location');
    if (!location || ++hops > 5) throw new Error('QQ 登录跳转异常。');
    url = assertAllowedQQAuthUrl(new URL(location, url));
  }
  const { p_skey, skey } = parseCookie(scopedCookie(data.jar, 'graph.qq.com'));
  const g_tk = hashQQGtk(p_skey || skey);
  const body = new URLSearchParams({ response_type: 'code', client_id: CLIENT,
    redirect_uri: `${CALLBACK}?login_type=1&surl=https://y.qq.com/`, scope: '', state: data.state,
    switch: '', from_ptlogin: '1', src: '1', update_auth: '1', openapi: '1010_1030', g_tk, auth_time: Date.now(), ui: randomUUID() });
  const response = await request(data, 'https://graph.qq.com/oauth2.0/authorize', {
    method: 'POST', body, redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' },
  });
  const callback = assertAllowedQQAuthUrl(response.headers.get('location'));
  const code = callback.searchParams.get('code');
  if (response.status !== 302 || callback.hostname !== 'y.qq.com' || callback.searchParams.get('state') !== data.state || !code) {
    throw new Error('QQ 授权回调校验失败。');
  }
  return { code, g_tk };
}

function credentials(result, response, loginType, cookie = '', previous = {}) {
  const info = result.req.data || {};
  const set = parseCookie(setCookies(response).map((v) => v.split(';')[0]).join('; '));
  const uin = String(info.str_musicid || info.musicid || set.uin || set.wxuin || parseCookie(cookie).uin || '');
  if ([info.str_musicid, info.musicid, set.uin].some((id) => id && String(id) !== uin)) return null;
  const key = String(info.musickey || set.qm_keyst || (!cookie && set.qqmusic_key) || '').trim();
  if (!key || !/^[1-9]\d*$/.test(uin) || /[;\r\n]/.test(key)) return null;
  const refreshName = loginType === 2 ? 'wxrefresh_token' : 'psrf_qqrefresh_token';
  const refresh = info.refresh_key || info.refresh_token || set[refreshName] || previous.refresh_key || '';
  const authMeta = { loginType, musicid: Number(uin), str_musicid: uin, refresh_key: refresh,
    openid: info.openid || previous.openid || '', unionid: info.unionid || previous.unionid || '',
    keyExpiresIn: info.keyExpiresIn, musickeyCreateTime: info.musickeyCreateTime, updatedAt: new Date().toISOString() };
  return { cookie: mergeQQAuthCookie(cookie, { uin, login_type: loginType, qm_keyst: key, qqmusic_key: key,
    ...(loginType === 2 ? { wxuin: uin } : {}),
    ...(refresh && parseCookie(cookie)[refreshName] ? { [refreshName]: refresh } : {}) }), authMeta };
}

async function login(data, loginType, param, g_tk, cookie = '', previous) {
  const qq = loginType === 1 && !param.loginMode;
  const response = await request(data, MUSIC, { method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://y.qq.com', referer: 'https://y.qq.com/', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify({ comm: { g_tk, platform: 'yqq', ct: 24, cv: 0,
      ...(!qq ? { tmeAppID: 'qqmusic', tmeLoginType: param.loginMode ? String(loginType) : '1' } : {}) },
      req: { module: qq ? 'QQConnectLogin.LoginServer' : 'music.login.LoginServer', method: qq ? 'QQLogin' : 'Login', param } }),
  });
  const result = await response.json();
  if (result?.code == null || result?.req?.code == null || Number(result.code) !== 0 || Number(result.req.code) !== 0) return null;
  return credentials(result, response, loginType, cookie, previous);
}

async function check(session) {
  const data = session.data;
  const polls = [];
  if (data.ptToken != null) polls.push(pollQQ(data));
  if (data.uuid) polls.push(pollWechat(data));
  let winner;
  let scanned = false;
  await Promise.allSettled(polls.map(async (poll) => {
    const result = await poll;
    if (result.channel) winner ??= result;
    if (result.scanned) scanned = true;
  }));
  if (!sessions.get(session.id, 'qq')) return expired;
  if (!winner) {
    if (data.ptToken == null && !data.uuid) return expired;
    return scanned ? { ...waiting, code: 'scanned', message: '已扫码，请在手机上确认。' } : waiting;
  }
  try {
    let capture;
    if (winner.channel === 'qq') {
      const { code, g_tk } = await authorize(data, winner.redirectUrl);
      capture = await login(data, 1, { code }, g_tk);
    } else {
      capture = await login(data, 2, { strAppid: WX_APP, code: winner.wxCode }, 5381);
    }
    if (!capture) throw new Error();
    if (!sessions.get(session.id, 'qq')) return expired;
    data.completedResult = { done: true, waiting: false, code: 'cookie_ready', message: 'QQ 音乐登录成功。', capture: { ...capture, hasUin: true } };
    return data.completedResult;
  } catch {
    sessions.delete(session.id);
    throw new Error('QQ 音乐授权校验失败，请重新扫码。');
  }
}

export async function checkQQMusicQrLogin(key, options = {}) {
  const session = sessions.get(key, 'qq');
  if (!session) return expired;
  const data = session.data;
  if (data.completedResult) return data.completedResult;
  if (data.inFlight) return data.inFlight;
  if (options.fetchImpl) data.fetchImpl = options.fetchImpl;
  data.inFlight = check(session).finally(() => { delete data.inFlight; });
  return data.inFlight;
}

export function completeQQMusicQrLogin(key) { return sessions.delete(key); }

export function matchesQQAuth(cookie, meta) {
  const { uin, login_type } = parseCookie(cookie);
  const ids = [meta?.str_musicid, meta?.musicid].filter((value) => value != null && value !== '');
  return Boolean(uin && ids.length && ids.every((id) => String(id) === uin) && Number(meta.loginType) === Number(login_type || 1));
}

export async function refreshQQCredentialHttp(options = {}) {
  try {
    const cookie = options.cookie ?? await readTextIfExists(path.join(DATA_DIR, 'qq.cookie'));
    const meta = options.authMeta === undefined ? await readJsonIfExists(path.join(DATA_DIR, 'qq-auth.json')) : options.authMeta;
    const current = parseCookie(cookie);
    const { uin } = current;
    const loginType = Number(current.login_type || 1);
    const bound = matchesQQAuth(cookie, meta) ? meta : {};
    const refresh_key = bound.refresh_key || (loginType === 2 ? current.wxrefresh_token : current.psrf_qqrefresh_token);
    if (!uin || !refresh_key || ![1, 2].includes(loginType)) return null;
    const musickey = current.qm_keyst || current.qqmusic_key || '';
    const result = await login({ fetchImpl: options.fetchImpl || fetch, jar: new Map() }, loginType, {
      refresh_key, refresh_token: refresh_key, musickey, musicid: Number(uin) || 0, str_musicid: uin,
      openid: bound.openid || current.openid || '', unionid: bound.unionid || current.unionid || '', loginMode: 2,
    }, hashQQGtk(musickey), cookie, { ...bound, refresh_key });
    if (!result || !matchesQQAuth(cookie, result.authMeta)) return null;
    return { ...result, refreshed: true };
  } catch (error) {
    if (!error.status || error.status >= 500 || error.status === 429) options.onNetworkError?.();
    return null;
  }
}
