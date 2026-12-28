import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const lifetime = 30 * 86400;
const name = 'mls_session';
const digest = (value) => createHash('sha256').update(value).digest();

export function createAccessControl(secret) {
  const enabled = Boolean(secret);
  const expected = digest(secret || '');
  const sessions = new Map();
  const matches = (token) => typeof token === 'string' && timingSafeEqual(digest(token), expected);
  const cookie = (req) => req.headers.cookie?.match(/(?:^|;\s*)mls_session=([a-f0-9]{64})(?:;|$)/)?.[1] || '';
  const isSecure = (req) => String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() === 'https'
    || String(process.env.PUBLIC_BASE_URL || '').trim().toLowerCase().startsWith('https://');
  const setCookie = (req, res, value, age) => res.setHeader(
    'Set-Cookie',
    `${name}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${age}${isSecure(req) ? '; Secure' : ''}`,
  );
  function authenticated(req) {
    if (!enabled || matches(req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1])) return true;
    const value = cookie(req);
    const session = sessions.get(digest(value).toString('hex'));
    return Boolean(session && session.expires > Date.now() && timingSafeEqual(digest(value), session.digest));
  }
  function login(res, token, req) {
    if (!enabled) return true;
    if (!matches(token)) return false;
    for (const [key, session] of sessions) if (session.expires <= Date.now()) sessions.delete(key);
    if (sessions.size >= 128) sessions.delete(sessions.keys().next().value);
    const value = randomBytes(32).toString('hex');
    const hash = digest(value);
    sessions.set(hash.toString('hex'), { digest: hash, expires: Date.now() + lifetime * 1000 });
    setCookie(req, res, value, lifetime);
    return true;
  }
  function logout(req, res) {
    sessions.delete(digest(cookie(req)).toString('hex'));
    setCookie(req, res, '', 0);
  }
  return { enabled, authenticated, login, logout };
}
