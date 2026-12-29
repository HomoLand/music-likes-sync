import {
  Bot,
  Check,
  Headphones,
  LoaderCircle,
  Pause,
  Play,
  RotateCcw,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

import { explainTrackMatch, resolveSyncTrackMedia } from '../api/client';
import type {
  AdditionDecisionAction,
  AiExplainResult,
  IdentityDecisionAction,
  PlatformKey,
  PreviewTrackItem,
  TrackMediaResult,
  TrackMediaRole,
  TrackSummary,
} from '../api/types';
import { AlbumArtwork, EvidenceChip, PlatformArtwork, QualityBadge, StatusPill } from './MusicVisuals';
import {
  directionLabel,
  errorMessage,
  evidenceTone,
  formatDurationMs,
  platformLabel,
  translateCode,
  translateEvidence,
} from '../utils/format';

export interface AuditionPlaybackState {
  key: string;
  title: string;
  artist: string;
  artworkUrl?: string;
  platform: PlatformKey;
  playing: boolean;
  elapsedSeconds: number;
  limitSeconds: number;
}

interface VersionAuditionPanelProps {
  item: PreviewTrackItem | null;
  previewId: string;
  aiConfigured: boolean;
  syncBusy: boolean;
  onApplyAdditionDecision: (operationId: string, action: AdditionDecisionAction, alternativeIndex?: number) => void;
  onApplyIdentityDecision: (operationId: string, action: IdentityDecisionAction) => void;
  onResolveAdditions: (operationIds: string[], refresh?: boolean) => void;
  onAuditionPlaybackChange: (state: AuditionPlaybackState | null) => void;
  onCloseMobile?: () => void;
}

interface AuditionVersion {
  key: string;
  role: TrackMediaRole;
  alternativeIndex?: number;
  label: string;
  platform: PlatformKey;
  track: TrackSummary;
  selected: boolean;
  canSelect: boolean;
  canDecideIdentity: boolean;
}

export function VersionAuditionPanel({
  item,
  previewId,
  aiConfigured,
  syncBusy,
  onApplyAdditionDecision,
  onApplyIdentityDecision,
  onResolveAdditions,
  onAuditionPlaybackChange,
  onCloseMobile,
}: VersionAuditionPanelProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const activeOffsetRef = useRef(0);
  const activeLimitRef = useRef(30);
  const activeAlignedRef = useRef(false);
  const activeRoleRef = useRef<TrackMediaRole>('source');
  const activeVersionRef = useRef<AuditionVersion | null>(null);
  const activeMediaRef = useRef<TrackMediaResult | null>(null);
  const segmentStartSourceRef = useRef(0);
  const lastPublishedSecRef = useRef(-1);

  const [mediaByKey, setMediaByKey] = useState<Record<string, TrackMediaResult>>({});
  const [loadingKeys, setLoadingKeys] = useState<Record<string, boolean>>({});
  const [mediaErrors, setMediaErrors] = useState<Record<string, string>>({});
  const [playingKey, setPlayingKey] = useState('');
  const [progress, setProgress] = useState(0);

  const [explainBusy, setExplainBusy] = useState(false);
  const [explainError, setExplainError] = useState('');
  const [explainResult, setExplainResult] = useState<AiExplainResult | null>(null);

  const versions = useMemo(() => (item ? buildVersions(item) : []), [item]);

  // Reset playback and local cache cleanly whenever switching tracks (NO automatic /api/sync/media calls!)
  useEffect(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.removeAttribute('src');
    }
    setMediaByKey({});
    setLoadingKeys({});
    setMediaErrors({});
    setPlayingKey('');
    setProgress(0);
    setExplainResult(null);
    setExplainError('');
    activeOffsetRef.current = 0;
    activeLimitRef.current = 30;
    activeAlignedRef.current = false;
    activeRoleRef.current = 'source';
    activeVersionRef.current = null;
    activeMediaRef.current = null;
    segmentStartSourceRef.current = 0;
    lastPublishedSecRef.current = -1;
    onAuditionPlaybackChange(null);
  }, [item?.id, previewId, onAuditionPlaybackChange]);

  useEffect(() => () => {
    audioRef.current?.pause();
    onAuditionPlaybackChange(null);
  }, [onAuditionPlaybackChange]);

  if (!item) {
    return (
      <aside className="audition-inspector empty" data-testid="react-version-audition">
        <Headphones size={28} />
        <h2>版本详情与试听</h2>
        <p>从左侧选择一首歌曲，即可对比 Apple Music 与 QQ 音乐各个音质版本，并使用 Chromaprint 30 秒对齐试听。</p>
      </aside>
    );
  }

  function publishPlayback(
    version: AuditionVersion,
    result: TrackMediaResult,
    playing: boolean,
    elapsedSeconds: number,
  ) {
    onAuditionPlaybackChange({
      key: version.key,
      title: version.track.title || '未命名歌曲',
      artist: version.track.artist || '未知歌手',
      artworkUrl: result.media.artworkUrl || version.track.artworkUrl,
      platform: version.platform,
      playing,
      elapsedSeconds,
      limitSeconds: result.media.maxPreviewSeconds || activeLimitRef.current || 30,
    });
  }

  async function ensureMedia(version: AuditionVersion, alignWithSource: boolean): Promise<TrackMediaResult | null> {
    if (!item || !previewId) {
      setMediaErrors((prev) => ({ ...prev, [version.key]: '当前预览缺少 ID，请先重新检查差异。' }));
      return null;
    }
    const existing = mediaByKey[version.key];
    if (existing && (!alignWithSource || version.role === 'source' || existing.media.alignment)) {
      return existing;
    }
    setLoadingKeys((prev) => ({ ...prev, [version.key]: true }));
    setMediaErrors((prev) => ({ ...prev, [version.key]: '' }));
    try {
      const result = await resolveSyncTrackMedia({
        previewId,
        operationId: item.id,
        role: version.role,
        alternativeIndex: version.alternativeIndex,
        alignWithSource,
      });
      setMediaByKey((prev) => ({ ...prev, [version.key]: result }));
      return result;
    } catch (err) {
      setMediaErrors((prev) => ({ ...prev, [version.key]: errorMessage(err) }));
      return null;
    } finally {
      setLoadingKeys((prev) => {
        const next = { ...prev };
        delete next[version.key];
        return next;
      });
    }
  }

  async function handleTogglePlay(version: AuditionVersion) {
    const audio = audioRef.current;
    if (!audio) return;

    if (playingKey === version.key && !audio.paused) {
      audio.pause();
      setPlayingKey('');
      const currentMedia = activeMediaRef.current || mediaByKey[version.key];
      if (currentMedia) publishPlayback(version, currentMedia, false, progress);
      return;
    }

    const alignWithSource = version.role !== 'source';
    const result = await ensureMedia(version, alignWithSource);
    if (!result?.media.playable || !result.media.previewUrl) return;

    const alignment = result.media.alignment;
    const aligned = alignment?.status === 'aligned';
    const offset = aligned ? alignment.offsetFromSourceSeconds : 0;

    // Preserve exact aligned position when switching between source & target tracks
    const preservePosition = Boolean(
      playingKey && (
        (activeRoleRef.current === 'source' && aligned)
        || (activeAlignedRef.current && (version.role === 'source' || aligned))
      ),
    );
    const sourcePos = preservePosition
      ? Math.max(0, audio.currentTime - activeOffsetRef.current)
      : aligned ? alignment.sourceStartSeconds : 0;
    const startTime = Math.max(0, sourcePos + offset);

    audio.pause();
    audio.src = result.media.previewUrl;
    seekAudioSafely(audio, startTime);

    if (!preservePosition) segmentStartSourceRef.current = sourcePos;
    activeAlignedRef.current = aligned;
    activeOffsetRef.current = offset;
    activeLimitRef.current = preservePosition
      ? Math.min(activeLimitRef.current, result.media.maxPreviewSeconds || 30)
      : result.media.maxPreviewSeconds || 30;
    activeRoleRef.current = version.role;
    activeVersionRef.current = version;
    activeMediaRef.current = result;

    const initialElapsed = Math.max(0, sourcePos - segmentStartSourceRef.current);
    setProgress(initialElapsed);
    try {
      await audio.play();
      setPlayingKey(version.key);
      lastPublishedSecRef.current = Math.floor(initialElapsed);
      publishPlayback(version, result, true, initialElapsed);
    } catch {
      setPlayingKey('');
      setMediaErrors((prev) => ({ ...prev, [version.key]: '浏览器拦截了音频播放，请再点一次播放按钮。' }));
    }
  }

  function handleTimeUpdate() {
    const audio = audioRef.current;
    if (!audio || audio.paused || !activeVersionRef.current) return;
    const limit = activeLimitRef.current;
    const sourcePos = Math.max(0, (audio.currentTime || 0) - activeOffsetRef.current);
    const elapsed = Math.min(limit, Math.max(0, sourcePos - segmentStartSourceRef.current));
    setProgress(elapsed);
    const sec = Math.floor(elapsed);
    if (lastPublishedSecRef.current !== sec && activeMediaRef.current) {
      lastPublishedSecRef.current = sec;
      publishPlayback(activeVersionRef.current, activeMediaRef.current, true, elapsed);
    }
    if (elapsed >= limit) {
      audio.pause();
      seekAudioSafely(audio, segmentStartSourceRef.current + activeOffsetRef.current);
      setPlayingKey('');
      setProgress(0);
      if (activeMediaRef.current) {
        publishPlayback(activeVersionRef.current, activeMediaRef.current, false, 0);
      }
    }
  }

  async function handleExplain() {
    if (!item || !previewId || explainBusy) return;
    setExplainBusy(true);
    setExplainError('');
    try {
      const result = await explainTrackMatch({ previewId, operationId: item.id });
      setExplainResult(result);
    } catch (err) {
      setExplainError(errorMessage(err));
    } finally {
      setExplainBusy(false);
    }
  }

  const evidenceList = buildCleanEvidenceList(item);
  const sourcePlatform: PlatformKey = item.sourcePlatforms[0] || 'apple';
  const targetPlatform: PlatformKey = item.targetPlatforms[0] || (sourcePlatform === 'apple' ? 'qq' : 'apple');
  const targetLabel = platformLabel(targetPlatform);
  const sourceLabel = platformLabel(sourcePlatform);
  const canSearchMissing = item.action === 'add' && !item.candidateTarget && !item.resolvedTarget && !item.alternatives.length;

  return (
    <aside className="audition-inspector" data-testid="react-version-audition">
      <header className="inspector-head">
        <h2>版本详情与试听</h2>
        {onCloseMobile ? (
          <button aria-label="收起详情" className="icon-button mobile-only" onClick={onCloseMobile} type="button">
            <X size={16} />
          </button>
        ) : null}
      </header>

      <div className="inspector-track-hero">
        <AlbumArtwork size="lg" src={item.artworkUrl || item.sourceTrack?.artworkUrl} title={item.title} />
        <div className="inspector-track-info">
          <strong>{item.title}</strong>
          <span>{item.artist}</span>
          {item.album ? <small>{item.album}</small> : null}
          <div className="inspector-badges">
            <span className={`direction-badge ${targetPlatform === 'apple' ? 'to-apple' : 'to-qq'}`}>
              {directionLabel(targetPlatform)}
            </span>
            {typeof item.score === 'number' ? (
              <StatusPill tone={item.score >= 0.88 ? 'success' : item.score >= 0.72 ? 'warning' : 'danger'}>
                匹配度 {Math.round(item.score * 100)}%
              </StatusPill>
            ) : null}
            {item.blockedReason ? (
              <StatusPill tone="warning">{translateCode(item.blockedReason)}</StatusPill>
            ) : null}
          </div>
        </div>
      </div>

      {/* Missing candidate prompt */}
      {canSearchMissing ? (
        <div className="inspector-callout">
          <strong>暂未命中 {targetLabel} 候选</strong>
          <p>
            {targetPlatform === 'qq'
              ? '可点击重新检索 QQ 音乐曲库，优先筛选无损 / 杜比 / 母带官方版本。'
              : '可点击重新检索 Apple Music 目录，寻找匹配的正式录音版本。'}
          </p>
          <button
            className="secondary-button"
            disabled={syncBusy}
            onClick={() => onResolveAdditions([item.id], item.status === 'not_found')}
            type="button"
          >
            <Search size={14} />
            {item.status === 'not_found' ? '重新搜索候选' : '查找候选'}
          </button>
        </div>
      ) : null}

      {/* Audition versions list */}
      <section className="audition-section">
        <div className="audition-section-head">
          <span><Headphones size={14} />30 秒对齐试听</span>
          <small>点击播放时才加载音频</small>
        </div>

        <div className="audition-list">
          {versions.map((version) => {
            const resolved = mediaByKey[version.key];
            const isLoading = Boolean(loadingKeys[version.key]);
            const isUnavailable = Boolean(resolved && !resolved.media.playable);
            const issue = mediaErrors[version.key] || (resolved && !resolved.media.playable ? resolved.media.reason : '');
            const alignment = resolved?.media.alignment;
            const isPlaying = playingKey === version.key;
            const duration = formatDurationMs(version.track.durationMs);
            return (
              <div
                className={`audition-card ${isPlaying ? 'playing' : ''} ${version.selected ? 'selected' : ''}`}
                key={version.key}
              >
                <div className="audition-card-top">
                  <div className="audition-label-group">
                    <PlatformArtwork platform={version.platform} size="sm" />
                    <span className="audition-label">{version.label}</span>
                    {version.platform === 'qq' ? <QualityBadge track={version.track} /> : null}
                  </div>
                  <button
                    aria-label={isPlaying ? `暂停 ${version.track.title}` : `试听 ${version.track.title}`}
                    className="play-circle-btn"
                    disabled={isLoading || isUnavailable}
                    onClick={() => void handleTogglePlay(version)}
                    title={issue || (isPlaying ? '暂停' : '试听 30 秒片段')}
                    type="button"
                  >
                    {isLoading ? <LoaderCircle className="spin" size={15} /> : isPlaying ? <Pause size={15} /> : <Play size={15} fill="currentColor" />}
                  </button>
                </div>

                <div className="audition-card-meta">
                  <strong>{version.track.title}</strong>
                  <span>{[version.track.artist, version.track.album, duration].filter(Boolean).join(' · ')}</span>
                  {alignment?.status === 'aligned' ? (
                    <small className="align-ok">Chromaprint 已对齐 · 置信度 {Math.round((alignment.confidence || 0) * 100)}%</small>
                  ) : alignment?.status === 'not_aligned' ? (
                    <small className="align-warn">未能自动对齐，将从片段开头播放</small>
                  ) : null}
                  {issue ? <small className="align-err">{issue}</small> : null}
                </div>

                {isPlaying ? (
                  <div className="audition-progress-track">
                    <i style={{ width: `${Math.min(100, (progress / (resolved?.media.maxPreviewSeconds || 30)) * 100)}%` }} />
                  </div>
                ) : null}

                {version.canSelect ? (
                  <div className="audition-card-actions">
                    <button
                      className={version.selected ? 'mini-btn active' : 'mini-btn'}
                      disabled={syncBusy || version.selected}
                      onClick={() => {
                        if (version.role === 'alternative' && typeof version.alternativeIndex === 'number') {
                          onApplyAdditionDecision(item.id, 'select_alternative', version.alternativeIndex);
                        } else {
                          onApplyAdditionDecision(item.id, 'accept_candidate');
                        }
                      }}
                      type="button"
                    >
                      <Check size={13} />
                      {version.selected ? '当前已选' : '选此版本'}
                    </button>
                  </div>
                ) : null}

                {version.canDecideIdentity ? (
                  <div className="identity-decision-bar">
                    <button
                      className="mini-btn keep"
                      disabled={syncBusy}
                      onClick={() => onApplyIdentityDecision(item.id, 'keep')}
                      type="button"
                    >
                      <Check size={13} />
                      保留现有版本
                    </button>
                    <button
                      className="mini-btn replace"
                      disabled={syncBusy}
                      onClick={() => onApplyIdentityDecision(item.id, 'separate')}
                      type="button"
                    >
                      <RotateCcw size={13} />
                      替换为 {sourceLabel} 对应版
                    </button>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </section>

      {/* Chinese Evidence Checklist */}
      <section className="inspector-evidence">
        <h3>判断依据</h3>
        <div className="evidence-chip-wrap">
          {evidenceList.map((entry) => (
            <EvidenceChip key={entry.raw} tone={evidenceTone(entry.raw)}>
              {entry.label}
            </EvidenceChip>
          ))}
        </div>
      </section>

      {/* AI Review / Explain */}
      <section className="inspector-ai-box">
        <div className="inspector-ai-head">
          <span><Bot size={15} />AI 辅助解释</span>
          <button
            className="mini-btn"
            disabled={explainBusy || !aiConfigured}
            onClick={() => void handleExplain()}
            title={aiConfigured ? '请求 AI 解释两首曲目的匹配差异' : '请先在「自动化与设置」中配置 AI 模型'}
            type="button"
          >
            {explainBusy ? <LoaderCircle className="spin" size={13} /> : <Sparkles size={13} />}
            {explainBusy ? '分析中...' : 'AI 解释这首歌'}
          </button>
        </div>

        {explainResult ? (
          <div className="inspector-ai-result">
            <p>{explainResult.explanation}</p>
            <div className="ai-meta-row">
              {explainResult.recommendation ? <StatusPill tone="info">{explainResult.recommendation}</StatusPill> : null}
              {typeof explainResult.confidence === 'number' ? (
                <small>把握 {Math.round(explainResult.confidence <= 1 ? explainResult.confidence * 100 : explainResult.confidence)}%</small>
              ) : null}
            </div>
          </div>
        ) : item.aiReview ? (
          <div className="inspector-ai-result">
            <p>{item.aiReview.reason || `AI 判断为「${translateCode(item.aiReview.relation)}」。`}</p>
            <div className="ai-meta-row">
              <StatusPill tone="info">{translateCode(item.aiReview.recommendedAction)}</StatusPill>
              <small>置信度 {Math.round((item.aiReview.confidence || 0) * 100)}%</small>
            </div>
          </div>
        ) : (
          <p className="ai-placeholder">
            {aiConfigured
              ? '点击右上角按钮，让已配置的 AI 模型根据元数据和时长差异给出中文分析。'
              : '尚未配置 AI 模型，可在「自动化与设置」中填写 OpenAI-Compatible 接口。'}
          </p>
        )}
        {explainError ? <p className="inline-feedback error compact">{explainError}</p> : null}
      </section>

      <audio
        aria-hidden="true"
        className="audition-audio-el"
        onEnded={() => {
          setPlayingKey('');
          setProgress(0);
          if (activeVersionRef.current && activeMediaRef.current) {
            publishPlayback(activeVersionRef.current, activeMediaRef.current, false, 0);
          }
        }}
        onTimeUpdate={handleTimeUpdate}
        preload="none"
        ref={audioRef}
      />
    </aside>
  );
}

function buildVersions(item: PreviewTrackItem): AuditionVersion[] {
  const list: AuditionVersion[] = [];
  const sourcePlatform: PlatformKey = item.sourcePlatforms[0] || 'apple';
  const targetPlatform: PlatformKey = item.targetPlatforms[0] || (sourcePlatform === 'apple' ? 'qq' : 'apple');
  const sourceName = platformLabel(sourcePlatform);
  const targetName = platformLabel(targetPlatform);

  if (item.sourceTrack) {
    list.push({
      key: `${item.id}:source`,
      role: 'source',
      label: `${sourceName} 源曲`,
      platform: sourcePlatform,
      track: item.sourceTrack,
      selected: false,
      canSelect: false,
      canDecideIdentity: false,
    });
  }

  const primaryTarget = item.resolvedTarget || item.candidateTarget || item.targetTrack;
  const primaryRole: TrackMediaRole = item.resolvedTarget
    ? 'resolved'
    : item.candidateTarget
      ? 'candidate'
      : 'target';

  if (primaryTarget) {
    const accepted = item.addDecision?.action === 'accept_candidate' || primaryRole === 'resolved';
    list.push({
      key: `${item.id}:${primaryRole}`,
      role: primaryRole,
      label: primaryRole === 'target' ? `${targetName} 现有版本` : `${targetName} 首选候选`,
      platform: targetPlatform,
      track: primaryTarget,
      selected: accepted,
      canSelect: item.action === 'add' && primaryRole === 'candidate',
      canDecideIdentity: item.action === 'review' && !item.identityDecision,
    });
  }

  item.alternatives.forEach((alt, idx) => {
    const selected = item.addDecision?.action === 'select_alternative'
      && item.addDecision.alternativeIndex === idx;
    list.push({
      key: `${item.id}:alt:${idx}`,
      role: 'alternative',
      alternativeIndex: idx,
      label: `${targetName} 备选版本 ${idx + 1}`,
      platform: targetPlatform,
      track: alt,
      selected,
      canSelect: item.action === 'add',
      canDecideIdentity: false,
    });
  });

  return list;
}

function buildCleanEvidenceList(item: PreviewTrackItem): Array<{ raw: string; label: string }> {
  const rawList = [
    ...(item.blockedReason ? [item.blockedReason] : []),
    ...(item.reason ? [item.reason] : []),
    ...item.evidence,
  ];
  const seen = new Set<string>();
  const result: Array<{ raw: string; label: string }> = [];
  for (const raw of rawList) {
    const label = translateEvidence(raw);
    if (!label || seen.has(label)) continue;
    seen.add(label);
    result.push({ raw, label });
  }
  return result.length ? result : [{ raw: 'local_summary', label: '本地元数据比对' }];
}

function seekAudioSafely(audio: HTMLAudioElement, seconds: number) {
  const target = Math.max(0, seconds);
  try {
    audio.currentTime = target;
  } catch {
    audio.addEventListener('loadedmetadata', () => {
      audio.currentTime = target;
    }, { once: true });
  }
}
