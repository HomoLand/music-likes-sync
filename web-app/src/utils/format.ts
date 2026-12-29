import type { ActivityEntry, PlatformKey, QualitySummary, QualityTier, TrackSummary } from '../api/types';

export interface QualityTierMeta {
  tier: QualityTier;
  label: string;
  shortLabel: string;
  color: string;
  bg: string;
  border: string;
  rank: number;
}

export const QUALITY_TIER_META: Record<QualityTier, QualityTierMeta> = {
  atmos: {
    tier: 'atmos',
    label: '杜比全景声',
    shortLabel: '杜比全景声',
    color: '#6d28d9',
    bg: '#f5f3ff',
    border: '#ddd6fe',
    rank: 7,
  },
  hires: {
    tier: 'hires',
    label: 'Hi-Res',
    shortLabel: 'Hi-Res',
    color: '#4338ca',
    bg: '#eef2ff',
    border: '#c7d2fe',
    rank: 6,
  },
  master: {
    tier: 'master',
    label: '臻品母带',
    shortLabel: '臻品母带',
    color: '#b45309',
    bg: '#fffbeb',
    border: '#fde68a',
    rank: 5,
  },
  galaxy: {
    tier: 'galaxy',
    label: '臻品全景声',
    shortLabel: '臻品全景声',
    color: '#0369a1',
    bg: '#f0f9ff',
    border: '#bae6fd',
    rank: 4,
  },
  lossless: {
    tier: 'lossless',
    label: '无损 SQ',
    shortLabel: '无损',
    color: '#15803d',
    bg: '#f0fdf4',
    border: '#bbf7d0',
    rank: 3,
  },
  hq: {
    tier: 'hq',
    label: 'HQ 高品质',
    shortLabel: 'HQ',
    color: '#475569',
    bg: '#f1f5f9',
    border: '#cbd5e1',
    rank: 2,
  },
  standard: {
    tier: 'standard',
    label: '标准音质',
    shortLabel: '标准',
    color: '#64748b',
    bg: '#f8fafc',
    border: '#e2e8f0',
    rank: 1,
  },
  unplayable: {
    tier: 'unplayable',
    label: '无版权',
    shortLabel: '无版权',
    color: '#be123c',
    bg: '#fff1f2',
    border: '#fecdd3',
    rank: 0,
  },
  unknown: {
    tier: 'unknown',
    label: '规格待检测',
    shortLabel: '待检测',
    color: '#71717a',
    bg: '#f4f4f5',
    border: '#e4e4e7',
    rank: 0,
  },
};

export function inferTrackQualityTier(track?: TrackSummary | null): QualityTier {
  if (!track) return 'unknown';
  if (track.playable === false) return 'unplayable';
  if (track.qualityTier && track.qualityTier in QUALITY_TIER_META) return track.qualityTier;
  if (track.hasAtmos) return 'atmos';
  if (track.hasHiRes) return 'hires';
  if (track.hasMaster) return 'master';
  if (track.hasGalaxy) return 'galaxy';
  if (track.hasLossless) return 'lossless';
  const label = (track.qualityLabel || '').toLowerCase();
  if (label.includes('dolby') || label.includes('atmos') || label.includes('杜比')) return 'atmos';
  if (label.includes('hi-res') || label.includes('hires')) return 'hires';
  if (label.includes('master') || label.includes('母带')) return 'master';
  if (label.includes('galaxy') || label.includes('全景')) return 'galaxy';
  if (label.includes('flac') || label.includes('lossless') || label.includes('sq') || label.includes('无损')) return 'lossless';
  if (label.includes('hq') || label.includes('320')) return 'hq';
  if (label.includes('128') || label.includes('standard') || label.includes('标准')) return 'standard';
  if (label.includes('unplay') || label.includes('灰') || label.includes('无版权')) return 'unplayable';
  return 'unknown';
}

export function highQualityCount(summary?: QualitySummary | null): number {
  if (!summary) return 0;
  return summary.atmos + summary.hires + summary.master + summary.galaxy + summary.lossless;
}

export function formatCount(value?: number | null): string {
  return new Intl.NumberFormat('zh-CN').format(Number(value || 0));
}

export function formatRelativeTime(value?: string): string {
  if (!value) return '暂无记录';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '暂无记录';
  const diffMs = Date.now() - date.getTime();
  const absSec = Math.floor(Math.abs(diffMs) / 1000);
  const future = diffMs < 0;
  if (absSec < 45) return future ? '即将执行' : '刚刚';
  const minutes = Math.floor(absSec / 60);
  if (minutes < 60) return future ? `${minutes} 分钟后` : `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return future ? `${hours} 小时后` : `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 30) return future ? `${days} 天后` : `${days} 天前`;
  return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit' }).format(date);
}

export function formatAbsoluteTime(value?: string): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date);
}

export function formatCountdown(targetIso?: string): string {
  if (!targetIso) return '';
  const target = new Date(targetIso).getTime();
  if (Number.isNaN(target)) return '';
  const diffSec = Math.round((target - Date.now()) / 1000);
  if (diffSec <= 0) return '即将触发';
  if (diffSec < 60) return `${diffSec} 秒后`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} 分钟后`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hours} 小时 ${remMins} 分钟后` : `${hours} 小时后`;
}

export function formatDurationMs(durationMs?: number | null): string {
  if (!durationMs || durationMs < 0) return '';
  const totalSec = Math.round(durationMs / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatIntervalLabel(minutes?: number): string {
  const value = Number(minutes || 60);
  if (value < 60) return `每 ${value} 分钟`;
  if (value === 60) return '每小时';
  if (value === 1440) return '每天';
  return `每 ${Math.round(value / 60)} 小时`;
}

export function platformLabel(platform: PlatformKey | string): string {
  if (platform === 'apple') return 'Apple Music';
  if (platform === 'qq') return 'QQ 音乐';
  return platform || '未知平台';
}

export function directionLabel(targetPlatform?: PlatformKey | string): string {
  if (targetPlatform === 'apple') return 'QQ → Apple';
  return 'Apple → QQ';
}

export function syncModeLabel(mode?: string): string {
  return mode === 'canonical_mirror' ? '单向镜像 · Apple → QQ' : '双向红心 · 只增不删';
}

export function connectionModeLabel(mode?: string): string {
  const map: Record<string, string> = {
    musickit_http: 'MusicKit 在线',
    http_token: 'MusicKit 在线',
    token: 'MusicKit 在线',
    cookie: 'Cookie 会话',
    qr: '扫码会话',
    import: '文件导入',
  };
  return mode ? (map[mode] || mode) : '';
}

const CODE_LABELS: Record<string, string> = {
  // Match / block reasons
  manual_separate_add: '待确认独立添加',
  target_unplayable: 'QQ 无版权 / 灰歌',
  unplayable: 'QQ 无版权 / 灰歌',
  version_cue_conflict: '版本存在差异',
  version_conflict: '版本存在差异',
  candidate_target_conflict: '目标歌曲已被另一首占用',
  possible_duplicate_target: '目标平台存在重复版本',
  duplicate_target_match: '存在多个相似候选',
  source_uncertain_match: '来源匹配置信度偏低',
  target_uncertain_orphan: '目标曲目归属待确认',
  reverse_only_match: '仅反向命中候选',
  title_mismatch: '歌名存在差异',
  artist_mismatch: '歌手存在差异',
  duration_mismatch: '时长差异较大',
  album_mismatch: '专辑信息不同',
  live_version_mismatch: 'Live / 现场版差异',
  remix_version_mismatch: '混音版差异',
  cover_version_mismatch: '翻唱版差异',
  instrumental_mismatch: '伴奏版差异',
  low_confidence: '匹配把握偏低',
  missing_target: '暂未找到对应曲目',
  needs_resolution: '等待查找候选',
  not_found: '未找到对应歌曲',
  no_match: '未找到对应歌曲',
  credential_missing: '平台凭据未配置',
  credential_expired: '平台登录已失效',
  cookie_expired: 'QQ Cookie 已失效',
  token_expired: 'Apple Token 已失效',
  auto_skipped: '已按规则跳过',
  skipped_by_user: '你已选择跳过',
  tombstone_detected: '检测到取消红心信号',
  removed_from_source: 'Apple Music 已取消红心',
  exact_recording_fingerprint: '歌名、歌手、专辑与时长完全一致',
  isrc: 'ISRC 国际录音编码一致',
  isrc_match: 'ISRC 一致',
  musicbrainz: 'MusicBrainz 录音库佐证',
  title_exact: '歌名完全一致',
  artist_exact: '歌手完全一致',
  album_exact: '专辑一致',
  duration_close: '时长高度吻合',
  local_summary: '本地特征比对',
  quality_lossless: '无损音质版本',
  quality_atmos: '杜比全景声版本',
  quality_hires: 'Hi-Res 版本',
  quality_master: '臻品母带版本',
  quality_galaxy: '臻品全景声版本',
  quality_preferred: '已优先选择高音质版',
  // AI relation codes
  same_recording: '同一录音版本',
  same_song_different_version: '同曲不同版本',
  different_song: '不同歌曲',
  uncertain: '仍需人工判断',
  // AI actions
  add: '建议采用并添加',
  skip: '建议跳过',
  needs_human: '建议人工试听确认',
  keep: '建议保留现有版本',
  separate: '建议替换为对应版本',
  // Sync modes & guardrails
  union_convergence: '双向红心 · 只增不删',
  canonical_mirror: '单向镜像 · Apple → QQ',
  stale_preview: '同步预览已过期，请重新检查',
  preview_mismatch: '同步预览已更新，请重新核对',
  qr_expired: '二维码已过期，请重新获取',
  apple_token_missing: 'Apple Music Token 未配置',
  apple_write_failed: 'Apple Music 写入失败',
  // Sync statuses
  completed: '已完成',
  running: '执行中',
  attention: '待你处理',
  failed: '执行失败',
  skipped: '已跳过',
  disabled: '已暂停',
  never: '尚未运行',
  dry_run: '模拟检查',
  pending: '待处理',
  resolved: '已匹配',
  review: '待确认',
  accepted: '已采用',
  ready: '已就绪',
  queued: '排队中',
};

export function translateCode(raw?: string): string {
  if (!raw) return '';
  const text = String(raw).trim();
  if (!text) return '';
  if (CODE_LABELS[text]) return CODE_LABELS[text];
  const lower = text.toLowerCase();
  if (CODE_LABELS[lower]) return CODE_LABELS[lower];
  if (lower.startsWith('score:')) {
    const num = Number(text.slice(6));
    return Number.isFinite(num) ? `综合匹配 ${Math.round(num <= 1 ? num * 100 : num)}%` : '综合匹配分';
  }
  if (lower.startsWith('duration_diff:')) {
    return `时长差 ${text.slice(14)}`;
  }
  if (lower.includes('live') && lower.includes('conflict')) return '现场版与录音室版冲突';
  if (lower.includes('version')) return '版本存在差异';
  if (lower.includes('unplayable') || lower.includes('copyright')) return 'QQ 无版权 / 灰歌';
  if (lower.includes('conflict')) return '候选存在冲突';
  if (lower.includes('expired') || lower.includes('401')) return '登录凭据已失效';
  if (lower.includes('timeout')) return '请求超时';
  if (lower.includes('network')) return '网络异常';
  // Never leak raw snake_case English identifiers
  if (/^[a-z0-9_:-]+$/.test(text)) {
    return '待人工复核';
  }
  return text;
}

export function translateEvidence(entry: string): string {
  return translateCode(entry);
}

export function translateSyncStatus(status?: string): string {
  return translateCode(status) || '未知状态';
}

export function evidenceTone(entry: string): 'success' | 'warning' | 'danger' | 'neutral' {
  const text = entry.toLowerCase();
  if (text.includes('unplayable') || text.includes('灰') || text.includes('无版权') || text.includes('failed') || text.includes('expired')) {
    return 'danger';
  }
  if (
    text.includes('conflict')
    || text.includes('mismatch')
    || text.includes('uncertain')
    || text.includes('manual')
    || text.includes('differ')
    || text.includes('duplicate')
    || text.includes('删除')
    || text.includes('差异')
    || text.includes('待确认')
    || text.includes('占用')
  ) {
    return 'warning';
  }
  if (
    text.includes('isrc')
    || text.includes('exact')
    || text.includes('close')
    || text.includes('一致')
    || text.includes('吻合')
    || text.includes('quality_')
    || text.includes('musicbrainz')
  ) {
    return 'success';
  }
  return 'neutral';
}

export function scoreTone(score?: number | null): 'success' | 'warning' | 'danger' | 'neutral' {
  if (typeof score !== 'number' || Number.isNaN(score)) return 'neutral';
  if (score >= 0.88) return 'success';
  if (score >= 0.72) return 'warning';
  return 'danger';
}

export interface FoldedActivityEntry extends ActivityEntry {
  count: number;
  latestTimestamp: string;
}

export function foldActivities(entries: ActivityEntry[]): FoldedActivityEntry[] {
  const folded: FoldedActivityEntry[] = [];
  for (const entry of entries) {
    const prev = folded[folded.length - 1];
    if (
      prev
      && prev.type === entry.type
      && prev.status === entry.status
      && prev.title === entry.title
      && (prev.message || '') === (entry.message || '')
    ) {
      prev.count += 1;
    } else {
      folded.push({
        ...entry,
        count: 1,
        latestTimestamp: entry.timestamp,
      });
    }
  }
  return folded;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error || '操作失败，请稍后重试');
}
