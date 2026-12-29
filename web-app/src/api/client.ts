import type {
  ActivityEntry,
  AdditionDecisionAction,
  AdditionDecisionResult,
  AddResolutionSummary,
  AiExplainResult,
  AiProviderConfig,
  AiProviderTestResult,
  AppleTokenResult,
  AppStateSummary,
  AuthSessionState,
  AutoSyncRunSummary,
  AutoSyncStateResult,
  AutoSyncSummary,
  BarkSettings,
  BarkTestResult,
  ConnectionActionResult,
  ConnectionPollStatus,
  DeleteConfirmationResult,
  IdentityDecisionAction,
  IdentityDecisionResult,
  PlatformKey,
  PlatformStatus,
  PlatformSummary,
  PreviewBucketId,
  PreviewBucketSummary,
  PreviewTrackItem,
  QQHealthResult,
  QQPlaylistSummary,
  QQPlaylistsResult,
  QQQrCheckResult,
  QQQrSession,
  QualityAuditResult,
  QualityAuditTrack,
  QualityScanResult,
  QualitySummary,
  QualityTier,
  ReleaseCheckResult,
  ResolveAdditionsResult,
  ReviewAdditionsResult,
  SyncBackupCreateResult,
  SyncBackupRestoreResult,
  SyncBackupStateResult,
  SyncBackupSummary,
  SyncCheckResult,
  SyncExecutionResult,
  SyncModeId,
  SyncModeResult,
  SyncPreviewDetails,
  SyncProgressState,
  TombstoneAction,
  TrackMediaResult,
  TrackMediaRole,
  TrackSummary,
} from './types';
import { translateCode } from '../utils/format';

export class AuthRequiredError extends Error {
  readonly authRequired = true;

  constructor(message = '请输入访问口令解锁工作台') {
    super(message);
    this.name = 'AuthRequiredError';
  }
}

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code = '') {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = code;
  }
}

const PLATFORM_LABELS: Record<PlatformKey, string> = {
  apple: 'Apple Music',
  qq: 'QQ 音乐',
};

// ---------------- Auth Session ----------------

export async function fetchAuthSession(): Promise<AuthSessionState> {
  const response = await fetch('/api/auth/session', { cache: 'no-store' });
  const payload = await safeJson(response);
  const data = unwrapData(payload);
  return {
    authRequired: Boolean(data.authRequired ?? payload.authRequired ?? (response.status === 401)),
    authenticated: Boolean(data.authenticated ?? (response.ok && !data.authRequired)),
    authEnabled: Boolean(data.authEnabled ?? data.authRequired ?? payload.authRequired),
    message: stringValue(data.message || payload.message),
  };
}

export async function loginWithAccessToken(token: string): Promise<AuthSessionState> {
  const payload = await jsonRequest('/api/auth/session', 'POST', { token: token.trim() }, '访问口令验证失败');
  const data = unwrapData(payload);
  return {
    authRequired: false,
    authenticated: Boolean(data.authenticated ?? true),
    authEnabled: Boolean(data.authEnabled ?? true),
    message: stringValue(data.message || payload.message) || '已解锁工作台。',
  };
}

export async function logoutAccessSession(): Promise<void> {
  await fetch('/api/auth/session', { method: 'DELETE' }).catch(() => undefined);
}

// ---------------- App State & Progress ----------------

export async function fetchAppState(): Promise<AppStateSummary> {
  const response = await fetch('/api/app/state', { cache: 'no-store' });
  const payload = await safeJson(response);
  if (response.status === 401 && (payload.authRequired || unwrapData(payload).authRequired)) {
    throw new AuthRequiredError(stringValue(payload.message || payload.error) || '请输入访问口令解锁工作台');
  }
  if (!response.ok || payload.ok === false) {
    throw new Error(apiErrorMessage(payload, `读取服务状态失败（HTTP ${response.status}）`));
  }
  return normalizeAppState(unwrapData(payload));
}

export async function fetchSyncProgress(): Promise<SyncProgressState> {
  const response = await fetch('/api/sync/progress', { cache: 'no-store' });
  if (!response.ok) {
    return { active: false, title: '', phase: '', done: 0, total: 0 };
  }
  const payload = await safeJson(response);
  const data = unwrapData(payload);
  const raw = isRecord(data.progress) ? data.progress : data;
  const active = Boolean(raw.active ?? raw.running);
  const done = numberValue(raw.done ?? raw.completed ?? raw.currentStep);
  const total = numberValue(raw.total ?? raw.totalSteps);
  return {
    active,
    taskId: stringValue(raw.taskId || raw.id),
    title: stringValue(raw.title || raw.task || raw.label) || (active ? '正在执行任务' : ''),
    phase: translateCode(stringValue(raw.phase || raw.stage || raw.message)),
    done,
    total,
    current: stringValue(raw.current || raw.currentTrack || raw.detail),
    startedAt: stringValue(raw.startedAt),
    updatedAt: stringValue(raw.updatedAt),
    error: stringValue(raw.error),
  };
}

// ---------------- Apple Music Connections ----------------

export async function saveAppleToken(token: string): Promise<AppleTokenResult> {
  const payload = await jsonRequest('/api/apple/token', 'POST', { token: token.trim() }, '保存 Apple Token 失败');
  const data = unwrapData(payload);
  return {
    message: stringValue(payload.message || data.message) || 'Apple Music Token 已保存并验证。',
    configured: Boolean(data.configured ?? true),
    verified: Boolean(data.verified ?? data.ok ?? true),
    tracks: data.tracks !== undefined ? numberValue(data.tracks) : undefined,
    expiresAt: stringValue(data.expiresAt),
    source: stringValue(data.source),
  };
}

export async function clearAppleToken(): Promise<ConnectionActionResult> {
  const response = await fetch('/api/apple/token', { method: 'DELETE' });
  const payload = await readCheckedResponse(response, '清除 Apple Token 失败');
  return { message: stringValue(payload.message || unwrapData(payload).message) || '已清除本地 Apple Token。' };
}

export async function refreshAppleLibrary(): Promise<ConnectionActionResult & { tracks?: number }> {
  const payload = await jsonRequest('/api/apple/refresh', 'POST', {}, '刷新 Apple Music 红心失败');
  const data = unwrapData(payload);
  return {
    message: stringValue(payload.message || data.message) || 'Apple Music 红心已刷新。',
    tracks: data.tracks !== undefined ? numberValue(data.tracks) : undefined,
  };
}

export async function importAppleLibrary(input: {
  content: string;
  filename: string;
}): Promise<ConnectionActionResult> {
  const payload = await jsonRequest('/api/apple', 'POST', input, '导入 Apple Music 文件失败');
  return { message: stringValue(payload.message || unwrapData(payload).message) || 'Apple Music 曲库已导入。' };
}

// ---------------- QQ Music Connections ----------------

export async function startQQQrLogin(options: { force?: boolean } = {}): Promise<QQQrSession> {
  const payload = await jsonRequest('/api/qq/qr/start', 'POST', { force: Boolean(options.force) }, '生成 QQ 音乐二维码失败');
  const data = unwrapData(payload);
  const qr = isRecord(payload.qr) ? payload.qr : (isRecord(data.qr) ? data.qr : {});
  const images = isRecord(qr.images) ? qr.images : {};
  const status = normalizeConnectionPollStatus(payload.status ?? data.status, payload.message ?? data.message);
  return {
    key: stringValue(qr.key),
    images: {
      qq: imageDataValue(images.qq),
      wechat: imageDataValue(images.wechat),
    },
    expiresAt: stringValue(qr.expiresAt),
    message: stringValue(payload.message || data.message) || status.message,
    status,
  };
}

export async function checkQQQrLogin(key: string): Promise<QQQrCheckResult> {
  const payload = await jsonRequest('/api/qq/qr/check', 'POST', { key }, '检查 QQ 扫码状态失败');
  const data = unwrapData(payload);
  return {
    message: stringValue(payload.message || data.message) || '正在等待 QQ 音乐扫码确认。',
    status: normalizeConnectionPollStatus(payload.status ?? data.status, payload.message ?? data.message),
  };
}

export async function checkQQHealth(): Promise<QQHealthResult> {
  const payload = await jsonRequest('/api/qq/check-health', 'POST', {}, '检测 QQ 音乐健康度失败');
  const data = unwrapData(payload);
  const ok = Boolean(data.ok ?? data.healthy ?? payload.ok);
  return {
    ok,
    status: stringValue(data.status || (ok ? 'connected' : 'expired')),
    checkedAt: stringValue(data.checkedAt || data.updatedAt),
    accountLabel: stringValue(data.accountLabel || data.maskedUin || data.uin),
    playlistName: stringValue(data.playlistName),
    songCount: data.songCount !== undefined ? numberValue(data.songCount) : undefined,
    writable: typeof data.writable === 'boolean' ? data.writable : ok,
    message: stringValue(data.message || payload.message) || (ok ? 'QQ 音乐连接正常，读写就绪。' : 'QQ 音乐会话已失效，请重新扫码。'),
  };
}

export async function fetchQQPlaylists(): Promise<QQPlaylistsResult> {
  const response = await fetch('/api/qq/playlists', { cache: 'no-store' });
  const payload = await readCheckedResponse(response, '读取 QQ 音乐歌单失败');
  const data = unwrapData(payload);
  const list = Array.isArray(payload.playlists) ? payload.playlists : arrayValue(data.playlists);
  return {
    message: stringValue(payload.message || data.message) || 'QQ 音乐歌单已读取。',
    playlists: list.filter(isRecord).map(normalizeQQPlaylist),
  };
}

export async function saveQQCookie(cookie: string): Promise<ConnectionActionResult> {
  const payload = await jsonRequest('/api/cookies', 'POST', { qq: cookie.trim() }, '保存 QQ Cookie 失败');
  return { message: stringValue(payload.message || unwrapData(payload).message) || 'QQ Cookie 已保存。' };
}

export async function refreshQQSnapshot(): Promise<ConnectionActionResult> {
  const payload = await jsonRequest('/api/snapshot', 'POST', { qq: true, netease: false }, '刷新 QQ 曲库快照失败');
  return { message: stringValue(payload.message || unwrapData(payload).message) || 'QQ 音乐曲库已刷新。' };
}

// ---------------- Sync Mode, Check & Review ----------------

export async function saveSyncMode(mode: SyncModeId): Promise<SyncModeResult> {
  const payload = await jsonRequest('/api/sync/mode', 'POST', { mode }, '切换同步策略失败');
  const data = unwrapData(payload);
  const resolvedMode: SyncModeId = normalizeSyncModeId(
    isRecord(data.syncMode) ? data.syncMode.id : (data.mode ?? mode),
  );
  return {
    mode: resolvedMode,
    message: stringValue(payload.message || data.message) || '已切换同步策略，旧预览已重置。',
  };
}

export async function runSyncCheck(options: {
  policy?: SyncModeId;
  mode?: SyncModeId;
  targets?: PlatformKey[];
} = {}): Promise<SyncCheckResult> {
  const body: Record<string, unknown> = {
    deletionPolicy: 'ask',
    threshold: 0.82,
    reviewThreshold: 0.68,
  };
  if (options.policy) body.policy = options.policy;
  if (options.mode) body.mode = options.mode;
  if (options.targets?.length) body.targets = options.targets;
  const payload = await jsonRequest('/api/sync/check', 'POST', body, '生成同步预览失败');
  const data = unwrapData(payload);
  const buckets = bucketsFromCounts(data.counts);
  const mode = normalizeSyncModeId(data.mode ?? data.policy);
  return {
    previewId: stringValue(data.previewId),
    generatedAt: stringValue(data.generatedAt),
    mode,
    buckets,
    nextAction: nextActionForBuckets(buckets, '', mode),
  };
}

export async function fetchSyncPreview(options: {
  previewId?: string;
  bucket?: PreviewBucketId | 'all';
  target?: PlatformKey | '';
  limit?: number;
  cursor?: string | null;
} = {}): Promise<SyncPreviewDetails> {
  const params = new URLSearchParams({
    bucket: options.bucket || 'needs_confirmation',
    limit: String(options.limit || 30),
  });
  if (options.previewId) params.set('previewId', options.previewId);
  if (options.cursor) params.set('cursor', options.cursor);
  if (options.target === 'qq' || options.target === 'apple') params.set('target', options.target);
  const response = await fetch(`/api/sync/preview?${params}`, { cache: 'no-store' });
  const payload = await readCheckedResponse(response, '读取同步预览失败');
  return normalizePreviewDetails(unwrapData(payload), options.bucket || 'needs_confirmation');
}

export async function resolveSyncTrackMedia(input: {
  previewId: string;
  operationId: string;
  role: TrackMediaRole;
  alternativeIndex?: number;
  alignWithSource?: boolean;
}): Promise<TrackMediaResult> {
  const payload = await jsonRequest('/api/sync/media', 'POST', input, '获取试听音频失败');
  const data = unwrapData(payload);
  const media = isRecord(data.media) ? data.media : {};
  const alignment = isRecord(media.alignment) ? media.alignment : null;
  const track = normalizeTrackSummary(data.track);
  if (!track) throw new Error('平台未返回可试听的歌曲信息。');
  return {
    previewId: stringValue(data.previewId),
    operationId: stringValue(data.operationId),
    role: stringValue(data.role || input.role) as TrackMediaRole,
    alternativeIndex: data.alternativeIndex === null || data.alternativeIndex === undefined
      ? null
      : numberValue(data.alternativeIndex),
    track,
    media: {
      artworkUrl: stringValue(media.artworkUrl),
      previewUrl: stringValue(media.previewUrl),
      playable: Boolean(media.playable),
      reason: translateCode(stringValue(media.reason)),
      expiresAt: stringValue(media.expiresAt),
      maxPreviewSeconds: Math.min(30, Math.max(1, numberValue(media.maxPreviewSeconds) || 30)),
      alignment: alignment
        ? {
          status: stringValue(alignment.status) as 'aligned' | 'not_aligned' | 'unavailable',
          method: stringValue(alignment.method),
          confidence: alignment.confidence === null || alignment.confidence === undefined
            ? null
            : numberValue(alignment.confidence),
          offsetFromSourceSeconds: numberValue(alignment.offsetFromSourceSeconds),
          sourceStartSeconds: Math.max(0, numberValue(alignment.sourceStartSeconds)),
          targetStartSeconds: Math.max(0, numberValue(alignment.targetStartSeconds)),
          overlapSeconds: Math.max(0, numberValue(alignment.overlapSeconds)),
          maxPreviewSeconds: Math.min(30, Math.max(1, numberValue(alignment.maxPreviewSeconds) || 30)),
          reason: translateCode(stringValue(alignment.reason)),
        }
        : null,
    },
  };
}

export async function resolveAdditions(options: {
  bucket?: PreviewBucketId | 'all';
  operationIds?: string[];
  targets?: PlatformKey[];
  resolveLimit?: number;
  searchLimit?: number;
  previewLimit?: number;
  refresh?: boolean;
} = {}): Promise<ResolveAdditionsResult> {
  const body: Record<string, unknown> = {
    operationIds: options.operationIds,
    bucket: options.bucket || 'needs_confirmation',
    resolveLimit: options.resolveLimit || 50,
    searchLimit: options.searchLimit || 12,
    refresh: options.refresh === true,
    previewLimit: options.previewLimit || 30,
  };
  if (options.targets?.length) body.targets = options.targets;
  const payload = await jsonRequest('/api/sync/resolve-additions', 'POST', body, '查找目标平台候选失败');
  const data = unwrapData(payload);
  return {
    preview: normalizePreviewDetails(data, options.bucket || 'needs_confirmation'),
    addResolution: normalizeAddResolution(data.addResolution),
  };
}

export async function applyAdditionDecision(options: {
  previewId?: string;
  operationId: string;
  action: AdditionDecisionAction;
  alternativeIndex?: number;
}): Promise<AdditionDecisionResult> {
  const payload = await jsonRequest('/api/sync/addition-decision', 'POST', options, '保存决策失败');
  const data = unwrapData(payload);
  return {
    previewId: stringValue(data.previewId),
    generatedAt: stringValue(data.generatedAt),
    buckets: bucketsFromCounts(data.counts),
    requested: numberValue(data.requested),
    changed: numberValue(data.changed),
  };
}

export async function applyAdditionDecisionBatch(options: {
  previewId?: string;
  operationIds: string[];
  action: Exclude<AdditionDecisionAction, 'select_alternative'>;
}): Promise<AdditionDecisionResult> {
  const payload = await jsonRequest('/api/sync/addition-decisions', 'POST', options, '批量保存决策失败');
  const data = unwrapData(payload);
  return {
    previewId: stringValue(data.previewId),
    generatedAt: stringValue(data.generatedAt),
    buckets: bucketsFromCounts(data.counts),
    requested: numberValue(data.requested),
    changed: numberValue(data.changed),
  };
}

export async function applyIdentityDecision(options: {
  previewId?: string;
  operationId: string;
  action: IdentityDecisionAction;
  bucket?: PreviewBucketId | 'all';
  previewLimit?: number;
  note?: string;
}): Promise<IdentityDecisionResult> {
  const payload = await jsonRequest('/api/sync/identity-decision', 'POST', {
    previewId: options.previewId,
    operationId: options.operationId,
    action: options.action,
    bucket: options.bucket || 'needs_confirmation',
    previewLimit: options.previewLimit || 30,
    note: options.note,
  }, '保存版本判断失败');
  const data = unwrapData(payload);
  return {
    previewId: stringValue(data.previewId),
    action: stringValue(data.action),
    resolutionOperationIds: arrayValue(data.resolutionOperationIds).map(stringValue).filter(Boolean),
    preview: normalizePreviewDetails(data, options.bucket || 'needs_confirmation'),
  };
}

export async function applyTombstoneDecision(options: {
  previewId?: string;
  tombstoneKey: string;
  operationId?: string;
  action: TombstoneAction;
  platform?: string;
}): Promise<ConnectionActionResult> {
  const payload = await jsonRequest('/api/sync/tombstones', 'POST', {
    previewId: options.previewId || undefined,
    tombstoneKey: options.tombstoneKey,
    operationId: options.operationId,
    action: options.action,
    platform: options.platform || 'qq',
  }, '处理取消红心信号失败');
  return { message: stringValue(payload.message) || '已更新取消红心处理状态。' };
}

export async function executeAdditions(options: {
  targets?: PlatformKey[];
  previewId?: string;
  operationIds?: string[];
  dryRun: boolean;
}): Promise<SyncExecutionResult> {
  const body: Record<string, unknown> = {
    dryRun: options.dryRun,
    force: false,
    refreshAfterWrite: !options.dryRun,
  };
  if (options.previewId) body.previewId = options.previewId;
  if (options.operationIds?.length) body.operationIds = options.operationIds;
  if (options.targets?.length) body.targets = options.targets;
  const payload = await jsonRequest(
    '/api/sync/execute-additions',
    'POST',
    body,
    options.dryRun ? '模拟新增检查失败' : '执行新增同步失败',
  );
  return normalizeSyncExecution(unwrapData(payload), options.dryRun);
}

export async function confirmDeletions(options: {
  previewId: string;
  targets?: PlatformKey[];
  operationIds: string[];
  confirmed: boolean;
}): Promise<DeleteConfirmationResult> {
  const body: Record<string, unknown> = {
    previewId: options.previewId,
    operationIds: options.operationIds,
    confirmed: options.confirmed,
  };
  if (options.targets?.length) body.targets = options.targets;
  const payload = await jsonRequest('/api/sync/confirm-deletions', 'POST', body, '确认移除项失败');
  const data = unwrapData(payload);
  return {
    confirmationId: stringValue(data.confirmationId),
    confirmed: numberValue(data.confirmed ?? options.operationIds.length),
    operationIds: arrayValue(data.operationIds).map(stringValue).filter(Boolean),
  };
}

export async function executeDeletions(options: {
  confirmationId?: string;
  previewId: string;
  targets?: PlatformKey[];
  operationIds: string[];
  dryRun?: boolean;
}): Promise<SyncExecutionResult> {
  const body: Record<string, unknown> = {
    confirmationId: options.confirmationId,
    previewId: options.previewId,
    operationIds: options.operationIds,
    dryRun: Boolean(options.dryRun),
    force: false,
    refreshAfterWrite: !options.dryRun,
  };
  if (options.targets?.length) body.targets = options.targets;
  const payload = await jsonRequest('/api/sync/execute-deletions', 'POST', body, '执行移除失败');
  return normalizeSyncExecution(unwrapData(payload), Boolean(options.dryRun));
}

// ---------------- Backups ----------------

export async function fetchSyncBackups(): Promise<SyncBackupStateResult> {
  const response = await fetch('/api/sync/backups', { cache: 'no-store' });
  const payload = await readCheckedResponse(response, '读取恢复点列表失败');
  const data = unwrapData(payload);
  return {
    version: numberValue(data.version),
    updatedAt: stringValue(data.updatedAt),
    backups: arrayValue(data.backups).map(normalizeSyncBackup),
  };
}

export async function createSyncBackup(options: {
  targets?: PlatformKey[];
} = {}): Promise<SyncBackupCreateResult> {
  const body: Record<string, unknown> = {
    refresh: true,
    reason: 'manual',
  };
  if (options.targets?.length) body.targets = options.targets;
  const payload = await jsonRequest('/api/sync/backups', 'POST', body, '创建恢复点失败');
  const data = unwrapData(payload);
  return {
    backup: normalizeSyncBackup(data.backup),
    updatedAt: stringValue(data.updatedAt),
    retained: numberValue(data.retained),
  };
}

export async function restoreSyncBackup(options: {
  backupId: string;
  targets?: PlatformKey[];
  dryRun: boolean;
  confirmText?: string;
}): Promise<SyncBackupRestoreResult> {
  const body: Record<string, unknown> = {
    backupId: options.backupId,
    dryRun: options.dryRun,
    confirmText: options.confirmText || '',
    refresh: true,
    force: false,
  };
  if (options.targets?.length) body.targets = options.targets;
  const payload = await jsonRequest(
    '/api/sync/backups/restore',
    'POST',
    body,
    options.dryRun ? '检查恢复差异失败' : '恢复歌曲失败',
  );
  const data = unwrapData(payload);
  const plan = isRecord(data.plan) ? data.plan : {};
  return {
    dryRun: Boolean(data.dryRun),
    backup: normalizeSyncBackup(data.backup),
    confirmationText: stringValue(data.confirmationText),
    plan: {
      targetCount: numberValue(plan.targetCount),
      backupTracks: numberValue(plan.backupTracks),
      missing: numberValue(plan.missing),
      unrestorable: numberValue(plan.unrestorable),
    },
    message: stringValue(data.message || payload.message),
  };
}

// ---------------- Auto Sync ----------------

export async function fetchAutoSyncState(): Promise<AutoSyncStateResult> {
  const response = await fetch('/api/auto-sync', { cache: 'no-store' });
  const payload = await readCheckedResponse(response, '读取自动同步设置失败');
  return normalizeAutoSyncStateResult(unwrapData(payload));
}

export async function saveAutoSyncSettings(options: {
  enabled: boolean;
  intervalMinutes: number;
  targets?: PlatformKey[];
  autoExecuteAdditions: boolean;
  preferHighQuality: boolean;
  aiAutoResolveEnabled: boolean;
  aiAutoResolveConsent: boolean;
  aiAutoResolveMinConfidence: number;
}): Promise<AutoSyncStateResult> {
  const body: Record<string, unknown> = {
    enabled: options.enabled,
    intervalMinutes: options.intervalMinutes,
    autoExecuteAdditions: options.autoExecuteAdditions,
    preferHighQuality: options.preferHighQuality,
    aiAutoResolveEnabled: options.aiAutoResolveEnabled,
    aiAutoResolveConsent: options.aiAutoResolveConsent,
    aiAutoResolveMinConfidence: options.aiAutoResolveMinConfidence,
    refreshApple: true,
    refreshTargets: true,
  };
  if (options.targets?.length) body.targets = options.targets;
  const payload = await jsonRequest('/api/auto-sync', 'POST', body, '保存自动同步设置失败');
  return normalizeAutoSyncStateResult(unwrapData(payload));
}

export async function runAutoSync(options: {
  dryRun?: boolean;
} = {}): Promise<AutoSyncStateResult> {
  const dryRun = Boolean(options.dryRun);
  const payload = await jsonRequest('/api/auto-sync/run', 'POST', {
    dryRun,
    executeAdditions: !dryRun,
  }, dryRun ? '模拟检查失败' : '立即同步失败');
  const result = normalizeAutoSyncStateResult(unwrapData(payload));
  return {
    ...result,
    message: stringValue(payload.message) || result.run?.message || (dryRun ? '模拟检查已完成。' : '同步已完成。'),
  };
}

// ---------------- Quality Audit ----------------

export async function fetchQualityAudit(): Promise<QualityAuditResult> {
  const response = await fetch('/api/quality/audit', { cache: 'no-store' });
  const payload = await readCheckedResponse(response, '读取车机音质体检失败');
  return normalizeQualityAudit(unwrapData(payload));
}

export async function scanQualityUpgrades(limit = 20): Promise<QualityScanResult> {
  const payload = await jsonRequest('/api/quality/scan-upgrades', 'POST', { limit }, '扫描更高音质版本失败');
  const data = unwrapData(payload);
  const auditRaw = isRecord(data.audit) ? data.audit : data;
  return {
    scanned: numberValue(data.scanned ?? data.checked ?? limit),
    upgradesFound: numberValue(data.upgradesFound ?? data.found),
    audit: normalizeQualityAudit(auditRaw),
    message: stringValue(payload.message || data.message),
  };
}

// ---------------- Bark Notifications ----------------

export async function fetchBarkSettings(): Promise<BarkSettings> {
  const response = await fetch('/api/notify/bark', { cache: 'no-store' });
  const payload = await readCheckedResponse(response, '读取 Bark 设置失败');
  return normalizeBarkSettings(unwrapData(payload));
}

export async function saveBarkSettings(input: {
  enabled: boolean;
  url?: string;
  clearUrl?: boolean;
  events: BarkSettings['events'];
}): Promise<BarkSettings & { message: string }> {
  const body: Record<string, unknown> = {
    enabled: input.enabled,
    events: input.events,
  };
  if (input.clearUrl) body.clearUrl = true;
  else if (typeof input.url === 'string' && input.url.trim()) body.url = input.url.trim();
  const payload = await jsonRequest('/api/notify/bark', 'POST', body, '保存 Bark 设置失败');
  const settings = normalizeBarkSettings(unwrapData(payload));
  return {
    ...settings,
    message: stringValue(payload.message || unwrapData(payload).message) || 'Bark 通知设置已保存。',
  };
}

export async function testBarkNotification(): Promise<BarkTestResult> {
  const payload = await jsonRequest('/api/notify/bark/test', 'POST', {}, '发送 Bark 测试推送失败');
  const data = unwrapData(payload);
  return {
    ok: Boolean(data.ok ?? payload.ok ?? true),
    message: stringValue(data.message || payload.message) || '测试推送已发送，请留意手机通知。',
    sentAt: stringValue(data.sentAt),
  };
}

// ---------------- AI Provider & Review ----------------

export async function fetchAiProviderConfig(): Promise<AiProviderConfig> {
  const response = await fetch('/api/ai/provider', { cache: 'no-store' });
  const payload = await readCheckedResponse(response, '读取 AI 模型配置失败');
  return normalizeAiProviderConfig(unwrapData(payload));
}

export async function saveAiProviderConfig(input: {
  provider: string;
  baseUrl: string;
  model: string;
  apiKey?: string;
  clearApiKey?: boolean;
  batchSize: number;
  thinking: boolean;
}): Promise<AiProviderConfig & { message: string }> {
  const body: Record<string, unknown> = {
    provider: input.provider,
    baseUrl: input.baseUrl.trim(),
    model: input.model.trim(),
    batchSize: Math.max(1, Math.min(50, Number(input.batchSize) || 12)),
    thinking: Boolean(input.thinking),
  };
  if (input.clearApiKey) body.clearApiKey = true;
  else if (input.apiKey && input.apiKey.trim()) body.apiKey = input.apiKey.trim();
  const payload = await jsonRequest('/api/ai/provider', 'POST', body, '保存 AI 模型配置失败');
  const config = normalizeAiProviderConfig(unwrapData(payload));
  return {
    ...config,
    message: stringValue(payload.message || unwrapData(payload).message) || 'AI 模型配置已保存。',
  };
}

export async function testAiProviderConnection(): Promise<AiProviderTestResult> {
  const payload = await jsonRequest('/api/ai/provider/test', 'POST', { consent: true }, '测试 AI 模型连通性失败');
  const data = unwrapData(payload);
  return {
    ok: Boolean(data.ok ?? payload.ok ?? true),
    checkedAt: stringValue(data.checkedAt),
    model: stringValue(data.model),
    message: stringValue(data.message || payload.message) || '模型连通性测试通过。',
    latencyMs: data.latencyMs !== undefined ? numberValue(data.latencyMs) : undefined,
  };
}

export async function reviewAdditionCandidates(options: {
  operationIds?: string[];
  targets?: PlatformKey[];
  limit?: number;
  bucket?: PreviewBucketId | 'all';
  previewLimit?: number;
} = {}): Promise<ReviewAdditionsResult> {
  const body: Record<string, unknown> = {
    consent: true,
    operationIds: options.operationIds,
    limit: options.limit || 20,
    bucket: options.bucket || 'needs_confirmation',
    previewLimit: options.previewLimit || 30,
  };
  if (options.targets?.length) body.targets = options.targets;
  const payload = await jsonRequest('/api/ai/additions/review', 'POST', body, 'AI 复核失败');
  const data = unwrapData(payload);
  const summary = isRecord(data.summary) ? data.summary : {};
  return {
    batchId: stringValue(data.batchId),
    model: stringValue(data.model),
    changed: numberValue(data.changed),
    summary: {
      total: numberValue(summary.total),
      add: numberValue(summary.add),
      skip: numberValue(summary.skip),
      needsHuman: numberValue(summary.needsHuman),
      guarded: numberValue(summary.guarded),
    },
    preview: normalizePreviewDetails(data, options.bucket || 'needs_confirmation'),
  };
}

export async function explainTrackMatch(input: {
  previewId: string;
  operationId: string;
}): Promise<AiExplainResult> {
  const payload = await jsonRequest('/api/ai/explain', 'POST', {
    previewId: input.previewId,
    operationId: input.operationId,
    consent: true,
  }, '获取 AI 解释失败');
  const data = unwrapData(payload);
  return {
    explanation: stringValue(data.explanation || data.reason || data.message || data.summary) || '模型未返回详细说明。',
    model: stringValue(data.model),
    confidence: data.confidence === null || data.confidence === undefined ? null : numberValue(data.confidence),
    recommendation: translateCode(stringValue(data.recommendation || data.recommendedAction)),
    evidence: arrayValue(data.evidence).map(stringValue).filter(Boolean).map(translateCode),
  };
}

// ---------------- Updates Check ----------------

export async function checkLatestRelease(currentVersion: string): Promise<ReleaseCheckResult> {
  try {
    const response = await fetch('https://api.github.com/repos/HomoLand/music-likes-sync/releases/latest', {
      cache: 'no-store',
      headers: { accept: 'application/vnd.github+json' },
    });
    if (!response.ok) {
      return {
        currentVersion,
        hasUpdate: false,
        checkedAt: new Date().toISOString(),
        message: response.status === 404 ? '当前仓库暂无公开发布版本。' : `检查更新暂不可用（HTTP ${response.status}）。`,
      };
    }
    const data = (await response.json()) as Record<string, unknown>;
    const tag = stringValue(data.tag_name).replace(/^v/i, '');
    const hasUpdate = Boolean(tag && tag !== currentVersion);
    return {
      currentVersion,
      latestVersion: tag || currentVersion,
      hasUpdate,
      releaseUrl: stringValue(data.html_url),
      checkedAt: new Date().toISOString(),
      message: hasUpdate ? `发现新版本 v${tag}。` : `当前已是最新版本 v${currentVersion}。`,
    };
  } catch {
    return {
      currentVersion,
      hasUpdate: false,
      checkedAt: new Date().toISOString(),
      message: '无法连接 GitHub Releases，请稍后重试。',
    };
  }
}

// ---------------- HTTP Helpers ----------------

async function jsonRequest(
  path: string,
  method: 'POST' | 'PUT' | 'DELETE',
  body: Record<string, unknown>,
  fallbackError: string,
): Promise<Record<string, unknown>> {
  const response = await fetch(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return readCheckedResponse(response, fallbackError);
}

async function readCheckedResponse(response: Response, fallback: string): Promise<Record<string, unknown>> {
  const payload = await safeJson(response);
  if (response.status === 401 && (payload.authRequired || unwrapData(payload).authRequired)) {
    throw new AuthRequiredError(stringValue(payload.message || payload.error) || '访问已过期，请重新输入口令。');
  }
  if (!response.ok || payload.ok === false) {
    throw new ApiRequestError(
      apiErrorMessage(payload, fallback),
      response.status,
      stringValue(payload.code || unwrapData(payload).code),
    );
  }
  return payload;
}

async function safeJson(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text();
  if (!text) return {};
  try {
    const parsed = JSON.parse(text) as unknown;
    return isRecord(parsed) ? parsed : {};
  } catch {
    return { message: text.slice(0, 200) };
  }
}

function unwrapData(payload: Record<string, unknown>): Record<string, unknown> {
  return isRecord(payload.data) ? payload.data : payload;
}

function apiErrorMessage(payload: Record<string, unknown>, fallback: string): string {
  const raw = stringValue(payload.message || payload.error);
  return raw ? translateCode(raw) : fallback;
}

// ---------------- Normalizers ----------------

function normalizeAppState(data: Record<string, unknown>): AppStateSummary {
  const syncModeObj = isRecord(data.syncMode) ? data.syncMode : {};
  const currentMode: SyncModeId = syncModeObj.id === 'canonical_mirror' ? 'canonical_mirror' : 'union_convergence';
  const latestPreview = isRecord(data.latestPreview) ? data.latestPreview : (isRecord(data.preview) ? data.preview : {});
  const buckets = bucketsFromCounts(latestPreview.counts ?? latestPreview.buckets ?? data.counts);
  const byTarget = normalizeByTarget(latestPreview.byTarget ?? data.byTarget);
  const platforms = normalizePlatforms(data.platforms);
  const autoSync = normalizeAutoSyncSummary(isRecord(data.autoSync) ? data.autoSync : {}, currentMode);
  const rawActivity = arrayValue(data.recentActivity ?? data.activity).filter(isRecord);
  const recentActivity = rawActivity.map(normalizeActivityEntry).filter((item) => item.timestamp || item.title);
  const rawRun = isRecord(data.lastSyncRun) ? data.lastSyncRun : null;
  const aiObj = isRecord(data.ai) ? data.ai : (isRecord(data.aiProvider) ? data.aiProvider : {});
  const barkObj = isRecord(data.bark) ? data.bark : (isRecord(data.notifications) ? data.notifications : {});
  const authObj = isRecord(data.accessControl) ? data.accessControl : (isRecord(data.auth) ? data.auth : {});
  const baselineObj = isRecord(data.baseline) ? data.baseline : {};
  const nextActionCode = isRecord(data.nextAction)
    ? stringValue(data.nextAction.code || data.nextAction.label)
    : stringValue(data.nextAction);

  return {
    platforms,
    currentMode,
    preview: {
      previewId: stringValue(latestPreview.previewId),
      generatedAt: stringValue(latestPreview.generatedAt),
      buckets,
      byTarget,
      nextAction: nextActionForBuckets(buckets, nextActionCode, currentMode),
    },
    autoSync,
    recentActivity,
    aiConfigured: Boolean(data.aiConfigured ?? aiObj.configured ?? aiObj.hasApiKey),
    barkConfigured: Boolean(data.barkConfigured ?? barkObj.configured ?? barkObj.enabled),
    authEnabled: Boolean(data.authEnabled ?? authObj.enabled),
    version: stringValue(data.version),
    latestRun: rawRun
      ? {
        status: stringValue(rawRun.status || 'completed'),
        dryRun: Boolean(rawRun.dryRun),
        addRequested: numberValue(isRecord(rawRun.add) ? rawRun.add.requested : rawRun.addRequested),
        addSucceeded: numberValue(isRecord(rawRun.add) ? rawRun.add.succeeded : rawRun.addSucceeded),
        removeRequested: numberValue(isRecord(rawRun.remove) ? rawRun.remove.requested : rawRun.removeRequested),
        updatedAt: stringValue(rawRun.updatedAt || rawRun.completedAt || rawRun.ranAt),
      }
      : null,
    baseline: {
      saved: Boolean(baselineObj.saved || baselineObj.exists || baselineObj.savedAt),
      updatedAt: stringValue(baselineObj.updatedAt || baselineObj.savedAt),
      tracks: numberValue(isRecord(baselineObj.summary) ? baselineObj.summary.tracks : baselineObj.tracks),
    },
  };
}

function normalizePlatforms(rawPlatforms: unknown): PlatformSummary[] {
  const byKey = platformStateByKey(rawPlatforms);
  return (['apple', 'qq'] as PlatformKey[]).map((key) => {
    const raw = byKey[key] || {};
    const capabilities = isRecord(raw.capabilities) ? raw.capabilities : {};
    const tracks = numberValue(raw.tracks ?? raw.trackCount ?? raw.count);
    const credentialPresent = typeof raw.credentialPresent === 'boolean'
      ? raw.credentialPresent
      : Boolean(raw.connected || raw.tokenSaved || raw.tokenPresent || capabilities.write || (key === 'apple' && capabilities.read));
    const status = normalizePlatformStatus(stringValue(raw.status || raw.state), credentialPresent, tracks);
    const qualityRaw = raw.qualitySummary ?? raw.quality;
    return {
      key,
      label: stringValue(raw.label) || PLATFORM_LABELS[key],
      status,
      connectionMode: stringValue(raw.connectionMode || raw.authMode || raw.mode || raw.source),
      credentialPresent,
      tracks,
      writable: key === 'apple'
        ? Boolean(raw.writable)
        : Boolean(raw.writable ?? capabilities.write ?? (status === 'connected')),
      lastFetchedAt: stringValue(raw.lastFetchedAt || raw.fetchedAt || raw.updatedAt),
      lastHealthCheckAt: stringValue(raw.lastHealthCheckAt || raw.healthCheckedAt || raw.checkedAt),
      accountLabel: stringValue(raw.accountLabel || raw.uinMasked || raw.maskedUin || raw.uin),
      playlistName: stringValue(raw.playlistName) || (key === 'qq' ? '我喜欢' : undefined),
      tokenExpiresAt: stringValue(raw.tokenExpiresAt || raw.expiresAt),
      tokenSource: stringValue(raw.tokenSource),
      statusMessage: translateCode(stringValue(raw.statusMessage || raw.healthMessage || raw.message)),
      storefront: key === 'apple' ? stringValue(raw.storefront || '') : undefined,
      qualitySummary: isRecord(qualityRaw) ? normalizeQualitySummary(qualityRaw) : null,
    };
  });
}

function normalizePlatformStatus(raw: string, credentialPresent: boolean, tracks: number): PlatformStatus {
  const lower = raw.toLowerCase();
  if (lower === 'expired' || lower === 'invalid' || lower === 'auth_expired') return 'expired';
  if (lower === 'connected' || lower === 'readable' || lower === 'writable' || lower === 'online' || lower === 'ready') {
    return credentialPresent || tracks > 0 ? 'connected' : 'not_connected';
  }
  if (lower === 'needs_attention' || lower === 'warning') {
    return credentialPresent ? 'needs_attention' : 'not_connected';
  }
  if (lower === 'not_connected' || lower === 'disconnected' || lower === 'missing') {
    return 'not_connected';
  }
  if (credentialPresent) return 'connected';
  return tracks > 0 ? 'needs_attention' : 'not_connected';
}

function platformStateByKey(rawPlatforms: unknown): Partial<Record<PlatformKey, Record<string, unknown>>> {
  if (Array.isArray(rawPlatforms)) {
    return Object.fromEntries(
      rawPlatforms
        .filter(isRecord)
        .map((item) => [stringValue(item.id || item.key || item.platform), item])
        .filter(([key]) => isPlatformKey(key)),
    ) as Partial<Record<PlatformKey, Record<string, unknown>>>;
  }
  if (isRecord(rawPlatforms)) {
    return Object.fromEntries(
      Object.entries(rawPlatforms)
        .map(([key, value]) => [key, isRecord(value) ? value : {}])
        .filter(([key]) => isPlatformKey(key)),
    ) as Partial<Record<PlatformKey, Record<string, unknown>>>;
  }
  return {};
}

function normalizeActivityEntry(raw: Record<string, unknown>, index: number): ActivityEntry {
  const added = raw.added ?? raw.addedCount;
  const needsConf = raw.needsConfirmation ?? raw.reviewCount;
  return {
    id: stringValue(raw.id) || `act-${index}-${stringValue(raw.timestamp || raw.at)}`,
    type: stringValue(raw.type || raw.kind || 'sync'),
    status: stringValue(raw.status || 'completed'),
    title: stringValue(raw.title || raw.label) || '同步记录',
    message: translateCode(stringValue(raw.detail || raw.message || raw.summary)),
    timestamp: stringValue(raw.timestamp || raw.at || raw.completedAt || raw.createdAt || raw.updatedAt),
    added: added !== undefined ? numberValue(added) : undefined,
    removed: raw.removed !== undefined ? numberValue(raw.removed) : undefined,
    needsConfirmation: needsConf !== undefined ? numberValue(needsConf) : undefined,
    dryRun: Boolean(raw.dryRun),
  };
}

function normalizeAutoSyncSummary(
  raw: Record<string, unknown>,
  currentMode: SyncModeId = 'union_convergence',
): AutoSyncSummary {
  const aiAuto = isRecord(raw.aiAutoResolve) ? raw.aiAutoResolve : {};
  const aiAutoBool = typeof raw.aiAutoResolve === 'boolean' ? raw.aiAutoResolve : Boolean(aiAuto.enabled);
  const rawTargets = arrayValue(raw.targets).filter(isPlatformKey);
  const defaultTargets: PlatformKey[] = currentMode === 'union_convergence' ? ['qq', 'apple'] : ['qq'];
  return {
    enabled: Boolean(raw.enabled),
    running: Boolean(raw.running),
    intervalMinutes: numberValue(raw.intervalMinutes) || 60,
    targets: rawTargets.length ? rawTargets : defaultTargets,
    autoExecuteAdditions: raw.autoExecuteAdditions !== false,
    preferHighQuality: raw.preferHighQuality !== false,
    aiAutoResolveEnabled: Boolean(raw.aiAutoResolveEnabled ?? aiAutoBool),
    aiAutoResolveConsent: Boolean(raw.aiAutoResolveConsent ?? aiAuto.consent),
    aiAutoResolveMinConfidence: numberValue(raw.aiAutoResolveMinConfidence ?? raw.aiMinConfidence ?? aiAuto.minConfidence) || 0.90,
    nextRunAt: stringValue(raw.nextRunAt),
    lastRunAt: stringValue(raw.lastRunAt),
    lastStatus: stringValue(raw.lastStatus || 'never'),
    lastMessage: translateCode(stringValue(raw.lastMessage)),
    lastRunId: stringValue(raw.lastRunId),
    consecutiveFailures: numberValue(raw.consecutiveFailures),
    backoffUntil: stringValue(raw.backoffUntil),
    historyCount: numberValue(raw.historyCount),
  };
}

function normalizeAutoSyncStateResult(raw: Record<string, unknown>): AutoSyncStateResult {
  const automation = isRecord(raw.automation) ? raw.automation : raw;
  const history = arrayValue(raw.history).filter(isRecord).map(normalizeAutoSyncRun);
  return {
    automation: normalizeAutoSyncSummary(automation),
    history,
    run: isRecord(raw.run) ? normalizeAutoSyncRun(raw.run) : null,
  };
}

function normalizeAutoSyncRun(raw: Record<string, unknown>): AutoSyncRunSummary {
  const preview = isRecord(raw.preview) ? raw.preview : {};
  const additions = isRecord(raw.additions) ? raw.additions : {};
  return {
    id: stringValue(raw.id),
    trigger: stringValue(raw.trigger || 'manual'),
    status: stringValue(raw.status || 'completed'),
    startedAt: stringValue(raw.startedAt),
    completedAt: stringValue(raw.completedAt),
    dryRun: Boolean(raw.dryRun),
    message: translateCode(stringValue(raw.message)),
    preview: {
      willAdd: numberValue(preview.willAdd),
      needsConfirmation: numberValue(preview.needsConfirmation),
      mayDelete: numberValue(preview.mayDelete),
    },
    additions: {
      requested: numberValue(additions.requested),
      succeeded: numberValue(additions.succeeded),
      failed: numberValue(additions.failed),
      blocked: numberValue(additions.blocked),
    },
    deletionSignals: numberValue(raw.deletionSignals),
    error: translateCode(stringValue(raw.error)),
  };
}

function normalizePreviewDetails(
  rawData: Record<string, unknown>,
  fallbackBucket: PreviewBucketId | 'all',
): SyncPreviewDetails {
  const preview = isRecord(rawData.preview) ? rawData.preview : rawData;
  const bucket = (stringValue(preview.bucket || rawData.bucket || fallbackBucket || 'needs_confirmation') as PreviewBucketId | 'all');
  const rawTarget = stringValue(preview.target ?? rawData.target);
  const target: PlatformKey | '' = rawTarget === 'qq' || rawTarget === 'apple' ? rawTarget : '';
  return {
    previewId: stringValue(rawData.previewId || preview.previewId),
    generatedAt: stringValue(rawData.generatedAt || preview.generatedAt),
    mode: normalizeSyncModeId(rawData.mode ?? preview.mode ?? rawData.policy ?? preview.policy),
    bucket,
    target,
    buckets: bucketsFromCounts(rawData.counts || preview.counts),
    byTarget: normalizeByTarget(rawData.byTarget ?? preview.byTarget),
    total: numberValue(preview.total ?? rawData.total),
    nextCursor: preview.nextCursor === null || rawData.nextCursor === null
      ? null
      : stringValue(preview.nextCursor ?? rawData.nextCursor),
    items: arrayValue(preview.items).filter(isRecord).map(normalizePreviewItem),
    addResolution: normalizeAddResolution(rawData.addResolution || preview.addResolution),
  };
}

function normalizeByTarget(raw: unknown): Partial<Record<PlatformKey, Record<string, number>>> | undefined {
  if (!isRecord(raw)) return undefined;
  const out: Partial<Record<PlatformKey, Record<string, number>>> = {};
  for (const key of ['qq', 'apple'] as PlatformKey[]) {
    const entry = raw[key];
    if (!isRecord(entry)) continue;
    const counts: Record<string, number> = {};
    for (const [bucketKey, value] of Object.entries(entry)) {
      counts[bucketKey] = numberValue(value);
    }
    out[key] = counts;
  }
  return Object.keys(out).length ? out : undefined;
}

function normalizeSyncModeId(raw: unknown): SyncModeId {
  return raw === 'canonical_mirror' ? 'canonical_mirror' : 'union_convergence';
}

function bucketsFromCounts(rawCounts: unknown): PreviewBucketSummary[] {
  const counts: Record<string, unknown> = Array.isArray(rawCounts)
    ? Object.fromEntries(rawCounts.filter(isRecord).map((b) => [stringValue(b.id), b.count]))
    : (isRecord(rawCounts) ? rawCounts : {});
  return [
    { id: 'needs_confirmation', label: '待确认', count: numberValue(counts.needs_confirmation ?? counts.review), risk: 'medium' },
    { id: 'will_add', label: '待新增', count: numberValue(counts.will_add ?? counts.add), risk: 'low' },
    { id: 'not_found', label: '未找到 / 灰歌', count: numberValue(counts.not_found), risk: 'none' },
    { id: 'may_delete', label: '取消红心', count: numberValue(counts.may_delete ?? counts.remove), risk: 'high' },
    { id: 'will_keep', label: '已对齐', count: numberValue(counts.will_keep ?? counts.keep), risk: 'none' },
  ];
}

function normalizePreviewItem(raw: Record<string, unknown>): PreviewTrackItem {
  const sourcePlatforms = arrayValue(raw.sourcePlatforms).filter(isPlatformKey);
  const targetPlatforms = arrayValue(raw.targetPlatforms).filter(isPlatformKey);
  const scoreValue = isRecord(raw.score) ? raw.score.total ?? raw.score.score : raw.score;
  const resolvedTarget = normalizeTrackSummary(raw.resolvedTarget);
  const candidateTarget = normalizeTrackSummary(raw.candidateTarget);
  const targetTrack = normalizeTrackSummary(raw.targetTrack);
  const addDecision = normalizeAddDecision(raw.addDecision);
  const identityDecision = normalizeIdentityDecision(raw.identityDecision);
  const aiReview = isRecord(raw.aiReview)
    ? {
      batchId: stringValue(raw.aiReview.batchId),
      model: stringValue(raw.aiReview.model),
      reviewedAt: stringValue(raw.aiReview.reviewedAt),
      recommendedAction: stringValue(raw.aiReview.recommendedAction || 'needs_human'),
      relation: stringValue(raw.aiReview.relation || 'uncertain'),
      confidence: numberValue(raw.aiReview.confidence),
      reason: translateCode(stringValue(raw.aiReview.reason)),
      guarded: Boolean(raw.aiReview.guarded),
    }
    : null;

  return {
    id: stringValue(raw.id),
    bucket: (stringValue(raw.bucket || 'will_keep') as PreviewBucketId),
    action: stringValue(raw.action),
    status: stringValue(raw.status),
    destructive: Boolean(raw.destructive),
    title: stringValue(raw.title) || '未命名歌曲',
    artist: stringValue(raw.artist) || '未知歌手',
    album: stringValue(raw.album),
    artworkUrl: stringValue(raw.artworkUrl),
    sourceTrack: normalizeTrackSummary(raw.sourceTrack),
    targetTrack,
    sourcePlatforms: sourcePlatforms.length ? sourcePlatforms : ['apple'],
    targetPlatforms: targetPlatforms.length ? targetPlatforms : ['qq'],
    reason: translateCode(stringValue(raw.reason)),
    message: translateCode(stringValue(raw.message)),
    blockedReason: translateCode(stringValue(raw.blockedReason)),
    evidence: arrayValue(raw.evidence).map(stringValue).filter(Boolean).slice(0, 8),
    score: scoreValue === null || scoreValue === undefined ? null : numberValue(scoreValue),
    resolvedTarget,
    candidateTarget,
    alternatives: arrayValue(raw.alternatives).map(normalizeTrackSummary).filter((item): item is TrackSummary => Boolean(item)),
    resolution: isRecord(raw.resolution)
      ? {
        reason: translateCode(stringValue(raw.resolution.reason)),
        message: translateCode(stringValue(raw.resolution.message)),
      }
      : null,
    addDecision,
    identityDecision,
    aiReview,
    tombstoneKey: stringValue(raw.tombstoneKey),
    tombstoneAction: stringValue(raw.tombstoneAction),
  };
}

function mapQualityTier(raw: string): QualityTier | undefined {
  const value = raw.trim().toLowerCase();
  if (!value) return undefined;
  if (value === 'dolby' || value === 'atmos') return 'atmos';
  if (value === 'hires' || value === 'hi_res' || value === 'hi-res') return 'hires';
  if (value === 'master') return 'master';
  if (value === 'spatial' || value === 'galaxy') return 'galaxy';
  if (value === 'flac' || value === 'sq' || value === 'lossless') return 'lossless';
  if (value === 'hq') return 'hq';
  if (value === 'standard') return 'standard';
  if (value === 'unplayable' || value === 'gray') return 'unplayable';
  if (value === 'unknown') return 'unknown';
  return undefined;
}

function normalizeTrackSummary(raw: unknown): TrackSummary | null {
  if (!isRecord(raw)) return null;
  const qualityRaw = isRecord(raw.audioQuality) ? raw.audioQuality : (isRecord(raw.quality) ? raw.quality : {});
  const tier = mapQualityTier(stringValue(raw.qualityTier || qualityRaw.tier || qualityRaw.best));
  return {
    platform: stringValue(raw.platform),
    id: stringValue(raw.id),
    mid: stringValue(raw.mid),
    title: stringValue(raw.title) || '未命名歌曲',
    artist: stringValue(raw.artist),
    album: stringValue(raw.album),
    durationMs: raw.durationMs === null || raw.durationMs === undefined ? null : numberValue(raw.durationMs),
    isrc: raw.isrc === null || raw.isrc === undefined ? null : stringValue(raw.isrc),
    songType: raw.songType === null || raw.songType === undefined ? null : numberValue(raw.songType),
    artworkUrl: stringValue(raw.artworkUrl),
    playable: typeof raw.playable === 'boolean' ? raw.playable : (typeof qualityRaw.playable === 'boolean' ? qualityRaw.playable : undefined),
    qualityTier: tier,
    qualityLabel: stringValue(raw.qualityLabel || qualityRaw.label),
    fileSizeText: stringValue(raw.fileSizeText || qualityRaw.fileSizeText),
    hasAtmos: Boolean(raw.hasAtmos ?? qualityRaw.hasAtmos ?? qualityRaw.hasDolby),
    hasHiRes: Boolean(raw.hasHiRes ?? qualityRaw.hasHiRes ?? qualityRaw.hasHires),
    hasMaster: Boolean(raw.hasMaster ?? qualityRaw.hasMaster),
    hasGalaxy: Boolean(raw.hasGalaxy ?? qualityRaw.hasGalaxy ?? qualityRaw.hasSpatial),
    hasLossless: Boolean(raw.hasLossless ?? qualityRaw.hasLossless ?? qualityRaw.hasFlac),
    versionLabel: stringValue(raw.versionLabel || raw.subtitle),
  };
}

function normalizeAddResolution(raw: unknown): AddResolutionSummary | null {
  if (!isRecord(raw)) return null;
  return {
    resolvedAt: stringValue(raw.resolvedAt),
    total: numberValue(raw.total),
    resolved: numberValue(raw.resolved),
    review: numberValue(raw.review),
    notFound: numberValue(raw.notFound),
    skipped: numberValue(raw.skipped),
  };
}

function normalizeAddDecision(raw: unknown): PreviewTrackItem['addDecision'] {
  if (!isRecord(raw)) return null;
  return {
    action: stringValue(raw.action),
    alternativeIndex: raw.alternativeIndex === null || raw.alternativeIndex === undefined ? null : numberValue(raw.alternativeIndex),
    batchId: stringValue(raw.batchId),
    decidedAt: stringValue(raw.decidedAt),
  };
}

function normalizeIdentityDecision(raw: unknown): PreviewTrackItem['identityDecision'] {
  if (!isRecord(raw)) return null;
  return {
    action: stringValue(raw.action),
    decidedAt: stringValue(raw.decidedAt),
    originalReason: translateCode(stringValue(raw.originalReason)),
  };
}

function normalizeSyncExecution(data: Record<string, unknown>, fallbackDryRun: boolean): SyncExecutionResult {
  const add = isRecord(data.add) ? data.add : {};
  const remove = isRecord(data.remove) ? data.remove : {};
  const addResult = isRecord(data.addResult) ? data.addResult : {};
  const removeResult = isRecord(data.removeResult) ? data.removeResult : {};
  const dryRun = typeof data.dryRun === 'boolean' ? data.dryRun : fallbackDryRun;
  return {
    dryRun,
    status: stringValue(data.status || (dryRun ? 'preview' : 'completed')),
    action: stringValue(data.action),
    add: {
      requested: numberValue(add.requested ?? addResult.submitted),
      succeeded: numberValue(addResult.added ?? add.added ?? add.succeeded ?? add.success ?? add.completed),
      failed: numberValue(addResult.missing ?? add.failed ?? add.blocked),
      skipped: numberValue(addResult.skipped ?? add.skipped),
    },
    remove: {
      requested: numberValue(remove.requested ?? removeResult.submitted),
      succeeded: numberValue(removeResult.removed ?? remove.removed ?? remove.succeeded ?? remove.success ?? remove.completed),
      failed: numberValue(removeResult.stillPresent ?? remove.failed ?? remove.blocked),
      skipped: numberValue(removeResult.skipped ?? remove.skipped),
    },
    backup: isRecord(data.backup) ? normalizeSyncBackup(data.backup) : null,
    message: stringValue(data.message),
  };
}

function normalizeSyncBackup(raw: unknown): SyncBackupSummary {
  const data = isRecord(raw) ? raw : {};
  const integrity = isRecord(data.integrity) ? data.integrity : {};
  return {
    id: stringValue(data.id),
    createdAt: stringValue(data.createdAt),
    previewId: stringValue(data.previewId),
    policy: stringValue(data.policy),
    reason: stringValue(data.reason),
    targets: arrayValue(data.targets).filter(isRecord).map((target) => ({
      target: stringValue(target.target),
      fetchedAt: stringValue(target.fetchedAt),
      count: numberValue(target.count),
      restorable: numberValue(target.restorable),
      checksum: stringValue(target.checksum),
    })),
    integrity: {
      ok: Boolean(integrity.ok),
      targets: arrayValue(integrity.targets).map(stringValue).filter(Boolean),
      errors: arrayValue(integrity.errors).map(stringValue).filter(Boolean),
    },
  };
}

function normalizeQualitySummary(raw: Record<string, unknown>): QualitySummary {
  const atmos = numberValue(raw.atmos ?? raw.dolby);
  const hires = numberValue(raw.hires ?? raw.hiRes);
  const master = numberValue(raw.master);
  const galaxy = numberValue(raw.galaxy ?? raw.spatial);
  const lossless = numberValue(raw.lossless ?? raw.flac ?? raw.sq);
  const hq = numberValue(raw.hq);
  const standard = numberValue(raw.standard);
  const unplayable = numberValue(raw.unplayable ?? raw.gray);
  const unknown = numberValue(raw.unknown);
  const sum = atmos + hires + master + galaxy + lossless + hq + standard + unplayable + unknown;
  return {
    total: numberValue(raw.total) || sum,
    atmos,
    hires,
    master,
    galaxy,
    lossless,
    hq,
    standard,
    unplayable,
    unknown,
  };
}

function normalizeQualityAudit(data: Record<string, unknown>): QualityAuditResult {
  const summaryRaw = isRecord(data.summary) ? data.summary : (isRecord(data.qualitySummary) ? data.qualitySummary : {});
  return {
    generatedAt: stringValue(data.generatedAt),
    playlistName: stringValue(data.playlistName) || '我喜欢',
    summary: normalizeQualitySummary(summaryRaw),
    unplayable: arrayValue(data.unplayable ?? data.grayTracks).filter(isRecord).map(normalizeQualityAuditTrack),
    upgradable: arrayValue(data.upgradable ?? data.lowQuality ?? data.nonLossless).filter(isRecord).map(normalizeQualityAuditTrack),
    scannedAt: stringValue(data.scannedAt),
  };
}

function normalizeQualityAuditTrack(raw: Record<string, unknown>, index: number): QualityAuditTrack {
  const upgrade = isRecord(raw.upgradeCandidate ?? raw.upgrade) ? (raw.upgradeCandidate ?? raw.upgrade) as Record<string, unknown> : null;
  const qualityRaw = isRecord(raw.audioQuality) ? raw.audioQuality : (isRecord(raw.quality) ? raw.quality : {});
  const playable = typeof raw.playable === 'boolean'
    ? raw.playable
    : (typeof qualityRaw.playable === 'boolean' ? qualityRaw.playable : true);
  const tier = mapQualityTier(stringValue(raw.qualityTier || qualityRaw.tier)) || (playable ? 'unknown' : 'unplayable');
  const upgradeQuality = upgrade && isRecord(upgrade.audioQuality) ? upgrade.audioQuality : {};
  return {
    id: stringValue(raw.id || raw.mid) || `qa-${index}`,
    mid: stringValue(raw.mid),
    title: stringValue(raw.title) || '未命名歌曲',
    artist: stringValue(raw.artist) || '未知歌手',
    album: stringValue(raw.album),
    artworkUrl: stringValue(raw.artworkUrl),
    durationMs: raw.durationMs === null || raw.durationMs === undefined ? null : numberValue(raw.durationMs),
    qualityTier: tier,
    qualityLabel: stringValue(raw.qualityLabel || qualityRaw.label),
    playable,
    upgradeCandidate: upgrade
      ? {
        id: stringValue(upgrade.id),
        mid: stringValue(upgrade.mid),
        title: stringValue(upgrade.title) || stringValue(raw.title),
        artist: stringValue(upgrade.artist) || stringValue(raw.artist),
        album: stringValue(upgrade.album),
        qualityTier: mapQualityTier(stringValue(upgrade.qualityTier || upgradeQuality.tier)) || 'lossless',
        qualityLabel: stringValue(upgrade.qualityLabel || upgradeQuality.label),
        durationMs: upgrade.durationMs === null || upgrade.durationMs === undefined ? null : numberValue(upgrade.durationMs),
      }
      : null,
  };
}

function normalizeBarkSettings(data: Record<string, unknown>): BarkSettings {
  const events = isRecord(data.events) ? data.events : {};
  return {
    enabled: Boolean(data.enabled),
    configured: Boolean(data.configured),
    maskedUrl: stringValue(data.maskedUrl || data.urlMasked),
    source: stringValue(data.source),
    events: {
      authExpired: events.authExpired !== false,
      syncAdded: events.syncAdded !== false,
      needsAttention: events.needsAttention !== false,
      syncFailed: events.syncFailed !== false,
    },
    updatedAt: stringValue(data.updatedAt),
  };
}

function normalizeAiProviderConfig(data: Record<string, unknown>): AiProviderConfig {
  const hasApiKey = Boolean(data.hasApiKey ?? data.hasSavedKey ?? data.hasEnvKey ?? data.configured);
  const apiKeySource = stringValue(data.apiKeySource)
    || (data.hasSavedKey ? 'local' : data.hasEnvKey ? 'env' : '');
  return {
    provider: stringValue(data.provider || 'openai-compatible'),
    baseUrl: stringValue(data.baseUrl),
    model: stringValue(data.model),
    hasApiKey,
    apiKeySource,
    configured: Boolean(data.configured ?? hasApiKey),
    batchSize: numberValue(data.batchSize) || 12,
    thinking: Boolean(data.thinking ?? data.enableThinking),
    updatedAt: stringValue(data.updatedAt),
  };
}

function normalizeConnectionPollStatus(raw: unknown, fallbackMessage?: unknown): ConnectionPollStatus {
  const status = isRecord(raw) ? raw : {};
  return {
    code: stringValue(status.code),
    message: translateCode(stringValue(status.message || fallbackMessage)) || '等待平台连接',
    done: Boolean(status.done),
    waiting: Boolean(status.waiting),
    count: status.count === undefined ? undefined : numberValue(status.count),
  };
}

function normalizeQQPlaylist(raw: Record<string, unknown>): QQPlaylistSummary {
  return {
    index: numberValue(raw.index),
    name: stringValue(raw.name) || '未命名歌单',
    dirid: stringValue(raw.dirid),
    tid: stringValue(raw.tid),
    dissid: stringValue(raw.dissid),
    id: stringValue(raw.id),
    songCount: numberValue(raw.songCount),
    listenCount: numberValue(raw.listenCount),
    isLiked: Boolean(raw.isLiked),
  };
}

function nextActionForBuckets(
  buckets: PreviewBucketSummary[],
  serverAction = '',
  mode: SyncModeId = 'union_convergence',
): string {
  const addLabel = mode === 'union_convergence' ? '执行双向新增同步' : '同步新增到 QQ 音乐';
  const map: Record<string, string> = {
    review_confirmation: '处理待确认歌曲',
    confirm_deletions: '确认取消红心曲目',
    execute_additions: addLabel,
    run_sync_check: '检查两端差异',
    up_to_date: '两端已对齐',
  };
  if (serverAction && map[serverAction]) return map[serverAction];
  if (buckets.some((b) => b.id === 'needs_confirmation' && b.count > 0)) return '处理待确认歌曲';
  if (buckets.some((b) => b.id === 'will_add' && b.count > 0)) return addLabel;
  if (buckets.some((b) => b.id === 'may_delete' && b.count > 0)) return '检查取消红心曲目';
  return '两端已对齐';
}

function isPlatformKey(value: unknown): value is PlatformKey {
  return value === 'apple' || value === 'qq';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function arrayValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value);
}

function imageDataValue(value: unknown): string {
  const text = stringValue(value).trim();
  return text.startsWith('data:image/') || text.startsWith('https://') || text.startsWith('http://') ? text : '';
}

function numberValue(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}
