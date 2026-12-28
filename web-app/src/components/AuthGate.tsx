import { Lock, ShieldCheck } from 'lucide-react';
import { type FormEvent, useState } from 'react';

import { loginWithAccessToken } from '../api/client';
import { errorMessage } from '../utils/format';

interface AuthGateProps {
  onUnlocked: () => void;
  initialMessage?: string;
}

const MUSIC_ASSET_BASE = `${import.meta.env.BASE_URL}assets/music`;

export function AuthGate({ onUnlocked, initialMessage }: AuthGateProps) {
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialMessage || '');

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!token.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      await loginWithAccessToken(token);
      setToken('');
      onUnlocked();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-gate-shell" data-testid="react-auth-gate">
      <div className="auth-gate-card">
        <div className="auth-gate-brand">
          <img alt="" src={`${MUSIC_ASSET_BASE}/brand-ls.webp`} />
          <div>
            <strong>Likes Sync</strong>
            <small>Apple Music → QQ 音乐</small>
          </div>
        </div>
        <h1><Lock size={20} />访问口令解锁</h1>
        <p>当前服务已启用访问保护，请输入部署时设置的访问口令以进入控制台。</p>
        <form className="auth-gate-form" onSubmit={(e) => void handleSubmit(e)}>
          <label className="visually-hidden" htmlFor="auth-token-input">访问口令</label>
          <input
            autoComplete="current-password"
            autoFocus
            disabled={busy}
            id="auth-token-input"
            onChange={(e) => setToken(e.target.value)}
            placeholder="输入访问口令"
            type="password"
            value={token}
          />
          <button className="primary-button" disabled={busy || !token.trim()} type="submit">
            {busy ? '验证中...' : '解锁进入'}
          </button>
        </form>
        {error ? <p className="inline-feedback error" role="alert">{error}</p> : null}
        <div className="auth-gate-note">
          <ShieldCheck size={14} />
          <span>口令仅用于换取浏览器会话 Cookie，不会存入明文页面存储。</span>
        </div>
      </div>
    </div>
  );
}
