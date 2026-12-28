import {
  Activity,
  Check,
  CheckCircle2,
  ClipboardCopy,
  FileUp,
  KeyRound,
  ListMusic,
  LoaderCircle,
  LogIn,
  MonitorUp,
  QrCode,
  RefreshCcw,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { type ChangeEvent, type FormEvent, useCallback, useEffect, useRef, useState } from 'react';

import {
  checkAppleConnection,
  checkQQBrowserLogin,
  checkQQHealth,
  checkQQQrLogin,
  clearAppleToken,
  fetchQQPlaylists,
  importAppleLibrary,
  openQQBrowserLogin,
  refreshAppleLibrary,
  refreshQQSnapshot,
  saveAppleToken,
  saveQQCookie,
  startAppleConnection,
  startQQQrLogin,
} from '../api/client';
import type { AppStateSummary, PlatformSummary, QQPlaylistSummary, QQQrSession } from '../api/types';
import { PlatformArtwork, StatusPill } from '../components/MusicVisuals';
import {
  connectionModeLabel,
  errorMessage,
  formatAbsoluteTime,
  formatCount,
  formatRelativeTime,
} from '../utils/format';

interface ConnectScreenProps {
  appState: AppStateSummary | null;
  onRefresh: () => Promise<void>;
  onProgressStart: () => void;
}

type ActiveModal = 'apple_token' | 'apple_browser' | 'qq_qr' | 'qq_cookie' | 'qq_playlists' | null;

const TOKEN_EXTRACT_SCRIPT = 'copy(MusicKit.getInstance().musicUserToken)';

export function ConnectScreen({ appState, onRefresh, onProgressStart }: ConnectScreenProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [modal, setModal] = useState<ActiveModal>(null);
  const [busyAction, setBusyAction] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  // Apple Token modal state
  const [tokenInput, setTokenInput] = useState('');
  const [copiedScript, setCopiedScript] = useState(false);

  // Apple browser polling
  const [applePolling, setApplePolling] = useState(false);
  const [appleStatusText, setAppleStatusText] = useState('');

  // QQ QR & browser polling
  const [qqQrSession, setQqQrSession] = useState<QQQrSession | null>(null);
  const [qqQrMethod, setQqQrMethod] = useState<'qq' | 'wechat'>('qq');
  const [qqBrowserPolling, setQqBrowserPolling] = useState(false);
  const [qqStatusText, setQqStatusText] = useState('');

  // QQ Cookie fallback
  const [cookieInput, setCookieInput] = useState('');

  // QQ Playlists
  const [qqPlaylists, setQqPlaylists] = useState<QQPlaylistSummary[]>([]);

  const apple = findPlatform(appState, 'apple');
  const qq = findPlatform(appState, 'qq');
  const busy = Boolean(busyAction);

  const finishQQConnected = useCallback(async () => {
    setBusyAction('qq-snapshot');
    setQqStatusText('登录成功，正在同步 QQ 音乐「我喜欢」快照...');
    setError('');
    try {
      await refreshQQSnapshot();
      await onRefresh();
      setQqQrSession(null);
      setQqBrowserPolling(false);
      setMessage('QQ 音乐已连接，可前往同步中心开始同步。');
      setQqStatusText('已连接，可前往同步中心同步');
    } catch (err) {
      setError(`登录已保存，但刷新 QQ 曲库失败：${errorMessage(err)}`);
    } finally {
      setBusyAction('');
    }
  }, [onRefresh]);

  // Apple browser polling
  useEffect(() => {
    if (!applePolling) return undefined;
    let cancelled = false;
    let timer = 0;

    const poll = async () => {
      try {
        const res = await checkAppleConnection();
        if (cancelled) return;
        setAppleStatusText(res.status.message || res.message);
        if (res.status.done) {
          setApplePolling(false);
          setMessage('Apple Music 已连接，可前往同步中心同步。');
          await onRefresh();
          return;
        }
        if (!res.status.waiting) {
          setApplePolling(false);
          setError(res.message);
          return;
        }
        timer = window.setTimeout(() => void poll(), 1800);
      } catch (err) {
        if (!cancelled) {
          setApplePolling(false);
          setError(errorMessage(err));
        }
      }
    };

    timer = window.setTimeout(() => void poll(), 800);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [applePolling, onRefresh]);

  // QQ QR polling
  useEffect(() => {
    const key = qqQrSession?.key;
    if (!key) return undefined;
    let cancelled = false;
    let timer = 0;

    const poll = async () => {
      try {
        const res = await checkQQQrLogin(key);
        if (cancelled) return;
        setQqStatusText(res.status?.message || res.message);
        if (res.status?.done) {
          setQqQrSession(null);
          await finishQQConnected();
          return;
        }
        if (!res.status?.waiting) {
          setQqQrSession(null);
          setError(res.message);
          return;
        }
        timer = window.setTimeout(() => void poll(), 1600);
      } catch (err) {
        if (!cancelled) {
          setQqQrSession(null);
          setError(errorMessage(err));
        }
      }
    };

    timer = window.setTimeout(() => void poll(), 900);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [qqQrSession?.key, finishQQConnected]);

  // QQ browser polling
  useEffect(() => {
    if (!qqBrowserPolling) return undefined;
    let cancelled = false;
    let timer = 0;

    const poll = async () => {
      try {
        const res = await checkQQBrowserLogin();
        if (cancelled) return;
        setQqStatusText(res.status?.message || res.message);
        if (res.status?.done) {
          setQqBrowserPolling(false);
          await finishQQConnected();
          return;
        }
        if (!res.status?.waiting) {
          setQqBrowserPolling(false);
          setError(res.message);
          return;
        }
        timer = window.setTimeout(() => void poll(), 1800);
      } catch (err) {
        if (!cancelled) {
          setQqBrowserPolling(false);
          setError(errorMessage(err));
        }
      }
    };

    timer = window.setTimeout(() => void poll(), 700);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [qqBrowserPolling, finishQQConnected]);

  function closeModal() {
    setModal(null);
    setApplePolling(false);
    setQqBrowserPolling(false);
    setQqQrSession(null);
    setTokenInput('');
    setCookieInput('');
    setError('');
  }

  async function handleCopyScript() {
    try {
      await navigator.clipboard.writeText(TOKEN_EXTRACT_SCRIPT);
      setCopiedScript(true);
      window.setTimeout(() => setCopiedScript(false), 2000);
    } catch {
      setError('剪贴板写入失败，请手动选中复制脚本。');
    }
  }

  async function handleSaveToken(event: FormEvent) {
    event.preventDefault();
    if (!tokenInput.trim()) return;
    setBusyAction('apple-token');
    setError('');
    setMessage('');
    try {
      const res = await saveAppleToken(tokenInput);
      setTokenInput('');
      setMessage(res.tracks !== undefined
        ? `${res.message} 已读取 ${formatCount(res.tracks)} 首红心歌曲。`
        : res.message);
      await onRefresh();
      setModal(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyAction('');
    }
  }

  async function handleClearToken() {
    setBusyAction('apple-token-clear');
    setError('');
    setMessage('');
    try {
      const res = await clearAppleToken();
      setMessage(res.message);
      await onRefresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyAction('');
    }
  }

  async function handleRefreshApple() {
    setBusyAction('apple-refresh');
    setError('');
    setMessage('');
    onProgressStart();
    try {
      const res = await refreshAppleLibrary();
      await onRefresh();
      setMessage(res.tracks !== undefined
        ? `已刷新 Apple Music 红心，共 ${formatCount(res.tracks)} 首。`
        : res.message);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyAction('');
    }
  }

  async function handleStartAppleBrowser() {
    setModal('apple_browser');
    setApplePolling(false);
    setError('');
    setAppleStatusText('正在打开本机 Apple Music 登录窗口...');
    setBusyAction('apple-browser');
    try {
      const res = await startAppleConnection();
      setAppleStatusText(res.status.message || res.message);
      if (res.status.done) {
        setMessage('Apple Music 已连接，可前往同步中心同步。');
        await onRefresh();
      } else if (res.status.waiting) {
        setApplePolling(true);
      } else {
        setError(res.message);
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyAction('');
    }
  }

  async function handleAppleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setBusyAction('apple-import');
    setError('');
    setMessage('');
    try {
      const content = await file.text();
      const res = await importAppleLibrary({ content, filename: file.name });
      await onRefresh();
      setMessage(res.message);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyAction('');
    }
  }

  async function handleStartQQQr(force = false) {
    setModal('qq_qr');
    setQqBrowserPolling(false);
    setQqQrSession(null);
    setError('');
    setQqStatusText('正在生成腾讯官方登录二维码...');
    setBusyAction('qq-qr');
    try {
      const session = await startQQQrLogin({ force });
      setQqStatusText(session.status.message || session.message);
      if (session.status.done) {
        await finishQQConnected();
        return;
      }
      if (!session.key || (!session.images.qq && !session.images.wechat)) {
        setError('未获取到可用二维码，请点击重试或使用 Cookie 备用方案。');
        return;
      }
      setQqQrMethod(session.images.qq ? 'qq' : 'wechat');
      setQqQrSession(session);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyAction('');
    }
  }

  async function handleStartQQQuickLogin() {
    setQqQrSession(null);
    setError('');
    setQqStatusText('正在打开本机登录窗口...');
    setBusyAction('qq-browser');
    try {
      const res = await openQQBrowserLogin();
      setQqStatusText(res.message);
      setQqBrowserPolling(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyAction('');
    }
  }

  async function handleCheckQQHealth() {
    setBusyAction('qq-health');
    setError('');
    setMessage('');
    try {
      const res = await checkQQHealth();
      await onRefresh();
      if (res.ok) setMessage(res.message);
      else setError(res.message);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyAction('');
    }
  }

  async function handleLoadQQPlaylists() {
    setModal('qq_playlists');
    setBusyAction('qq-playlists');
    setError('');
    try {
      const res = await fetchQQPlaylists();
      setQqPlaylists(res.playlists);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyAction('');
    }
  }

  async function handleSaveQQCookie(event: FormEvent) {
    event.preventDefault();
    if (!cookieInput.trim()) return;
    setBusyAction('qq-cookie');
    setError('');
    setMessage('');
    try {
      await saveQQCookie(cookieInput);
      setCookieInput('');
      setModal(null);
      await refreshQQSnapshot().catch(() => undefined);
      await onRefresh();
      setMessage('QQ Cookie 已保存并刷新曲库状态。');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyAction('');
    }
  }

  return (
    <section className="connect-screen" data-testid="react-connect-screen">
      <input
        accept=".csv,.tsv,.txt,.json,text/csv,text/tab-separated-values,application/json"
        className="visually-hidden"
        data-testid="react-apple-file-input"
        onChange={(e) => void handleAppleFileChange(e)}
        ref={fileInputRef}
        type="file"
      />

      {error ? <p className="inline-feedback error" role="alert">{error}</p> : null}
      {!error && message ? <p className="inline-feedback success" role="status">{message}</p> : null}

      <div className="connect-grid-2">
        {/* Card 1: Apple Music */}
        <article className="surface-card connect-card">
          <header className="connect-card-head">
            <div className="connect-brand">
              <PlatformArtwork platform="apple" size="md" />
              <div>
                <span className="eyebrow apple">源平台 · 红心来源</span>
                <h2>Apple Music</h2>
              </div>
            </div>
            <StatusPill tone={platformTone(apple.status)}>
              {appleStatusBadge(apple)}
            </StatusPill>
          </header>

          <dl className="connect-stats">
            <div>
              <dt>喜欢歌曲</dt>
              <dd>{formatCount(apple.tracks)} 首</dd>
            </div>
            <div>
              <dt>连接方式</dt>
              <dd>{connectionModeLabel(apple.connectionMode) || '未配置'}</dd>
            </div>
            <div>
              <dt>上次刷新</dt>
              <dd title={formatAbsoluteTime(apple.lastFetchedAt)}>
                {apple.lastFetchedAt ? formatRelativeTime(apple.lastFetchedAt) : '暂无记录'}
              </dd>
            </div>
          </dl>

          <p className="connect-desc">
            推荐使用纯 HTTP Music-User-Token 模式，无需常驻浏览器即可在 Docker/NAS 环境稳定静默刷新红心曲库。
          </p>

          <div className="connect-actions">
            <button
              className="primary-button"
              data-testid="react-apple-token-open"
              disabled={busy}
              onClick={() => {
                setError('');
                setModal('apple_token');
              }}
              type="button"
            >
              <KeyRound size={15} />
              {apple.credentialPresent ? '更新 Music-User-Token' : '粘贴 Music-User-Token'}
            </button>
            <button
              className="secondary-button"
              disabled={busy || !apple.credentialPresent}
              onClick={() => void handleRefreshApple()}
              type="button"
            >
              {busyAction === 'apple-refresh' ? <LoaderCircle className="spin" size={15} /> : <RefreshCcw size={15} />}
              立即刷新红心
            </button>
            <button
              className="ghost-button"
              data-testid="react-apple-connect"
              disabled={busy}
              onClick={() => void handleStartAppleBrowser()}
              type="button"
            >
              <LogIn size={15} />
              本机浏览器连接
            </button>
            <button
              className="ghost-button"
              data-testid="react-apple-import-trigger"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
              type="button"
            >
              <FileUp size={15} />
              导入 CSV / JSON
            </button>
          </div>
        </article>

        {/* Card 2: QQ Music */}
        <article className="surface-card connect-card">
          <header className="connect-card-head">
            <div className="connect-brand">
              <PlatformArtwork platform="qq" size="md" />
              <div>
                <span className="eyebrow qq">目标平台 · ET5T 车机</span>
                <h2>QQ 音乐</h2>
              </div>
            </div>
            <StatusPill tone={platformTone(qq.status)}>
              {qqStatusBadge(qq)}
            </StatusPill>
          </header>

          <dl className="connect-stats">
            <div>
              <dt>账号标识</dt>
              <dd>{qq.accountLabel || (qq.credentialPresent ? '已登录' : '未登录')}</dd>
            </div>
            <div>
              <dt>同步歌单</dt>
              <dd>「{qq.playlistName || '我喜欢'}」· {formatCount(qq.tracks)} 首</dd>
            </div>
            <div>
              <dt>健康检测</dt>
              <dd title={formatAbsoluteTime(qq.lastHealthCheckAt)}>
                {qq.lastHealthCheckAt ? formatRelativeTime(qq.lastHealthCheckAt) : '尚未检测'}
              </dd>
            </div>
          </dl>

          <p className="connect-desc">
            支持手机 QQ / 微信扫码登录，会话仅保存在本机数据目录；失效时可通过 Bark 第一时间推送提醒。
          </p>

          <div className="connect-actions">
            <button
              className="primary-button"
              data-testid="react-qq-login"
              disabled={busy}
              onClick={() => void handleStartQQQr(false)}
              type="button"
            >
              <QrCode size={15} />
              {qq.status === 'connected' ? '重新扫码' : '扫码连接'}
            </button>
            <button
              className="secondary-button"
              data-testid="react-qq-check-health"
              disabled={busy || !qq.credentialPresent}
              onClick={() => void handleCheckQQHealth()}
              type="button"
            >
              {busyAction === 'qq-health' ? <LoaderCircle className="spin" size={15} /> : <Activity size={15} />}
              检测连接健康度
            </button>
            {qq.credentialPresent ? (
              <button
                className="ghost-button"
                data-testid="react-qq-playlists"
                disabled={busy}
                onClick={() => void handleLoadQQPlaylists()}
                type="button"
              >
                <ListMusic size={15} />
                查看歌单
              </button>
            ) : null}
            <button
              className="ghost-button"
              disabled={busy}
              onClick={() => {
                setError('');
                setModal('qq_cookie');
              }}
              type="button"
            >
              <KeyRound size={15} />
              粘贴 Cookie 备用
            </button>
          </div>
        </article>
      </div>

      {/* Modal: Apple Token */}
      {modal === 'apple_token' ? (
        <div className="modal-backdrop" onClick={closeModal} role="presentation">
          <section aria-modal="true" className="modal-card" onClick={(e) => e.stopPropagation()} role="dialog">
            <header className="modal-header">
              <div className="modal-title-group">
                <PlatformArtwork platform="apple" size="sm" />
                <div>
                  <h2>配置 Apple Music-User-Token</h2>
                  <p>仅保存在本机，不回显完整凭据。</p>
                </div>
              </div>
              <button aria-label="关闭" className="icon-button" onClick={closeModal} type="button"><X size={18} /></button>
            </header>

            <div className="modal-body">
              <ol className="guide-steps">
                <li>在电脑浏览器打开并登录 <strong>music.apple.com</strong>。</li>
                <li>按 <strong>F12</strong> 打开开发者工具，切到 <strong>Console（控制台）</strong>。</li>
                <li>粘贴并回车执行下方脚本，Token 会自动复制到剪贴板：</li>
              </ol>

              <div className="copy-script-box">
                <code>{TOKEN_EXTRACT_SCRIPT}</code>
                <button className="mini-btn" onClick={() => void handleCopyScript()} type="button">
                  {copiedScript ? <Check size={13} /> : <ClipboardCopy size={13} />}
                  {copiedScript ? '已复制' : '复制脚本'}
                </button>
              </div>

              <form className="modal-form" onSubmit={(e) => void handleSaveToken(e)}>
                <label htmlFor="apple-token-input">粘贴 Music-User-Token</label>
                <input
                  autoComplete="off"
                  disabled={busy}
                  id="apple-token-input"
                  onChange={(e) => setTokenInput(e.target.value)}
                  placeholder="输入或粘贴 Token（只写不回显）"
                  type="password"
                  value={tokenInput}
                />
                {error ? <p className="inline-feedback error compact" role="alert">{error}</p> : null}
                <div className="modal-footer-inline">
                  {apple.credentialPresent ? (
                    <button
                      className="danger-outline-btn"
                      disabled={busy}
                      onClick={() => void handleClearToken()}
                      type="button"
                    >
                      <Trash2 size={14} />
                      清除已保存 Token
                    </button>
                  ) : <span />}
                  <div className="modal-btn-group">
                    <button className="ghost-button" disabled={busy} onClick={closeModal} type="button">取消</button>
                    <button className="primary-button" disabled={busy || !tokenInput.trim()} type="submit">
                      {busyAction === 'apple-token' ? '验证并保存中...' : '保存并验证'}
                    </button>
                  </div>
                </div>
              </form>
            </div>
          </section>
        </div>
      ) : null}

      {/* Modal: Apple Browser */}
      {modal === 'apple_browser' ? (
        <div className="modal-backdrop" onClick={closeModal} role="presentation">
          <section aria-modal="true" className="modal-card" onClick={(e) => e.stopPropagation()} role="dialog">
            <header className="modal-header">
              <div className="modal-title-group">
                <PlatformArtwork platform="apple" size="sm" />
                <div>
                  <h2>本机浏览器连接 Apple Music</h2>
                  <p>仅限本机桌面环境使用。</p>
                </div>
              </div>
              <button aria-label="关闭" className="icon-button" onClick={closeModal} type="button"><X size={18} /></button>
            </header>
            <div className="modal-body">
              <div className={`stage-banner ${applePolling ? 'active' : ''}`}>
                {applePolling ? <LoaderCircle className="spin" size={18} /> : <CheckCircle2 size={18} />}
                <span>{appleStatusText || '请在弹出的浏览器窗口中登录 Apple Music。'}</span>
              </div>
              {error ? <p className="inline-feedback error compact">{error}</p> : null}
              <p className="privacy-hint"><ShieldCheck size={14} />登录后会自动捕获并关闭检测。</p>
            </div>
            <footer className="modal-footer">
              <button className="ghost-button" onClick={closeModal} type="button">关闭</button>
            </footer>
          </section>
        </div>
      ) : null}

      {/* Modal: QQ QR */}
      {modal === 'qq_qr' ? (
        <div className="modal-backdrop" onClick={closeModal} role="presentation">
          <section aria-modal="true" className="modal-card" onClick={(e) => e.stopPropagation()} role="dialog">
            <header className="modal-header">
              <div className="modal-title-group">
                <PlatformArtwork platform="qq" size="sm" />
                <div>
                  <h2>扫码连接 QQ 音乐</h2>
                  <p>支持手机 QQ / 微信扫码授权。</p>
                </div>
              </div>
              <button aria-label="关闭" className="icon-button" onClick={closeModal} type="button"><X size={18} /></button>
            </header>
            <div className="modal-body qr-modal-body">
              <div className="qr-frame">
                {qqQrSession?.images[qqQrMethod] ? (
                  <img
                    alt={`${qqQrMethod === 'qq' ? 'QQ' : '微信'}扫码登录`}
                    src={qqQrSession.images[qqQrMethod]}
                  />
                ) : busyAction === 'qq-qr' ? (
                  <LoaderCircle className="spin" size={32} />
                ) : (
                  <QrCode size={48} />
                )}
              </div>

              {qqQrSession?.images.qq && qqQrSession?.images.wechat ? (
                <div className="qr-switch" role="tablist">
                  <button
                    aria-selected={qqQrMethod === 'qq'}
                    className={qqQrMethod === 'qq' ? 'active' : ''}
                    onClick={() => setQqQrMethod('qq')}
                    role="tab"
                    type="button"
                  >
                    QQ 扫码
                  </button>
                  <button
                    aria-selected={qqQrMethod === 'wechat'}
                    className={qqQrMethod === 'wechat' ? 'active' : ''}
                    onClick={() => setQqQrMethod('wechat')}
                    role="tab"
                    type="button"
                  >
                    微信扫码
                  </button>
                </div>
              ) : null}

              <div className={`stage-banner ${qqQrSession || qqBrowserPolling ? 'active' : ''}`}>
                {qqQrSession || qqBrowserPolling || busyAction === 'qq-snapshot'
                  ? <LoaderCircle className="spin" size={17} />
                  : <CheckCircle2 size={17} />}
                <span>{qqStatusText || '等待生成二维码'}</span>
              </div>
              {error ? <p className="inline-feedback error compact">{error}</p> : null}
            </div>
            <footer className="modal-footer space-between">
              <button className="ghost-button" disabled={busy} onClick={() => void handleStartQQQuickLogin()} type="button">
                <MonitorUp size={15} />
                本机快捷登录兜底
              </button>
              <button className="secondary-button" disabled={busy} onClick={() => void handleStartQQQr(true)} type="button">
                <RefreshCcw size={15} />
                刷新二维码
              </button>
            </footer>
          </section>
        </div>
      ) : null}

      {/* Modal: QQ Cookie */}
      {modal === 'qq_cookie' ? (
        <div className="modal-backdrop" onClick={closeModal} role="presentation">
          <section aria-modal="true" className="modal-card" onClick={(e) => e.stopPropagation()} role="dialog">
            <header className="modal-header">
              <div className="modal-title-group">
                <PlatformArtwork platform="qq" size="sm" />
                <div>
                  <h2>粘贴 QQ 音乐 Cookie（备用）</h2>
                  <p>仅在扫码受限时使用，提交后立即脱敏保存。</p>
                </div>
              </div>
              <button aria-label="关闭" className="icon-button" onClick={closeModal} type="button"><X size={18} /></button>
            </header>
            <form className="modal-body modal-form" onSubmit={(e) => void handleSaveQQCookie(e)}>
              <label htmlFor="qq-cookie-input">QQ 音乐 Cookie 字符串</label>
              <input
                autoComplete="off"
                disabled={busy}
                id="qq-cookie-input"
                onChange={(e) => setCookieInput(e.target.value)}
                placeholder="粘贴完整 Cookie（只写不回显）"
                type="password"
                value={cookieInput}
              />
              {error ? <p className="inline-feedback error compact">{error}</p> : null}
              <div className="modal-footer-inline">
                <span className="privacy-hint"><ShieldCheck size={14} />仅写入本机 data 目录。</span>
                <div className="modal-btn-group">
                  <button className="ghost-button" disabled={busy} onClick={closeModal} type="button">取消</button>
                  <button className="primary-button" disabled={busy || !cookieInput.trim()} type="submit">
                    {busyAction === 'qq-cookie' ? '保存中...' : '保存 Cookie'}
                  </button>
                </div>
              </div>
            </form>
          </section>
        </div>
      ) : null}

      {/* Modal: QQ Playlists */}
      {modal === 'qq_playlists' ? (
        <div className="modal-backdrop" onClick={closeModal} role="presentation">
          <section aria-modal="true" className="modal-card" onClick={(e) => e.stopPropagation()} role="dialog">
            <header className="modal-header">
              <div className="modal-title-group">
                <ListMusic size={20} />
                <div>
                  <h2>QQ 音乐歌单</h2>
                  <p>共读取 {formatCount(qqPlaylists.length)} 个歌单。</p>
                </div>
              </div>
              <button aria-label="关闭" className="icon-button" onClick={closeModal} type="button"><X size={18} /></button>
            </header>
            <div className="modal-body">
              {busyAction === 'qq-playlists' ? (
                <div className="quality-audit-loading"><LoaderCircle className="spin" size={20} /><span>正在读取歌单...</span></div>
              ) : qqPlaylists.length ? (
                <ul className="playlist-list">
                  {qqPlaylists.map((pl) => (
                    <li className="playlist-row" key={`${pl.dirid}:${pl.tid}:${pl.id}`}>
                      <div>
                        <strong>{pl.name}</strong>
                        <small>{formatCount(pl.songCount)} 首歌曲</small>
                      </div>
                      {pl.isLiked ? <StatusPill tone="accent">同步目标</StatusPill> : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="meta-muted">暂未读取到歌单。</p>
              )}
              {error ? <p className="inline-feedback error compact">{error}</p> : null}
            </div>
            <footer className="modal-footer">
              <button className="ghost-button" onClick={closeModal} type="button">关闭</button>
            </footer>
          </section>
        </div>
      ) : null}
    </section>
  );
}

function findPlatform(appState: AppStateSummary | null, key: 'apple' | 'qq'): PlatformSummary {
  return appState?.platforms.find((p) => p.key === key) || {
    key,
    label: key === 'apple' ? 'Apple Music' : 'QQ 音乐',
    status: 'not_connected',
    credentialPresent: false,
    tracks: 0,
    writable: false,
  };
}

function platformTone(status: PlatformSummary['status']): 'success' | 'warning' | 'danger' | 'neutral' {
  if (status === 'connected') return 'success';
  if (status === 'expired') return 'danger';
  if (status === 'needs_attention') return 'warning';
  return 'neutral';
}

function appleStatusBadge(platform: PlatformSummary): string {
  if (platform.status === 'expired') return 'Token 已失效';
  if (platform.status === 'connected') {
    if (platform.connectionMode?.includes('browser') || platform.connectionMode?.includes('edge')) return '已连接 · 浏览器';
    return '已连接 · 纯 HTTP';
  }
  if (platform.status === 'needs_attention') return '待检查';
  return '未连接';
}

function qqStatusBadge(platform: PlatformSummary): string {
  if (platform.status === 'expired') return 'Cookie 已失效';
  if (platform.status === 'connected') return '已连接';
  if (platform.status === 'needs_attention') return '待检查';
  return '未连接';
}
