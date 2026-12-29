import {
  AlertTriangle,
  ArrowLeftRight,
  ArrowRight,
  CheckCircle2,
  Clock,
  Disc3,
  Link2,
  PauseCircle,
  Play,
  RefreshCcw,
  ShieldAlert,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { useEffect, useState } from 'react';

import type { AppStateSummary, PlatformSummary, QualitySummary, ReviewTabId } from '../api/types';
import { PlatformArtwork, StatusPill } from '../components/MusicVisuals';
import {
  connectionModeLabel,
  foldActivities,
  formatAbsoluteTime,
  formatCount,
  formatCountdown,
  formatIntervalLabel,
  formatRelativeTime,
  highQualityCount,
  QUALITY_TIER_META,
  translateSyncStatus,
} from '../utils/format';

interface SyncCenterScreenProps {
  appState: AppStateSummary | null;
  loading: boolean;
  syncBusy: boolean;
  syncMessage: string;
  syncError: string;
  onRunSyncNow: () => void;
  onRunCheckOnly: () => void;
  onOpenReview: (tab: ReviewTabId) => void;
  onOpenConnect: () => void;
  onOpenSettings: () => void;
}

export function SyncCenterScreen({
  appState,
  loading,
  syncBusy,
  syncMessage,
  syncError,
  onRunSyncNow,
  onRunCheckOnly,
  onOpenReview,
  onOpenConnect,
  onOpenSettings,
}: SyncCenterScreenProps) {
  const [, setTick] = useState(0);

  useEffect(() => {
    const timer = window.setInterval(() => setTick((t) => t + 1), 30000);
    return () => window.clearInterval(timer);
  }, []);

  const isBidirectional = appState?.currentMode === 'union_convergence';
  const apple = findPlatform(appState, 'apple');
  const qq = findPlatform(appState, 'qq');
  const buckets = appState?.preview.buckets || [];
  const countOf = (id: string) => buckets.find((b) => b.id === id)?.count || 0;
  const willAddCount = countOf('will_add');
  const needsConfirmCount = countOf('needs_confirmation');
  const notFoundCount = countOf('not_found');
  const mayDeleteCount = countOf('may_delete');

  const appleReady = apple.status === 'connected';
  const qqReady = qq.status === 'connected';
  const bothReady = appleReady && qqReady;
  const autoSync = appState?.autoSync;
  const foldedActivity = foldActivities(appState?.recentActivity || []);

  const countdown = autoSync?.enabled && autoSync.nextRunAt ? formatCountdown(autoSync.nextRunAt) : '';

  return (
    <section className="sync-center-screen" data-testid="react-sync-center">
      {/* Hero Pipeline Card: Apple Music <-> / -> QQ Music */}
      <div className="pipeline-hero">
        {/* Apple Music */}
        <article className="pipeline-card source">
          <div className="pipeline-card-top">
            <PlatformArtwork platform="apple" size="md" />
            <div className="pipeline-card-title">
              <span className="eyebrow apple">{isBidirectional ? '双向同步 · 红心歌单' : '源平台 · 红心基准'}</span>
              <div className="brand-title-row">
                <strong>Apple Music</strong>
                {apple.storefront ? (
                  <span className="storefront-badge">{apple.storefront.toUpperCase()}</span>
                ) : null}
              </div>
            </div>
          </div>
          <div className="pipeline-card-metric">
            <strong className="metric-num">{loading && !appState ? '—' : formatCount(apple.tracks)}</strong>
            <span>首喜欢歌曲</span>
          </div>
          <div className="pipeline-card-meta">
            <StatusPill tone={platformTone(apple.status)}>
              {platformStatusText(apple)}
            </StatusPill>
            {apple.lastFetchedAt ? (
              <time
                dateTime={apple.lastFetchedAt}
                title={formatAbsoluteTime(apple.lastFetchedAt)}
              >
                刷新于 {formatRelativeTime(apple.lastFetchedAt)}
              </time>
            ) : (
              <span className="meta-muted">尚未刷新红心</span>
            )}
          </div>
        </article>

        {/* Flow Indicator */}
        <div className="pipeline-flow">
          <div className={autoSync?.enabled ? 'flow-orb active' : 'flow-orb'}>
            {isBidirectional ? (
              <ArrowLeftRight size={24} strokeWidth={2.2} />
            ) : (
              <ArrowRight size={24} strokeWidth={2.2} />
            )}
          </div>
          <span className={isBidirectional ? 'mode-pill bidirectional' : 'mode-pill canonical'}>
            {isBidirectional ? '双向红心 · 只增不删' : '单向镜像 · Apple → QQ'}
          </span>
          <button
            className="flow-status-btn"
            onClick={onOpenSettings}
            title="前往自动化与设置调整同步频率"
            type="button"
          >
            {autoSync?.enabled ? (
              <>
                <span className="flow-dot active" />
                <strong>自动同步运行中 · {formatIntervalLabel(autoSync.intervalMinutes)}</strong>
                <small>{countdown ? `下次执行：${countdown}` : '等待调度器触发'}</small>
              </>
            ) : (
              <>
                <PauseCircle size={14} />
                <strong>自动同步已暂停</strong>
                <small>点击前往设置开启</small>
              </>
            )}
          </button>
          {autoSync && autoSync.consecutiveFailures > 0 ? (
            <div className="flow-backoff-warn">
              <AlertTriangle size={13} />
              <span>
                连续失败 {autoSync.consecutiveFailures} 次
                {autoSync.backoffUntil ? ` · 退避至 ${formatRelativeTime(autoSync.backoffUntil)}` : ''}
              </span>
            </div>
          ) : null}
        </div>

        {/* QQ Music */}
        <article className="pipeline-card target">
          <div className="pipeline-card-top">
            <PlatformArtwork platform="qq" size="md" />
            <div className="pipeline-card-title">
              <span className="eyebrow qq">{isBidirectional ? '双向同步 · ET5T 车机' : '目标平台 · ET5T 车机'}</span>
              <strong>QQ 音乐「{qq.playlistName || '我喜欢'}」</strong>
            </div>
          </div>
          <div className="pipeline-card-metric">
            <strong className="metric-num">{loading && !appState ? '—' : formatCount(qq.tracks)}</strong>
            <span>首曲目</span>
          </div>
          <div className="pipeline-card-meta">
            <StatusPill tone={platformTone(qq.status)}>
              {platformStatusText(qq)}
            </StatusPill>
            {qq.lastFetchedAt ? (
              <time
                dateTime={qq.lastFetchedAt}
                title={formatAbsoluteTime(qq.lastFetchedAt)}
              >
                刷新于 {formatRelativeTime(qq.lastFetchedAt)}
              </time>
            ) : (
              <span className="meta-muted">尚未读取曲库</span>
            )}
          </div>
          <QualitySummaryBar onOpenQuality={() => onOpenReview('quality_audit')} summary={qq.qualitySummary} />
        </article>
      </div>

      {/* 4-cell clickable metrics + Single Dynamic CTA */}
      <div className="metrics-action-band">
        <div className="metric-grid-4">
          <button
            className="metric-card accent"
            onClick={() => onOpenReview('will_add')}
            type="button"
          >
            <span className="metric-label">待同步新增</span>
            <strong className="metric-value">{formatCount(willAddCount)}</strong>
            <span className="metric-hint">
              {willAddCount > 0 ? (isBidirectional ? '查看双向待补齐曲目' : '查看并同步到 QQ') : '暂无新增'}
            </span>
          </button>

          <button
            className="metric-card warning"
            onClick={() => onOpenReview('needs_confirmation')}
            type="button"
          >
            <span className="metric-label">待你确认</span>
            <strong className="metric-value">{formatCount(needsConfirmCount)}</strong>
            <span className="metric-hint">{needsConfirmCount > 0 ? '需试听确认版本' : '无待确认项'}</span>
          </button>

          <button
            className="metric-card muted"
            onClick={() => onOpenReview('not_found')}
            type="button"
          >
            <span className="metric-label">未找到 / 灰歌</span>
            <strong className="metric-value">{formatCount(notFoundCount)}</strong>
            <span className="metric-hint">{notFoundCount > 0 ? '可重试搜索候选' : '全部命中'}</span>
          </button>

          <button
            className={isBidirectional && mayDeleteCount === 0 ? 'metric-card muted' : 'metric-card danger'}
            onClick={() => onOpenReview(isBidirectional && mayDeleteCount === 0 ? 'needs_confirmation' : 'may_delete')}
            type="button"
          >
            <span className="metric-label">取消红心</span>
            <strong className="metric-value">{formatCount(mayDeleteCount)}</strong>
            <span className="metric-hint">
              {isBidirectional && mayDeleteCount === 0
                ? '只增不删模式 · 永不自动删除'
                : (mayDeleteCount > 0 ? '人工确认后移除' : '无移除信号')}
            </span>
          </button>
        </div>

        <div className="primary-cta-bar">
          <div className="primary-cta-copy">
            <strong>{bothReady ? (appState?.preview.nextAction || '两端已就绪，可随时同步') : '请先完成平台连接'}</strong>
            <span>
              {bothReady
                ? (isBidirectional
                  ? 'Apple 新增同步最高音质到 QQ，车机 QQ 新收藏自动补回 Apple，两端均不自动删除。'
                  : '默认启用 ET5T 高音质优先与灰歌拦截；取消红心永远保留人工确认。')
                : `${!appleReady ? 'Apple Music' : ''}${!appleReady && !qqReady ? ' 与 ' : ''}${!qqReady ? 'QQ 音乐' : ''} 需要连接或续期后才能同步。`}
            </span>
          </div>
          <div className="primary-cta-buttons">
            {bothReady ? (
              <>
                <button
                  className="ghost-button"
                  data-testid="react-run-sync-check"
                  disabled={syncBusy}
                  onClick={onRunCheckOnly}
                  type="button"
                >
                  <RefreshCcw size={16} />
                  仅检查差异（预览）
                </button>
                <button
                  className="primary-button"
                  data-testid="react-sync-now"
                  disabled={syncBusy}
                  onClick={onRunSyncNow}
                  type="button"
                >
                  <Play size={16} fill="currentColor" />
                  {syncBusy ? '正在同步...' : '立即同步一次'}
                </button>
              </>
            ) : (
              <button
                className="primary-button"
                data-testid="react-run-sync-check"
                onClick={onOpenConnect}
                type="button"
              >
                <Link2 size={16} />
                去连接平台
              </button>
            )}
          </div>
        </div>

        {syncError ? <p className="inline-feedback error" role="alert">{syncError}</p> : null}
        {!syncError && syncMessage ? <p className="inline-feedback success" role="status">{syncMessage}</p> : null}
      </div>

      {/* Real Activity Timeline */}
      <section className="surface-card activity-section">
        <header className="card-header">
          <div>
            <h2>近期活动</h2>
            <p>来自本机真实同步与调度记录，连续相同状态已自动折叠。</p>
          </div>
          {appState?.preview.generatedAt ? (
            <span className="header-meta" title={formatAbsoluteTime(appState.preview.generatedAt)}>
              <Clock size={14} />
              上次检查：{formatRelativeTime(appState.preview.generatedAt)}
            </span>
          ) : null}
        </header>

        {foldedActivity.length ? (
          <ul className="activity-timeline">
            {foldedActivity.slice(0, 12).map((item) => (
              <li className={`activity-item status-${item.status}`} key={item.id}>
                <span className="activity-icon">{activityIcon(item.status)}</span>
                <div className="activity-body">
                  <div className="activity-title-row">
                    <strong>{item.title}</strong>
                    <StatusPill tone={activityTone(item.status)}>{translateSyncStatus(item.status)}</StatusPill>
                    {item.count > 1 ? <span className="fold-badge">×{item.count} 次</span> : null}
                    {item.dryRun ? <span className="fold-badge muted">模拟</span> : null}
                  </div>
                  {item.message ? <p>{item.message}</p> : null}
                  {(item.added || item.removed || item.needsConfirmation) ? (
                    <div className="activity-stats">
                      {item.added ? <span>新增 +{formatCount(item.added)}</span> : null}
                      {item.removed ? <span>移除 -{formatCount(item.removed)}</span> : null}
                      {item.needsConfirmation ? <span>待确认 {formatCount(item.needsConfirmation)}</span> : null}
                    </div>
                  ) : null}
                </div>
                <time
                  className="activity-time"
                  dateTime={item.latestTimestamp}
                  title={formatAbsoluteTime(item.latestTimestamp)}
                >
                  {formatRelativeTime(item.latestTimestamp)}
                </time>
              </li>
            ))}
          </ul>
        ) : (
          <div className="empty-state compact">
            <Sparkles size={22} />
            <strong>暂无活动记录</strong>
            <p>完成首次同步检查或启用自动同步后，真实执行记录会出现在这里。</p>
          </div>
        )}
      </section>
    </section>
  );
}

function QualitySummaryBar({
  summary,
  onOpenQuality,
}: {
  summary?: QualitySummary | null;
  onOpenQuality: () => void;
}) {
  if (!summary || summary.total <= 0) {
    return (
      <button className="quality-mini-empty" onClick={onOpenQuality} type="button">
        <Disc3 size={14} />
        <span>车机音质体检：点击查看 QQ 曲库规格分布</span>
      </button>
    );
  }

  const hqCount = highQualityCount(summary);
  const hqPercent = Math.round((hqCount / summary.total) * 100);
  const segments: Array<{ key: keyof typeof QUALITY_TIER_META; count: number }> = ([
    { key: 'atmos', count: summary.atmos },
    { key: 'hires', count: summary.hires },
    { key: 'master', count: summary.master },
    { key: 'galaxy', count: summary.galaxy },
    { key: 'lossless', count: summary.lossless },
    { key: 'hq', count: summary.hq },
    { key: 'standard', count: summary.standard },
    { key: 'unplayable', count: summary.unplayable },
  ] satisfies Array<{ key: keyof typeof QUALITY_TIER_META; count: number }>).filter((seg) => seg.count > 0);

  return (
    <button className="quality-mini-card" onClick={onOpenQuality} title="打开车机音质体检" type="button">
      <div className="quality-mini-head">
        <span>ET5T 高音质占比</span>
        <strong>{hqPercent}%</strong>
      </div>
      <div className="quality-bar-track" aria-hidden="true">
        {segments.map((seg) => (
          <i
            key={seg.key}
            style={{
              width: `${(seg.count / summary.total) * 100}%`,
              backgroundColor: QUALITY_TIER_META[seg.key].color,
            }}
          />
        ))}
      </div>
      <div className="quality-mini-legend">
        {summary.atmos > 0 ? <span style={{ color: QUALITY_TIER_META.atmos.color }}>杜比 {summary.atmos}</span> : null}
        {summary.hires > 0 ? <span style={{ color: QUALITY_TIER_META.hires.color }}>Hi-Res {summary.hires}</span> : null}
        {summary.master > 0 ? <span style={{ color: QUALITY_TIER_META.master.color }}>母带 {summary.master}</span> : null}
        {summary.galaxy > 0 ? <span style={{ color: QUALITY_TIER_META.galaxy.color }}>全景 {summary.galaxy}</span> : null}
        {summary.lossless > 0 ? <span style={{ color: QUALITY_TIER_META.lossless.color }}>无损 {summary.lossless}</span> : null}
        {summary.unplayable > 0 ? <span style={{ color: QUALITY_TIER_META.unplayable.color }}>灰歌 {summary.unplayable}</span> : null}
      </div>
    </button>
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

function platformStatusText(platform: PlatformSummary): string {
  const mode = connectionModeLabel(platform.connectionMode);
  if (platform.status === 'connected') return mode ? `${mode} · 在线` : '已连接';
  if (platform.status === 'expired') return '已失效';
  if (platform.status === 'needs_attention') return '待检查';
  return '未连接';
}

function activityIcon(status: string) {
  if (status === 'failed') return <XCircle size={17} />;
  if (status === 'attention' || status === 'warning') return <ShieldAlert size={17} />;
  if (status === 'running') return <RefreshCcw className="spin" size={17} />;
  if (status === 'skipped' || status === 'dry_run') return <Clock size={17} />;
  return <CheckCircle2 size={17} />;
}

function activityTone(status: string): 'success' | 'warning' | 'danger' | 'accent' | 'neutral' {
  if (status === 'failed') return 'danger';
  if (status === 'attention' || status === 'warning') return 'warning';
  if (status === 'running') return 'accent';
  if (status === 'completed') return 'success';
  return 'neutral';
}
