export type PlatformKey = 'apple' | 'qq';

export type PlatformStatus = 'connected' | 'expired' | 'needs_attention' | 'not_connected';

export type SyncModeId = 'union_convergence' | 'canonical_mirror';

export type PreviewBucketId =
  | 'needs_confirmation'
  | 'will_add'
  | 'not_found'
  | 'may_delete'
  | 'will_keep';

export type ReviewTabId = 'needs_confirmation' | 'will_add' | 'not_found' | 'may_delete' | 'quality_audit';

export type AdditionDecisionAction = 'accept_candidate' | 'select_alternative' | 'skip' | 'clear';

export type IdentityDecisionAction = 'keep' | 'separate' | 'clear';

export type TombstoneAction = 'confirm_global_delete' | 'ignore' | 'restore' | 'current_platform_only' | 'clear';

export type QualityTier =
  | 'atmos'
  | 'hires'
  | 'master'
  | 'galaxy'
  | 'lossless'
  | 'hq'
  | 'standard'
  | 'unplayable'
  | 'unknown';

export interface QualitySummary {
  total: number;
  atmos: number;
  hires: number;
  master: number;
  galaxy: number;
  lossless: number;
  hq: number;
  standard: number;
  unplayable: number;
  unknown: number;
}

export interface PlatformSummary {
  key: PlatformKey;
  label: string;
  status: PlatformStatus;
  connectionMode?: string; // e.g., 'musickit_http' | 'browser' | 'cookie' | 'token' | ''
  credentialPresent: boolean;
  tracks: number;
  writable: boolean;
  lastFetchedAt?: string;
  lastHealthCheckAt?: string;
  accountLabel?: string; // masked UIN or display label
  playlistName?: string;
  tokenExpiresAt?: string;
  tokenSource?: string;
  statusMessage?: string;
  storefront?: string;
  qualitySummary?: QualitySummary | null;
}

export interface PreviewBucketSummary {
  id: PreviewBucketId;
  label: string;
  count: number;
  risk: 'low' | 'medium' | 'high' | 'none';
}

export interface ActivityEntry {
  id: string;
  type: 'sync' | 'auto_sync' | 'refresh' | 'delete' | 'backup' | 'auth' | 'quality' | 'info' | string;
  status: 'completed' | 'attention' | 'failed' | 'skipped' | 'running' | 'dry_run' | string;
  title: string;
  message: string;
  timestamp: string;
  added?: number;
  removed?: number;
  needsConfirmation?: number;
  dryRun?: boolean;
}

export interface AutoSyncSummary {
  enabled: boolean;
  running: boolean;
  intervalMinutes: number;
  targets: PlatformKey[];
  autoExecuteAdditions: boolean;
  preferHighQuality: boolean;
  aiAutoResolveEnabled: boolean;
  aiAutoResolveConsent: boolean;
  aiAutoResolveMinConfidence: number;
  nextRunAt?: string;
  lastRunAt?: string;
  lastStatus: 'never' | 'disabled' | 'running' | 'completed' | 'attention' | 'failed' | 'skipped' | string;
  lastMessage?: string;
  lastRunId?: string;
  consecutiveFailures: number;
  backoffUntil?: string;
  historyCount: number;
}

export interface SyncProgressState {
  active: boolean;
  taskId?: string;
  title: string;
  phase: string;
  done: number;
  total: number;
  current?: string;
  startedAt?: string;
  updatedAt?: string;
  error?: string;
}

export interface AppStateSummary {
  platforms: PlatformSummary[];
  currentMode: SyncModeId;
  preview: {
    previewId?: string;
    generatedAt?: string;
    buckets: PreviewBucketSummary[];
    byTarget?: Partial<Record<PlatformKey, Record<string, number>>>;
    nextAction: string;
  };
  autoSync: AutoSyncSummary;
  recentActivity: ActivityEntry[];
  aiConfigured: boolean;
  barkConfigured: boolean;
  authEnabled: boolean;
  version?: string;
  latestRun?: {
    status: string;
    dryRun?: boolean;
    addRequested?: number;
    addSucceeded?: number;
    removeRequested?: number;
    updatedAt?: string;
  } | null;
  baseline?: {
    saved: boolean;
    updatedAt?: string;
    tracks?: number;
  };
}

export interface AuthSessionState {
  authRequired: boolean;
  authenticated: boolean;
  authEnabled: boolean;
  message?: string;
}

export interface ConnectionActionResult {
  message: string;
}

export interface ConnectionPollStatus extends ConnectionActionResult {
  code: string;
  done: boolean;
  waiting: boolean;
  count?: number;
}

export interface SyncModeResult extends ConnectionActionResult {
  mode: SyncModeId;
}

export interface AppleTokenResult extends ConnectionActionResult {
  configured: boolean;
  verified?: boolean;
  tracks?: number;
  expiresAt?: string;
  source?: string;
}

export interface QQQrCheckResult extends ConnectionActionResult {
  status?: ConnectionPollStatus;
}

export interface QQQrSession extends ConnectionActionResult {
  key: string;
  images: {
    qq?: string;
    wechat?: string;
  };
  expiresAt: string;
  status: ConnectionPollStatus;
}

export interface QQHealthResult extends ConnectionActionResult {
  ok: boolean;
  status: string;
  checkedAt?: string;
  accountLabel?: string;
  playlistName?: string;
  songCount?: number;
  writable?: boolean;
}

export interface QQPlaylistSummary {
  index: number;
  name: string;
  dirid: string;
  tid: string;
  dissid: string;
  id: string;
  songCount: number;
  listenCount: number;
  isLiked: boolean;
}

export interface QQPlaylistsResult extends ConnectionActionResult {
  playlists: QQPlaylistSummary[];
}

export interface TrackSummary {
  platform?: PlatformKey | string;
  id?: string;
  mid?: string;
  title: string;
  artist: string;
  album?: string;
  durationMs?: number | null;
  isrc?: string | null;
  songType?: number | null;
  artworkUrl?: string;
  playable?: boolean;
  qualityTier?: QualityTier;
  qualityLabel?: string;
  fileSizeText?: string;
  hasAtmos?: boolean;
  hasHiRes?: boolean;
  hasMaster?: boolean;
  hasGalaxy?: boolean;
  hasLossless?: boolean;
  versionLabel?: string;
}

export type TrackMediaRole = 'source' | 'target' | 'candidate' | 'resolved' | 'alternative';

export interface TrackMediaAlignment {
  status: 'aligned' | 'not_aligned' | 'unavailable';
  method: string;
  confidence: number | null;
  offsetFromSourceSeconds: number;
  sourceStartSeconds: number;
  targetStartSeconds: number;
  overlapSeconds: number;
  maxPreviewSeconds: number;
  reason?: string;
}

export interface TrackMediaResult {
  previewId: string;
  operationId: string;
  role: TrackMediaRole;
  alternativeIndex?: number | null;
  track: TrackSummary;
  media: {
    artworkUrl: string;
    previewUrl: string;
    playable: boolean;
    reason?: string;
    expiresAt?: string;
    maxPreviewSeconds: number;
    alignment?: TrackMediaAlignment | null;
  };
}

export interface AddDecisionSummary {
  action: AdditionDecisionAction | string;
  alternativeIndex?: number | null;
  batchId?: string;
  decidedAt?: string;
}

export interface IdentityDecisionSummary {
  action: IdentityDecisionAction | string;
  decidedAt?: string;
  originalReason?: string;
}

export interface AddAiReviewSummary {
  batchId?: string;
  model?: string;
  reviewedAt?: string;
  recommendedAction: 'add' | 'skip' | 'needs_human' | string;
  relation: 'same_recording' | 'same_song_different_version' | 'different_song' | 'uncertain' | string;
  confidence: number;
  reason?: string;
  guarded: boolean;
}

export interface PreviewTrackItem {
  id: string;
  bucket: PreviewBucketId;
  action: string;
  status: string;
  destructive: boolean;
  title: string;
  artist: string;
  album?: string;
  artworkUrl?: string;
  sourceTrack?: TrackSummary | null;
  targetTrack?: TrackSummary | null;
  sourcePlatforms: PlatformKey[];
  targetPlatforms: PlatformKey[];
  reason?: string;
  message?: string;
  blockedReason?: string;
  evidence: string[];
  score?: number | null;
  resolvedTarget?: TrackSummary | null;
  candidateTarget?: TrackSummary | null;
  alternatives: TrackSummary[];
  resolution?: {
    reason?: string;
    message?: string;
  } | null;
  addDecision?: AddDecisionSummary | null;
  identityDecision?: IdentityDecisionSummary | null;
  aiReview?: AddAiReviewSummary | null;
  tombstoneKey?: string;
  tombstoneAction?: string;
}

export interface AddResolutionSummary {
  resolvedAt?: string;
  total: number;
  resolved: number;
  review: number;
  notFound: number;
  skipped: number;
}

export interface SyncPreviewDetails {
  previewId: string;
  generatedAt?: string;
  mode: SyncModeId;
  bucket: PreviewBucketId | 'all';
  target?: PlatformKey | '';
  buckets: PreviewBucketSummary[];
  byTarget?: Partial<Record<PlatformKey, Record<string, number>>>;
  total: number;
  nextCursor?: string | null;
  items: PreviewTrackItem[];
  addResolution?: AddResolutionSummary | null;
}

export interface SyncCheckResult {
  previewId: string;
  generatedAt?: string;
  mode: SyncModeId;
  buckets: PreviewBucketSummary[];
  nextAction: string;
}

export interface ResolveAdditionsResult {
  preview: SyncPreviewDetails;
  addResolution?: AddResolutionSummary | null;
}

export interface AdditionDecisionResult {
  previewId: string;
  generatedAt?: string;
  buckets: PreviewBucketSummary[];
  requested?: number;
  changed?: number;
}

export interface IdentityDecisionResult {
  previewId: string;
  action: string;
  resolutionOperationIds: string[];
  preview: SyncPreviewDetails;
}

export interface ReviewAdditionsResult {
  batchId?: string;
  model?: string;
  changed: number;
  summary: {
    total: number;
    add: number;
    skip: number;
    needsHuman: number;
    guarded: number;
  };
  preview: SyncPreviewDetails;
}

export interface AiExplainResult {
  explanation: string;
  model?: string;
  confidence?: number | null;
  recommendation?: string;
  evidence: string[];
}

export interface DeleteConfirmationResult {
  confirmationId?: string;
  confirmed: number;
  operationIds: string[];
}

export interface ExecutionActionSummary {
  requested: number;
  succeeded: number;
  failed: number;
  skipped: number;
}

export interface SyncExecutionResult {
  dryRun: boolean;
  status?: string;
  action?: string;
  add?: ExecutionActionSummary;
  remove?: ExecutionActionSummary;
  backup?: SyncBackupSummary | null;
  message?: string;
}

export interface SyncBackupTargetSummary {
  target: string;
  fetchedAt?: string;
  count: number;
  restorable: number;
  checksum: string;
}

export interface SyncBackupSummary {
  id: string;
  createdAt?: string;
  previewId?: string;
  policy?: string;
  reason?: string;
  targets: SyncBackupTargetSummary[];
  integrity: {
    ok: boolean;
    targets: string[];
    errors: string[];
  };
}

export interface SyncRestorePlanSummary {
  targetCount: number;
  backupTracks: number;
  missing: number;
  unrestorable: number;
}

export interface SyncBackupStateResult {
  version: number;
  updatedAt?: string;
  backups: SyncBackupSummary[];
}

export interface SyncBackupCreateResult {
  backup: SyncBackupSummary;
  updatedAt?: string;
  retained: number;
}

export interface SyncBackupRestoreResult {
  dryRun: boolean;
  backup: SyncBackupSummary;
  confirmationText: string;
  plan: SyncRestorePlanSummary;
  message?: string;
}

export interface AutoSyncRunSummary {
  id: string;
  trigger: string;
  status: string;
  startedAt?: string;
  completedAt?: string;
  dryRun: boolean;
  message?: string;
  preview: {
    willAdd?: number;
    needsConfirmation?: number;
    mayDelete?: number;
  };
  additions: {
    requested?: number;
    succeeded?: number;
    failed?: number;
    blocked?: number;
  };
  deletionSignals: number;
  error?: string;
}

export interface AutoSyncStateResult {
  automation: AutoSyncSummary;
  history: AutoSyncRunSummary[];
  run?: AutoSyncRunSummary | null;
  message?: string;
}

export interface QualityAuditTrack {
  id: string;
  mid?: string;
  title: string;
  artist: string;
  album?: string;
  artworkUrl?: string;
  durationMs?: number | null;
  qualityTier: QualityTier;
  qualityLabel?: string;
  playable: boolean;
  upgradeCandidate?: {
    id?: string;
    mid?: string;
    title: string;
    artist: string;
    album?: string;
    qualityTier: QualityTier;
    qualityLabel?: string;
    durationMs?: number | null;
  } | null;
}

export interface QualityAuditResult {
  generatedAt?: string;
  playlistName?: string;
  summary: QualitySummary;
  unplayable: QualityAuditTrack[];
  upgradable: QualityAuditTrack[];
  scannedAt?: string;
}

export interface QualityScanResult {
  scanned: number;
  upgradesFound: number;
  audit: QualityAuditResult;
  message?: string;
}

export interface BarkEventPrefs {
  authExpired: boolean;
  syncAdded: boolean;
  needsAttention: boolean;
  syncFailed: boolean;
}

export interface BarkSettings {
  enabled: boolean;
  configured: boolean;
  maskedUrl: string;
  source?: 'file' | 'env' | 'none' | string;
  events: BarkEventPrefs;
  updatedAt?: string;
}

export interface BarkTestResult {
  ok: boolean;
  message: string;
  sentAt?: string;
}

export interface AiProviderConfig {
  provider: 'openai-compatible' | 'deepseek' | 'openai' | string;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  apiKeySource?: 'file' | 'env' | 'none' | string;
  configured: boolean;
  batchSize: number;
  thinking: boolean;
  updatedAt?: string;
}

export interface AiProviderTestResult {
  ok: boolean;
  checkedAt?: string;
  model?: string;
  message?: string;
  latencyMs?: number;
}

export interface ReleaseCheckResult {
  currentVersion: string;
  latestVersion?: string;
  hasUpdate: boolean;
  releaseUrl?: string;
  checkedAt?: string;
  message?: string;
}
