import {
  Activity,
  Check,
  CheckCircle2,
  ChevronDown,
  ClipboardCopy,
  FileUp,
  KeyRound,
  ListMusic,
  LoaderCircle,
  QrCode,
  RefreshCcw,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { type ChangeEvent, type FormEvent, useCallback, useEffect, useRef, useState } from 'react';

import {
  checkQQHealth,
  checkQQQrLogin,
  clearAppleToken,
  fetchQQPlaylists,
  importAppleLibrary,
  refreshAppleLibrary,
  refreshQQSnapshot,
  saveAppleToken,
  saveQQCookie,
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

type ActiveModal = 'apple_token' | 'qq_qr' | 'qq_cookie' | 'qq_playlists' | null;

const TOKEN_EXTRACT_SCRIPT = 'copy(MusicKit.getInstance().musicUserToken)';
const MAX_QR_POLL_FAILURES = 3;

export function ConnectScreen({ appState, onRefresh, onProgressStart }: ConnectScreenProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const qqPollFailuresRef = useRef(0);
  const [modal, setModal] = useState<ActiveModal>(null);
  const [busyAction, setBusyAction] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  // Apple Token modal state
  const [tokenInput, setTokenInput] = useState('');
  const [copiedScript, setCopiedScript] = useState(false);

  // QQ pure-HTTP QR polling
  const [qqQrSession, setQqQrSession] = useState<QQQrSession | null>(null);
  const [qqQrMethod, setQqQrMethod] = useState<'qq' | 'wechat'>('qq');
  const [qqQrPolling, setQqQrPolling] = useState(false);
  const [qqQrExpired, setQqQrExpired] = useState(false);
  const [qqStatusText, setQqStatusText] = useState('');

  // QQ Cookie fallback
  const [cookieInput, setCookieInput] = useState('');

  // QQ Playlists
  const [qqPlaylists, setQqPlaylists] = useState<QQPlaylistSummary[]>([]);

  const isBidirectional = appState?.currentMode === 'union_convergence';
  const apple = findPlatform(appState, 'apple');
  const qq = findPlatform(appState, 'qq');
  const busy = Boolean(busyAction);

  const finishQQConnected = useCallback(async () => {
    setBusyAction('qq-snapshot');
    setQqQrPolling(false);
    setQqQrExpired(false);
    setQqStatusText('登录成功，正在同步 QQ 音乐「我喜欢」快照...');
    setError('');
    try {
      await refreshQQSnapshot();
      await onRefresh();
      setQqQrSession(null);
      setMessage('QQ 音乐已连接，可前往同步中心开始同步。');
      setQqStatusText('已连接，可前往同步中心同步');
    } catch (err) {
      setError(`登录已保存，但刷新 QQ 曲库失败：${errorMessage(err)}`);
    } finally {
      setBusyAction('');
    }
  }, [onRefresh]);

  // Resilient QQ QR polling (allows up to 3 consecutive transient errors; stops immediately on qr_expired)
  useEffect(() => {
    const key = qqQrSession?.key;
    if (!key || !qqQrPolling) return undefined;
    let cancelled = false;
    let timer = 0;

    const poll = async () => {
      try {
        const res = await checkQQQrLogin(key);
        if (cancelled) return;
        qqPollFailuresRef.current = 0;
        setError('');
        setQqStatusText(res.status?.message || res.message);
        if (res.status?.done) {
          setQqQrPolling(false);
          setQqQrSession(null);
          await finishQQConnected();
          return;
        }
        if (res.status?.code === 'qr_expired' || !res.status?.waiting) {
          setQqQrPolling(false);
          setQqQrExpired(true);
          setError(res.status?.code === 'qr_expired' ? '二维码已过期，请点击「重新获取二维码」。' : res.message);
          return;
        }
        timer = window.setTimeout(() => void poll(), 1600);
      } catch (err) {
        if (cancelled) return;
        qqPollFailuresRef.current += 1;
        const attempts = qqPollFailuresRef.current;
        if (attempts < MAX_QR_POLL_FAILURES) {
          setQqStatusText(`网络波动，正在自动重试（${attempts}/${MAX_QR_POLL_FAILURES}）...`);
          timer = window.setTimeout(() => void poll(), 1800);
          return;
        }
        setQqQrPolling(false);
        setQqQrExpired(true);
        setError(`连续 ${MAX_QR_POLL_FAILURES} 次状态查询超时：${errorMessage(err)}，请点击「重新获取二维码」。`);
      }
    };

    timer = window.setTimeout(() => void poll(), 900);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [qqQrSession?.key, qqQrPolling, finishQQConnected]);

  function closeModal() {
    setModal(null);
    setQqQrPolling(false);
    setQqQrExpired(false);
    setQqQrSession(null);
    qqPollFailuresRef.current = 0;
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
    setQqQrPolling(false);
    setQqQrExpired(false);
    setQqQrSession(null);
    qqPollFailuresRef.current = 0;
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
        setQqQrExpired(true);
        setError('未获取到可用二维码，请点击「重新获取二维码」或使用 Cookie 备用方案。');
        return;
      }
      setQqQrMethod(session.images.qq ? 'qq' : 'wechat');
      setQqQrSession(session);
      setQqQrPolling(true);
    } catch (err) {
      setQqQrExpired(true);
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
                <span className="eyebrow apple">{isBidirectional ? '双向同步 · 红心歌单' : '源平台 · 红心来源'}</span>
                <div className="brand-title-row">
                  <h2>Apple Music</h2>
                  {apple.storefront ? (
                    <span className="storefront-badge" data-testid="apple-storefront-badge">
                      商店：{apple.storefront.toUpperCase()}
                    </span>
                  ) : null}
                </div>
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
            {apple.status === 'connected' && apple.credentialPresent
              ? '支持纯协议读取与双向红心写入，无需浏览器；会话仅保存在本机。'
              : '配置 Music-User-Token 即可启用纯协议读取与双向红心写入，无需浏览器。'}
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
              配置 / 更新 Apple Token
            </button>
            <button
              className="secondary-button"
              disabled={busy || !apple.credentialPresent}
              onClick={() => void handleRefreshApple()}
              type="button"
            >
              {busyAction === 'apple-refresh' ? <LoaderCircle className="spin" size={15} /> : <RefreshCcw size={15} />}
              立即刷新喜爱歌曲
            </button>
          </div>

          <details className="connect-fallback-details">
            <summary>
              <ChevronDown size={14} />
              更多方式：手动导入 CSV / JSON 备份文件
            </summary>
            <div className="connect-fallback-body">
              <p>仅在无法提供 Music-User-Token 时用于离线读取，导入模式下不支持向 Apple Music 写回红心。</p>
              <button
                className="ghost-button compact"
                data-testid="react-apple-import-trigger"
                disabled={busy}
                onClick={() => fileInputRef.current?.click()}
                type="button"
              >
                <FileUp size={14} />
                手动导入 CSV / JSON
              </button>
            </div>
          </details>
        </article>

        {/* Card 2: QQ Music */}
        <article className="surface-card connect-card">
          <header className="connect-card-head">
            <div className="connect-brand">
              <PlatformArtwork platform="qq" size="md" />
              <div>
                <span className="eyebrow qq">{isBidirectional ? '双向同步 · ET5T 车机' : '目标平台 · ET5T 车机'}</span>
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
            纯协议直连，秒出二维码 · 无需容器浏览器。支持手机 QQ / 微信扫码，会话仅保存在本机数据目录。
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
              扫码连接 QQ 音乐
            </button>
            <button
              className="secondary-button"
              data-testid="react-qq-check-health"
              disabled={busy || !qq.credentialPresent}
              onClick={() => void handleCheckQQHealth()}
              type="button"
            >
              {busyAction === 'qq-health' ? <LoaderCircle className="spin" size={15} /> : <Activity size={15} />}
              检查登录健康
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

      {/* Modal: QQ QR (pure HTTP, resilient polling) */}
      {modal === 'qq_qr' ? (
        <div className="modal-backdrop" onClick={closeModal} role="presentation">
          <section aria-modal="true" className="modal-card" onClick={(e) => e.stopPropagation()} role="dialog">
            <header className="modal-header">
              <div className="modal-title-group">
                <PlatformArtwork platform="qq" size="sm" />
                <div>
                  <h2>扫码连接 QQ 音乐</h2>
                  <p>纯协议直连，秒出二维码 · 无需容器浏览器</p>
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

              <div className={`stage-banner ${qqQrPolling ? 'active' : ''}`}>
                {qqQrPolling || busyAction === 'qq-snapshot'
                  ? <LoaderCircle className="spin" size={17} />
                  : <CheckCircle2 size={17} />}
                <span>{qqStatusText || '等待生成二维码'}</span>
              </div>
              {error ? <p className="inline-feedback error compact">{error}</p> : null}
              <p className="privacy-hint"><ShieldCheck size={14} />会话仅保存在本机，不会上传到第三方服务。</p>
            </div>
            <footer className="modal-footer space-between">
              <button className="ghost-button" disabled={busy} onClick={closeModal} type="button">
                取消
              </button>
              <button
                className={qqQrExpired ? 'primary-button' : 'secondary-button'}
                disabled={busy}
                onClick={() => void handleStartQQQr(true)}
                type="button"
              >
                <RefreshCcw size={15} />
                {qqQrExpired ? '重新获取二维码' : '刷新二维码'}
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
  if (platform.status === 'connected') return '已连接 · 纯 HTTP';
  if (platform.status === 'needs_attention') return '待检查';
  return '未连接';
}

function qqStatusBadge(platform: PlatformSummary): string {
  if (platform.status === 'expired') return 'Cookie 已失效';
  if (platform.status === 'connected') return '已连接';
  if (platform.status === 'needs_attention') return '待检查';
  return '未连接';
}
