import { ArrowRight, Disc3, LoaderCircle, RefreshCcw, ShieldAlert, Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';

import { fetchQualityAudit, scanQualityUpgrades } from '../api/client';
import type { QualityAuditResult, QualityAuditTrack, QualityTier } from '../api/types';
import { AlbumArtwork, QualityBadge, StatusPill } from './MusicVisuals';
import {
  errorMessage,
  formatAbsoluteTime,
  formatCount,
  formatDurationMs,
  formatRelativeTime,
  highQualityCount,
  QUALITY_TIER_META,
} from '../utils/format';

interface QualityAuditViewProps {
  onAuditSummaryLoaded?: (alertCount: number) => void;
  onProgressStart?: () => void;
}

const TIER_ORDER: QualityTier[] = [
  'atmos',
  'hires',
  'master',
  'galaxy',
  'lossless',
  'hq',
  'standard',
  'unplayable',
  'unknown',
];

export function QualityAuditView({ onAuditSummaryLoaded, onProgressStart }: QualityAuditViewProps) {
  const [audit, setAudit] = useState<QualityAuditResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [filter, setFilter] = useState<'all' | 'unplayable' | 'upgradable'>('all');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    void loadAudit();
  }, []);

  async function loadAudit() {
    setLoading(true);
    setError('');
    try {
      const result = await fetchQualityAudit();
      setAudit(result);
      onAuditSummaryLoaded?.(result.unplayable.length + result.upgradable.length);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }

  async function handleScanUpgrades() {
    setScanning(true);
    setError('');
    setMessage('');
    onProgressStart?.();
    try {
      const result = await scanQualityUpgrades(20);
      setAudit(result.audit);
      onAuditSummaryLoaded?.(result.audit.unplayable.length + result.audit.upgradable.length);
      setMessage(
        result.message
        || `已扫描 ${formatCount(result.scanned)} 首非无损曲目，发现 ${formatCount(result.upgradesFound)} 个更高音质官方版本。`,
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setScanning(false);
    }
  }

  if (loading && !audit) {
    return (
      <div className="quality-audit-loading">
        <LoaderCircle className="spin" size={22} />
        <span>正在读取 QQ 音乐「我喜欢」音质分布...</span>
      </div>
    );
  }

  const summary = audit?.summary;
  const total = summary?.total || 0;
  const hqCount = highQualityCount(summary);
  const hqPct = total > 0 ? Math.round((hqCount / total) * 100) : 0;
  const unplayable = audit?.unplayable || [];
  const upgradable = audit?.upgradable || [];
  const showUnplayable = filter === 'all' || filter === 'unplayable';
  const showUpgradable = filter === 'all' || filter === 'upgradable';

  return (
    <div className="quality-audit-view" data-testid="react-quality-audit">
      {/* Distribution summary card */}
      <section className="surface-card quality-summary-card">
        <div className="quality-summary-head">
          <div>
            <h2>ET5T 车机音质体检 · {audit?.playlistName || '我喜欢'}</h2>
            <p>
              共分析 {formatCount(total)} 首曲目，高音质（无损及以上）占比 <strong>{hqPct}%</strong>。
              本视图为只读体检，不会自动修改你的 QQ 歌单。
            </p>
          </div>
          <div className="quality-summary-actions">
            <button className="ghost-button" disabled={loading || scanning} onClick={() => void loadAudit()} type="button">
              <RefreshCcw size={15} />
              刷新
            </button>
            <button
              className="primary-button"
              data-testid="react-quality-scan"
              disabled={scanning || loading || total === 0}
              onClick={() => void handleScanUpgrades()}
              type="button"
            >
              {scanning ? <LoaderCircle className="spin" size={15} /> : <Sparkles size={15} />}
              {scanning ? '正在扫描...' : '扫描更高音质官方版'}
            </button>
          </div>
        </div>

        {total > 0 ? (
          <>
            <div className="quality-dist-bar">
              {TIER_ORDER.map((tier) => {
                const count = summary?.[tier] || 0;
                if (!count) return null;
                return (
                  <i
                    key={tier}
                    style={{
                      width: `${(count / total) * 100}%`,
                      backgroundColor: QUALITY_TIER_META[tier].color,
                    }}
                    title={`${QUALITY_TIER_META[tier].label}：${count} 首（${Math.round((count / total) * 100)}%）`}
                  />
                );
              })}
            </div>
            <div className="quality-dist-legend">
              {TIER_ORDER.map((tier) => {
                const count = summary?.[tier] || 0;
                const meta = QUALITY_TIER_META[tier];
                return (
                  <div className="legend-item" key={tier}>
                    <span className="legend-dot" style={{ backgroundColor: meta.color }} />
                    <span>{meta.label}</span>
                    <strong>{formatCount(count)}</strong>
                  </div>
                );
              })}
            </div>
          </>
        ) : (
          <div className="empty-state compact">
            <Disc3 size={22} />
            <strong>暂无可分析的 QQ 曲库数据</strong>
            <p>请先在「平台连接」完成 QQ 音乐登录并刷新曲库快照。</p>
          </div>
        )}

        {audit?.scannedAt ? (
          <p className="quality-scan-time" title={formatAbsoluteTime(audit.scannedAt)}>
            上次高音质扫描：{formatRelativeTime(audit.scannedAt)}
          </p>
        ) : null}
        {error ? <p className="inline-feedback error" role="alert">{error}</p> : null}
        {!error && message ? <p className="inline-feedback success" role="status">{message}</p> : null}
      </section>

      {/* Sub-filter pills */}
      <div className="quality-filter-row">
        <button
          className={filter === 'all' ? 'filter-pill active' : 'filter-pill'}
          onClick={() => setFilter('all')}
          type="button"
        >
          全部问题 <strong>{formatCount(unplayable.length + upgradable.length)}</strong>
        </button>
        <button
          className={filter === 'unplayable' ? 'filter-pill active' : 'filter-pill'}
          onClick={() => setFilter('unplayable')}
          type="button"
        >
          无版权灰歌 <strong>{formatCount(unplayable.length)}</strong>
        </button>
        <button
          className={filter === 'upgradable' ? 'filter-pill active' : 'filter-pill'}
          onClick={() => setFilter('upgradable')}
          type="button"
        >
          非无损 / 可升级 <strong>{formatCount(upgradable.length)}</strong>
        </button>
      </div>

      <div className={filter === 'all' ? 'quality-two-col' : 'quality-one-col'}>
        {showUnplayable ? (
          <section className="surface-card quality-list-card">
            <header className="card-header compact">
              <div>
                <h3><ShieldAlert size={16} />无版权 / 灰歌</h3>
                <p>在 QQ 音乐暂不可播，建议在车机歌单中留意替代版本。</p>
              </div>
              <StatusPill tone={unplayable.length ? 'danger' : 'success'}>
                {unplayable.length ? `${formatCount(unplayable.length)} 首` : '无灰歌'}
              </StatusPill>
            </header>
            {unplayable.length ? (
              <ul className="quality-track-list">
                {unplayable.map((track) => (
                  <QualityTrackRow key={track.id} track={track} />
                ))}
              </ul>
            ) : (
              <div className="empty-state compact">
                <p>太棒了，当前曲库没有检测到无版权灰歌。</p>
              </div>
            )}
          </section>
        ) : null}

        {showUpgradable ? (
          <section className="surface-card quality-list-card">
            <header className="card-header compact">
              <div>
                <h3><Sparkles size={16} />非无损 / 低音质曲目</h3>
                <p>扫描 QQ 曲库同曲官方无损、杜比或母带版本，供参考升级。</p>
              </div>
              <StatusPill tone={upgradable.length ? 'gold' : 'success'}>
                {upgradable.length ? `${formatCount(upgradable.length)} 首` : '已全部达标'}
              </StatusPill>
            </header>
            {upgradable.length ? (
              <ul className="quality-track-list">
                {upgradable.map((track) => (
                  <QualityTrackRow key={track.id} track={track} />
                ))}
              </ul>
            ) : (
              <div className="empty-state compact">
                <p>暂无待升级的低音质曲目。</p>
              </div>
            )}
          </section>
        ) : null}
      </div>
    </div>
  );
}

function QualityTrackRow({ track }: { track: QualityAuditTrack }) {
  const upgrade = track.upgradeCandidate;
  return (
    <li className="quality-track-row">
      <AlbumArtwork size="sm" src={track.artworkUrl} title={track.title} />
      <div className="quality-track-main">
        <strong>{track.title}</strong>
        <span>
          {track.artist}
          {track.album ? ` · ${track.album}` : ''}
          {track.durationMs ? ` · ${formatDurationMs(track.durationMs)}` : ''}
        </span>
        {upgrade ? (
          <div className="quality-upgrade-diff">
            <QualityBadge labelOverride={track.qualityLabel} tier={track.playable ? track.qualityTier : 'unplayable'} />
            <ArrowRight size={13} />
            <QualityBadge labelOverride={upgrade.qualityLabel} tier={upgrade.qualityTier} />
            <small>{upgrade.album || upgrade.title}</small>
          </div>
        ) : null}
      </div>
      {!upgrade ? (
        <QualityBadge labelOverride={track.qualityLabel} tier={track.playable ? track.qualityTier : 'unplayable'} />
      ) : null}
    </li>
  );
}
