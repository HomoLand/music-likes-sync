import {
  Archive,
  ArrowLeftRight,
  ArrowRight,
  Bell,
  Bot,
  CalendarClock,
  CheckCircle2,
  ExternalLink,
  Info,
  LoaderCircle,
  LogOut,
  Play,
  RefreshCcw,
  RotateCcw,
  Save,
  Send,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';

import {
  checkLatestRelease,
  createSyncBackup,
  fetchAiProviderConfig,
  fetchAutoSyncState,
  fetchBarkSettings,
  fetchSyncBackups,
  restoreSyncBackup,
  runAutoSync,
  saveAiProviderConfig,
  saveAutoSyncSettings,
  saveBarkSettings,
  saveSyncMode,
  testAiProviderConnection,
  testBarkNotification,
} from '../api/client';
import type {
  AiProviderConfig,
  AppStateSummary,
  BarkSettings,
  ReleaseCheckResult,
  SyncBackupRestoreResult,
  SyncBackupSummary,
  SyncModeId,
} from '../api/types';
import { StatusPill } from '../components/MusicVisuals';
import { errorMessage, formatAbsoluteTime, formatCount, formatRelativeTime } from '../utils/format';

interface SettingsScreenProps {
  appState: AppStateSummary | null;
  onRefresh: () => Promise<void>;
  onModeChanged?: () => Promise<void>;
  onProgressStart: () => void;
  onLogout: () => void;
}

const INTERVAL_OPTIONS = [
  { value: 15, label: '每 15 分钟' },
  { value: 30, label: '每 30 分钟' },
  { value: 60, label: '每小时' },
  { value: 180, label: '每 3 小时' },
  { value: 360, label: '每 6 小时' },
  { value: 720, label: '每 12 小时' },
  { value: 1440, label: '每天' },
];

const CONFIDENCE_OPTIONS = [0.85, 0.88, 0.9, 0.92, 0.95, 0.98];

declare const __APP_VERSION__: string;

export function SettingsScreen({
  appState,
  onRefresh,
  onModeChanged,
  onProgressStart,
  onLogout,
}: SettingsScreenProps) {
  // ---- Section 0: Sync Direction & Strategy ----
  const [modeBusy, setModeBusy] = useState(false);
  const [modeMessage, setModeMessage] = useState('');
  const [modeError, setModeError] = useState('');
  const currentMode: SyncModeId = appState?.currentMode === 'canonical_mirror' ? 'canonical_mirror' : 'union_convergence';
  const isBidirectional = currentMode === 'union_convergence';

  // ---- Section 1: Auto Sync ----
  const [autoEnabled, setAutoEnabled] = useState(false);
  const [intervalMinutes, setIntervalMinutes] = useState(60);
  const [autoExecuteAdditions, setAutoExecuteAdditions] = useState(true);
  const [preferHighQuality, setPreferHighQuality] = useState(true);
  const [aiAutoResolveEnabled, setAiAutoResolveEnabled] = useState(false);
  const [aiAutoResolveConsent, setAiAutoResolveConsent] = useState(false);
  const [aiAutoResolveMinConfidence, setAiAutoResolveMinConfidence] = useState(0.92);
  const [autoBusy, setAutoBusy] = useState(false);
  const [autoMessage, setAutoMessage] = useState('');
  const [autoError, setAutoError] = useState('');

  // ---- Section 2: Bark ----
  const [bark, setBark] = useState<BarkSettings>({
    enabled: false,
    configured: false,
    maskedUrl: '',
    source: 'none',
    events: {
      authExpired: true,
      syncAdded: true,
      needsAttention: true,
      syncFailed: true,
    },
  });
  const [barkUrlInput, setBarkUrlInput] = useState('');
  const [barkBusy, setBarkBusy] = useState(false);
  const [barkMessage, setBarkMessage] = useState('');
  const [barkError, setBarkError] = useState('');

  // ---- Section 3: AI Provider ----
  const [aiConfig, setAiConfig] = useState<AiProviderConfig>({
    provider: 'openai-compatible',
    baseUrl: '',
    model: '',
    hasApiKey: false,
    apiKeySource: 'none',
    configured: false,
    batchSize: 12,
    thinking: false,
  });
  const [aiApiKeyInput, setAiApiKeyInput] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [aiMessage, setAiMessage] = useState('');
  const [aiError, setAiError] = useState('');

  // ---- Section 4: Backups & Release ----
  const [backups, setBackups] = useState<SyncBackupSummary[]>([]);
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupMessage, setBackupMessage] = useState('');
  const [backupError, setBackupError] = useState('');
  const [restorePreview, setRestorePreview] = useState<SyncBackupRestoreResult | null>(null);
  const [releaseChecking, setReleaseChecking] = useState(false);
  const [releaseResult, setReleaseResult] = useState<ReleaseCheckResult | null>(null);

  const appVersion = appState?.version || (typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '2.0.0');

  useEffect(() => {
    void loadAll();
  }, []);

  async function loadAll() {
    await Promise.allSettled([
      fetchAutoSyncState().then((res) => {
        const a = res.automation;
        setAutoEnabled(a.enabled);
        setIntervalMinutes(a.intervalMinutes || 60);
        setAutoExecuteAdditions(a.autoExecuteAdditions);
        setPreferHighQuality(a.preferHighQuality);
        setAiAutoResolveEnabled(a.aiAutoResolveEnabled);
        setAiAutoResolveConsent(a.aiAutoResolveConsent);
        setAiAutoResolveMinConfidence(a.aiAutoResolveMinConfidence || 0.92);
      }),
      fetchBarkSettings().then(setBark),
      fetchAiProviderConfig().then(setAiConfig),
      fetchSyncBackups().then((res) => setBackups(res.backups)),
    ]);
  }

  async function handleSelectMode(nextMode: SyncModeId) {
    if (modeBusy || nextMode === currentMode) return;
    setModeBusy(true);
    setModeError('');
    setModeMessage('');
    try {
      const res = await saveSyncMode(nextMode);
      if (onModeChanged) await onModeChanged();
      else await onRefresh();
      await fetchAutoSyncState().then((autoRes) => {
        const a = autoRes.automation;
        setAutoEnabled(a.enabled);
        setIntervalMinutes(a.intervalMinutes || 60);
        setAutoExecuteAdditions(a.autoExecuteAdditions);
        setPreferHighQuality(a.preferHighQuality);
        setAiAutoResolveEnabled(a.aiAutoResolveEnabled);
        setAiAutoResolveConsent(a.aiAutoResolveConsent);
        setAiAutoResolveMinConfidence(a.aiAutoResolveMinConfidence || 0.92);
      }).catch(() => undefined);
      setModeMessage(res.message || '已切换同步策略，旧预览已重置。');
    } catch (err) {
      setModeError(errorMessage(err));
    } finally {
      setModeBusy(false);
    }
  }

  async function handleSaveAutoSync() {
    if (aiAutoResolveEnabled && !aiAutoResolveConsent) {
      setAutoError('启用 AI 自动裁决灰区前，请先勾选授权说明。');
      return;
    }
    setAutoBusy(true);
    setAutoError('');
    setAutoMessage('');
    try {
      await saveAutoSyncSettings({
        enabled: autoEnabled,
        intervalMinutes,
        targets: appState?.currentMode === 'union_convergence' ? ['qq', 'apple'] : ['qq'],
        autoExecuteAdditions,
        preferHighQuality,
        aiAutoResolveEnabled,
        aiAutoResolveConsent,
        aiAutoResolveMinConfidence,
      });
      await onRefresh();
      setAutoMessage('自动同步与音质偏好已保存。');
    } catch (err) {
      setAutoError(errorMessage(err));
    } finally {
      setAutoBusy(false);
    }
  }

  async function handleRunAutoSync(dryRun: boolean) {
    setAutoBusy(true);
    setAutoError('');
    setAutoMessage('');
    onProgressStart();
    try {
      const res = await runAutoSync({ dryRun });
      await onRefresh();
      setAutoMessage(res.message || (dryRun ? '模拟检查完成。' : '立即同步执行完成。'));
    } catch (err) {
      setAutoError(errorMessage(err));
    } finally {
      setAutoBusy(false);
    }
  }

  async function handleSaveBark(event: FormEvent, clearUrl = false) {
    event.preventDefault();
    setBarkBusy(true);
    setBarkError('');
    setBarkMessage('');
    try {
      const res = await saveBarkSettings({
        enabled: clearUrl ? false : bark.enabled,
        url: clearUrl ? undefined : barkUrlInput,
        clearUrl,
        events: bark.events,
      });
      setBark(res);
      setBarkUrlInput('');
      setBarkMessage(res.message);
      await onRefresh();
    } catch (err) {
      setBarkError(errorMessage(err));
    } finally {
      setBarkBusy(false);
    }
  }

  async function handleTestBark() {
    setBarkBusy(true);
    setBarkError('');
    setBarkMessage('');
    try {
      const res = await testBarkNotification();
      setBarkMessage(res.message);
    } catch (err) {
      setBarkError(errorMessage(err));
    } finally {
      setBarkBusy(false);
    }
  }

  async function handleSaveAi(event: FormEvent) {
    event.preventDefault();
    setAiBusy(true);
    setAiError('');
    setAiMessage('');
    try {
      const res = await saveAiProviderConfig({
        provider: aiConfig.provider,
        baseUrl: aiConfig.baseUrl,
        model: aiConfig.model,
        apiKey: aiApiKeyInput,
        batchSize: aiConfig.batchSize,
        thinking: aiConfig.thinking,
      });
      setAiConfig(res);
      setAiApiKeyInput('');
      setAiMessage(res.message);
      await onRefresh();
    } catch (err) {
      setAiError(errorMessage(err));
    } finally {
      setAiBusy(false);
    }
  }

  async function handleTestAi() {
    setAiBusy(true);
    setAiError('');
    setAiMessage('');
    try {
      const res = await testAiProviderConnection();
      setAiMessage(
        res.latencyMs !== undefined
          ? `${res.message}（${res.latencyMs}ms）`
          : (res.message || '模型连通性测试通过。'),
      );
    } catch (err) {
      setAiError(errorMessage(err));
    } finally {
      setAiBusy(false);
    }
  }

  async function handleCreateBackup() {
    setBackupBusy(true);
    setBackupError('');
    setBackupMessage('');
    try {
      const res = await createSyncBackup({ targets: ['qq'] });
      const list = await fetchSyncBackups();
      setBackups(list.backups);
      setBackupMessage(`已创建恢复点 ${res.backup.id.slice(0, 8)}。`);
    } catch (err) {
      setBackupError(errorMessage(err));
    } finally {
      setBackupBusy(false);
    }
  }

  async function handlePreviewRestore(backupId: string) {
    setBackupBusy(true);
    setBackupError('');
    setBackupMessage('');
    try {
      const res = await restoreSyncBackup({ backupId, targets: ['qq'], dryRun: true });
      setRestorePreview(res);
      setBackupMessage(res.plan.missing > 0
        ? `检测到 ${formatCount(res.plan.missing)} 首缺失歌曲可补回。`
        : '当前 QQ「我喜欢」已包含该恢复点全部曲目。');
    } catch (err) {
      setBackupError(errorMessage(err));
    } finally {
      setBackupBusy(false);
    }
  }

  async function handleConfirmRestore() {
    if (!restorePreview) return;
    setBackupBusy(true);
    setBackupError('');
    setBackupMessage('');
    try {
      const res = await restoreSyncBackup({
        backupId: restorePreview.backup.id,
        targets: ['qq'],
        dryRun: false,
        confirmText: restorePreview.confirmationText,
      });
      setRestorePreview(null);
      await onRefresh();
      setBackupMessage(res.message || `已从恢复点补回 ${formatCount(res.plan.missing)} 首歌曲。`);
    } catch (err) {
      setBackupError(errorMessage(err));
    } finally {
      setBackupBusy(false);
    }
  }

  async function handleCheckRelease() {
    setReleaseChecking(true);
    try {
      const res = await checkLatestRelease(appVersion);
      setReleaseResult(res);
    } finally {
      setReleaseChecking(false);
    }
  }

  return (
    <section className="settings-screen" data-testid="react-settings-screen">
      {/* Top Full-Width Section: Sync Direction & Strategy */}
      <article className="surface-card settings-card mode-switcher-section">
        <header className="card-header compact">
          <div>
            <h2><ArrowLeftRight size={18} />同步方向与策略</h2>
            <p>切换后立即生效，并自动重置旧的差异预览。</p>
          </div>
          <StatusPill tone={isBidirectional ? 'success' : 'neutral'}>
            {isBidirectional ? '双向红心 · 只增不删' : 'Apple → QQ 单向镜像'}
          </StatusPill>
        </header>

        <div className="mode-card-grid">
          <button
            aria-pressed={currentMode === 'union_convergence'}
            className={currentMode === 'union_convergence' ? 'mode-card active' : 'mode-card'}
            data-testid="sync-mode-union"
            disabled={modeBusy}
            onClick={() => void handleSelectMode('union_convergence')}
            type="button"
          >
            <div className="mode-card-head">
              <span className="mode-card-title">
                <ArrowLeftRight size={16} />
                <strong>双向红心同步 · 只增不删（推荐）</strong>
              </span>
              {currentMode === 'union_convergence' ? <CheckCircle2 className="mode-check" size={17} /> : null}
            </div>
            <p>
              Apple 新增按最高音质写入 QQ「我喜欢」，ET5T 车机 QQ 新收藏自动写回 Apple「喜爱歌曲」，两边永不自动删除。
            </p>
          </button>

          <button
            aria-pressed={currentMode === 'canonical_mirror'}
            className={currentMode === 'canonical_mirror' ? 'mode-card active' : 'mode-card'}
            data-testid="sync-mode-canonical"
            disabled={modeBusy}
            onClick={() => void handleSelectMode('canonical_mirror')}
            type="button"
          >
            <div className="mode-card-head">
              <span className="mode-card-title">
                <ArrowRight size={16} />
                <strong>Apple → QQ 单向镜像</strong>
              </span>
              {currentMode === 'canonical_mirror' ? <CheckCircle2 className="mode-check" size={17} /> : null}
            </div>
            <p>
              以 Apple Music 为基准单向同步到 QQ 音乐，QQ 多余曲目进入「取消红心」人工确认。
            </p>
          </button>
        </div>

        {modeError ? <p className="inline-feedback error compact" role="alert">{modeError}</p> : null}
        {!modeError && modeMessage ? <p className="inline-feedback success compact" role="status">{modeMessage}</p> : null}
      </article>

      <div className="settings-grid">
        {/* Card 1: Auto Sync & Quality */}
        <article className="surface-card settings-card">
          <header className="card-header compact">
            <div>
              <h2><CalendarClock size={18} />全自动同步与车机音质</h2>
              <p>
                {isBidirectional
                  ? '定时双向刷新曲库并自动补齐高置信新增，两边永不自动删除。'
                  : '定时刷新两端曲库并自动同步高置信新增，取消红心永不自动删除。'}
              </p>
            </div>
            <StatusPill tone={autoEnabled ? 'success' : 'neutral'}>
              {autoEnabled ? '已启用' : '已暂停'}
            </StatusPill>
          </header>

          <div className="form-stack">
            <label className="toggle-row">
              <div>
                <strong>启用定时自动同步</strong>
                <small>
                  {isBidirectional
                    ? '在后台按固定频率执行 Apple Music ↔ QQ 音乐双向检查与补齐'
                    : '在后台按固定频率执行 Apple Music → QQ 音乐检查与同步'}
                </small>
              </div>
              <input
                checked={autoEnabled}
                onChange={(e) => setAutoEnabled(e.target.checked)}
                type="checkbox"
              />
            </label>

            <label className="field-row">
              <span>同步频率</span>
              <select
                value={intervalMinutes}
                onChange={(e) => setIntervalMinutes(Number(e.target.value))}
              >
                {INTERVAL_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
            </label>

            <label className="toggle-row">
              <div>
                <strong>自动写入高置信新增</strong>
                <small>
                  {isBidirectional
                    ? '命中正式录音时自动双向补齐到对应平台的喜欢歌单'
                    : '命中正式录音且可播放时直接加入 QQ「我喜欢」'}
                </small>
              </div>
              <input
                checked={autoExecuteAdditions}
                onChange={(e) => setAutoExecuteAdditions(e.target.checked)}
                type="checkbox"
              />
            </label>

            <label className="toggle-row">
              <div>
                <strong>ET5T 高音质优先</strong>
                <small>QQ 侧优先选择杜比/Hi-Res/母带/FLAC 无损版本</small>
              </div>
              <input
                checked={preferHighQuality}
                onChange={(e) => setPreferHighQuality(e.target.checked)}
                type="checkbox"
              />
            </label>

            <div className="sub-box">
              <label className="toggle-row">
                <div>
                  <strong><Sparkles size={14} />AI 自动裁决灰区新增</strong>
                  <small>仅自动放行高把握新增，绝不自动跳过或删除任何曲目</small>
                </div>
                <input
                  checked={aiAutoResolveEnabled}
                  disabled={!appState?.aiConfigured && !aiConfig.configured}
                  onChange={(e) => setAiAutoResolveEnabled(e.target.checked)}
                  type="checkbox"
                />
              </label>

              {aiAutoResolveEnabled ? (
                <div className="ai-auto-extra">
                  <label className="field-row">
                    <span>最低置信度门槛</span>
                    <select
                      value={aiAutoResolveMinConfidence}
                      onChange={(e) => setAiAutoResolveMinConfidence(Number(e.target.value))}
                    >
                      {CONFIDENCE_OPTIONS.map((val) => (
                        <option key={val} value={val}>{Math.round(val * 100)}%</option>
                      ))}
                    </select>
                  </label>
                  <label className="checkbox-line">
                    <input
                      checked={aiAutoResolveConsent}
                      onChange={(e) => setAiAutoResolveConsent(e.target.checked)}
                      type="checkbox"
                    />
                    <span>我同意将待复核曲目的脱敏元数据（歌名、歌手、专辑、时长）发送给已配置的 AI 模型进行辅助裁决。</span>
                  </label>
                </div>
              ) : null}
            </div>
          </div>

          {autoError ? <p className="inline-feedback error compact" role="alert">{autoError}</p> : null}
          {!autoError && autoMessage ? <p className="inline-feedback success compact" role="status">{autoMessage}</p> : null}

          <div className="card-footer-actions">
            <button className="primary-button" disabled={autoBusy} onClick={() => void handleSaveAutoSync()} type="button">
              <Save size={15} />
              保存设置
            </button>
            <button className="ghost-button" disabled={autoBusy} onClick={() => void handleRunAutoSync(true)} type="button">
              立即模拟检查
            </button>
            <button className="secondary-button" disabled={autoBusy} onClick={() => void handleRunAutoSync(false)} type="button">
              <Play size={14} fill="currentColor" />
              立即执行同步
            </button>
          </div>
        </article>

        {/* Card 2: Bark Push */}
        <article className="surface-card settings-card">
          <header className="card-header compact">
            <div>
              <h2><Bell size={18} />Bark 推送通知</h2>
              <p>凭据失效、新增简报或需要人工确认时推送到手机。</p>
            </div>
            <StatusPill tone={bark.enabled && bark.configured ? 'success' : 'neutral'}>
              {bark.enabled && bark.configured ? '已开启' : bark.configured ? '已暂停' : '未配置'}
            </StatusPill>
          </header>

          <form className="form-stack" onSubmit={(e) => void handleSaveBark(e, false)}>
            <label className="toggle-row">
              <div>
                <strong>启用 Bark 推送</strong>
                <small>{bark.source === 'env' ? '当前地址来自环境变量' : bark.configured ? `已配置：${bark.maskedUrl}` : '尚未保存推送地址'}</small>
              </div>
              <input
                checked={bark.enabled}
                onChange={(e) => setBark((prev) => ({ ...prev, enabled: e.target.checked }))}
                type="checkbox"
              />
            </label>

            <label className="field-block">
              <span>Bark 推送 URL（留空保留现有地址）</span>
              <input
                autoComplete="off"
                disabled={barkBusy}
                onChange={(e) => setBarkUrlInput(e.target.value)}
                placeholder={bark.configured ? '已保存，输入新地址以覆盖' : 'https://api.day.app/你的Key'}
                type="password"
                value={barkUrlInput}
              />
            </label>

            <div className="checkbox-grid">
              <label className="checkbox-line">
                <input
                  checked={bark.events.authExpired}
                  onChange={(e) => setBark((prev) => ({ ...prev, events: { ...prev.events, authExpired: e.target.checked } }))}
                  type="checkbox"
                />
                <span>凭据失效告警</span>
              </label>
              <label className="checkbox-line">
                <input
                  checked={bark.events.syncAdded}
                  onChange={(e) => setBark((prev) => ({ ...prev, events: { ...prev.events, syncAdded: e.target.checked } }))}
                  type="checkbox"
                />
                <span>同步新增简报</span>
              </label>
              <label className="checkbox-line">
                <input
                  checked={bark.events.needsAttention}
                  onChange={(e) => setBark((prev) => ({ ...prev, events: { ...prev.events, needsAttention: e.target.checked } }))}
                  type="checkbox"
                />
                <span>待确认与取消信号提醒</span>
              </label>
              <label className="checkbox-line">
                <input
                  checked={bark.events.syncFailed}
                  onChange={(e) => setBark((prev) => ({ ...prev, events: { ...prev.events, syncFailed: e.target.checked } }))}
                  type="checkbox"
                />
                <span>同步失败告警</span>
              </label>
            </div>

            {barkError ? <p className="inline-feedback error compact" role="alert">{barkError}</p> : null}
            {!barkError && barkMessage ? <p className="inline-feedback success compact" role="status">{barkMessage}</p> : null}

            <div className="card-footer-actions">
              <button className="primary-button" disabled={barkBusy} type="submit">
                <Save size={15} />
                保存 Bark 设置
              </button>
              <button
                className="secondary-button"
                disabled={barkBusy || (!bark.configured && !barkUrlInput.trim())}
                onClick={() => void handleTestBark()}
                type="button"
              >
                <Send size={14} />
                发送测试推送
              </button>
              {bark.configured && bark.source !== 'env' ? (
                <button
                  className="ghost-button"
                  disabled={barkBusy}
                  onClick={(e) => void handleSaveBark(e, true)}
                  type="button"
                >
                  清空地址
                </button>
              ) : null}
            </div>
          </form>
        </article>

        {/* Card 3: AI Provider */}
        <article className="surface-card settings-card">
          <header className="card-header compact">
            <div>
              <h2><Bot size={18} />AI 审校模型</h2>
              <p>兼容 OpenAI-Compatible / DeepSeek / OpenAI 接口，API Key 只写不回显。</p>
            </div>
            <StatusPill tone={aiConfig.configured ? 'success' : 'neutral'}>
              {aiConfig.configured ? '已配置' : '未配置'}
            </StatusPill>
          </header>

          <form className="form-stack" onSubmit={(e) => void handleSaveAi(e)}>
            <label className="field-row">
              <span>Provider 类型</span>
              <select
                value={aiConfig.provider}
                onChange={(e) => setAiConfig((prev) => ({ ...prev, provider: e.target.value }))}
              >
                <option value="openai-compatible">OpenAI-Compatible</option>
                <option value="deepseek">DeepSeek</option>
                <option value="openai">OpenAI</option>
              </select>
            </label>

            <label className="field-block">
              <span>Base URL</span>
              <input
                disabled={aiBusy}
                onChange={(e) => setAiConfig((prev) => ({ ...prev, baseUrl: e.target.value }))}
                placeholder="https://api.deepseek.com/v1"
                type="text"
                value={aiConfig.baseUrl}
              />
            </label>

            <div className="field-grid-2">
              <label className="field-block">
                <span>Model 名称</span>
                <input
                  disabled={aiBusy}
                  onChange={(e) => setAiConfig((prev) => ({ ...prev, model: e.target.value }))}
                  placeholder="deepseek-chat"
                  type="text"
                  value={aiConfig.model}
                />
              </label>

              <label className="field-block">
                <span>批量大小</span>
                <input
                  disabled={aiBusy}
                  max={50}
                  min={1}
                  onChange={(e) => setAiConfig((prev) => ({ ...prev, batchSize: Number(e.target.value) || 12 }))}
                  type="number"
                  value={aiConfig.batchSize}
                />
              </label>
            </div>

            <label className="field-block">
              <span>
                API Key
                {aiConfig.hasApiKey
                  ? `（${aiConfig.apiKeySource === 'env' ? '来自环境变量' : '已保存密钥'}）`
                  : ''}
              </span>
              <input
                autoComplete="off"
                disabled={aiBusy}
                onChange={(e) => setAiApiKeyInput(e.target.value)}
                placeholder={aiConfig.hasApiKey ? '留空保留现有密钥' : 'sk-...'}
                type="password"
                value={aiApiKeyInput}
              />
            </label>

            <label className="toggle-row">
              <div>
                <strong>开启思考模式（Thinking）</strong>
                <small>部分推理模型支持，开启后响应可能稍慢但对疑难版本更稳</small>
              </div>
              <input
                checked={aiConfig.thinking}
                onChange={(e) => setAiConfig((prev) => ({ ...prev, thinking: e.target.checked }))}
                type="checkbox"
              />
            </label>

            {aiError ? <p className="inline-feedback error compact" role="alert">{aiError}</p> : null}
            {!aiError && aiMessage ? <p className="inline-feedback success compact" role="status">{aiMessage}</p> : null}

            <div className="card-footer-actions">
              <button className="primary-button" disabled={aiBusy} type="submit">
                <Save size={15} />
                保存模型配置
              </button>
              <button
                className="secondary-button"
                disabled={aiBusy || !aiConfig.configured}
                onClick={() => void handleTestAi()}
                type="button"
              >
                {aiBusy ? <LoaderCircle className="spin" size={14} /> : <RefreshCcw size={14} />}
                测试模型连通性
              </button>
            </div>
          </form>
        </article>

        {/* Card 4: Backups & System Info */}
        <article className="surface-card settings-card">
          <header className="card-header compact">
            <div>
              <h2><Archive size={18} />删前恢复点与系统信息</h2>
              <p>每次移除前自动生成恢复点，可随时检查差异并安全补回。</p>
            </div>
            <button className="secondary-button compact" disabled={backupBusy} onClick={() => void handleCreateBackup()} type="button">
              <Archive size={14} />
              立即创建备份
            </button>
          </header>

          {backups.length ? (
            <ul className="backup-list">
              {backups.slice(0, 6).map((b) => {
                const qqTarget = b.targets.find((t) => t.target === 'qq') || b.targets[0];
                return (
                  <li className="backup-row" key={b.id}>
                    <div>
                      <strong title={formatAbsoluteTime(b.createdAt)}>
                        {b.createdAt ? formatRelativeTime(b.createdAt) : b.id.slice(0, 8)}
                      </strong>
                      <small>
                        {formatCount(qqTarget?.count || 0)} 首 · 校验码 <code>{qqTarget?.checksum?.slice(0, 8) || '—'}</code>
                      </small>
                    </div>
                    <button
                      className="mini-btn"
                      disabled={backupBusy}
                      onClick={() => void handlePreviewRestore(b.id)}
                      type="button"
                    >
                      <RotateCcw size={13} />
                      检查恢复差异
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="meta-muted">暂无恢复点，点击右上角可手动创建。</p>
          )}

          {restorePreview ? (
            <div className="restore-box">
              <div>
                <strong>
                  {restorePreview.plan.missing > 0
                    ? `发现 ${formatCount(restorePreview.plan.missing)} 首缺失歌曲可补回`
                    : '无需恢复，当前曲库已完整'}
                </strong>
                <small>恢复只会补回缺失曲目，不会删除现有歌曲。</small>
              </div>
              {restorePreview.plan.missing > 0 ? (
                <button className="primary-button compact" disabled={backupBusy} onClick={() => void handleConfirmRestore()} type="button">
                  确认恢复
                </button>
              ) : null}
            </div>
          ) : null}

          {backupError ? <p className="inline-feedback error compact">{backupError}</p> : null}
          {!backupError && backupMessage ? <p className="inline-feedback success compact">{backupMessage}</p> : null}

          <div className="system-info-divider" />

          <div className="system-info-box">
            <div className="system-info-row">
              <span><Info size={14} />当前版本</span>
              <strong>v{appVersion}</strong>
            </div>
            <div className="system-info-row">
              <span><ShieldCheck size={14} />隐私边界</span>
              <small>凭据仅保存在本机 data 目录；默认只发送脱敏曲目元数据给已配置的 AI。</small>
            </div>
            <div className="card-footer-actions">
              <button className="ghost-button compact" disabled={releaseChecking} onClick={() => void handleCheckRelease()} type="button">
                {releaseChecking ? <LoaderCircle className="spin" size={14} /> : <RefreshCcw size={14} />}
                检查更新
              </button>
              {releaseResult?.releaseUrl ? (
                <a className="ghost-button compact" href={releaseResult.releaseUrl} rel="noreferrer" target="_blank">
                  <ExternalLink size={14} />
                  查看发布页
                </a>
              ) : null}
              {appState?.authEnabled ? (
                <button className="danger-outline-btn" onClick={onLogout} type="button">
                  <LogOut size={14} />
                  退出登录
                </button>
              ) : null}
            </div>
            {releaseResult ? <p className="meta-muted">{releaseResult.message}</p> : null}
          </div>
        </article>
      </div>
    </section>
  );
}
