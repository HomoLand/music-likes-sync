import { Headphones, LoaderCircle, RefreshCcw, ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  ApiRequestError,
  applyAdditionDecision,
  applyIdentityDecision,
  applyTombstoneDecision,
  AuthRequiredError,
  confirmDeletions,
  executeAdditions,
  executeDeletions,
  fetchAppState,
  fetchSyncPreview,
  fetchSyncProgress,
  logoutAccessSession,
  resolveAdditions,
  reviewAdditionCandidates,
  runAutoSync,
  runSyncCheck,
} from '../api/client';
import type {
  AdditionDecisionAction,
  AppStateSummary,
  IdentityDecisionAction,
  PlatformKey,
  PreviewBucketId,
  ReviewTabId,
  SyncPreviewDetails,
  SyncProgressState,
  TombstoneAction,
} from '../api/types';
import { AuthGate } from '../components/AuthGate';
import { AlbumArtwork, routeIcons, StatusPill } from '../components/MusicVisuals';
import type { AuditionPlaybackState } from '../components/VersionAuditionPanel';
import { ConnectScreen } from '../screens/ConnectScreen';
import { ReviewQueueScreen } from '../screens/ReviewQueueScreen';
import { SettingsScreen } from '../screens/SettingsScreen';
import { SyncCenterScreen } from '../screens/SyncCenterScreen';
import { errorMessage, formatCount, platformLabel } from '../utils/format';
import { hashForRoute, routeFromHash, routes, type RouteId } from './routes';

const SCREEN_META: Record<RouteId, { title: string; description: string }> = {
  overview: {
    title: '同步中心',
    description: 'Apple Music 红心 → QQ 音乐（ET5T 车机音质优先），安全自动同步。',
  },
  review: {
    title: '曲目复核与音质',
    description: '复核差异、30 秒对齐试听对比、确认取消红心与检查车机高音质占比。',
  },
  connect: {
    title: '平台连接',
    description: '管理 Apple Music 与 QQ 音乐登录会话，凭据仅保存于本机。',
  },
  settings: {
    title: '自动化与设置',
    description: '配置定时同步、ET5T 音质偏好、Bark 通知、AI 模型与删前恢复点。',
  },
};

const MUSIC_ASSET_BASE = `${import.meta.env.BASE_URL}assets/music`;
const PAGE_STEP = 30;

export function App() {
  const [activeRoute, setActiveRoute] = useState<RouteId>(() => initialRoute());
  const [authRequired, setAuthRequired] = useState(false);
  const [authMessage, setAuthMessage] = useState('');

  const [appState, setAppState] = useState<AppStateSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [reviewTab, setReviewTab] = useState<ReviewTabId>('needs_confirmation');
  const [directionFilter, setDirectionFilter] = useState<'' | PlatformKey>('');
  const [previewDetails, setPreviewDetails] = useState<SyncPreviewDetails | null>(null);
  const [loadedLimit, setLoadedLimit] = useState(PAGE_STEP);

  const [syncBusy, setSyncBusy] = useState(false);
  const [syncMessage, setSyncMessage] = useState('');
  const [syncError, setSyncError] = useState('');

  const [progress, setProgress] = useState<SyncProgressState | null>(null);
  const [progressPolling, setProgressPolling] = useState(false);

  const [auditionPlayback, setAuditionPlayback] = useState<AuditionPlaybackState | null>(null);

  const activeBucketRef = useRef<PreviewBucketId>('needs_confirmation');
  const directionFilterRef = useRef<'' | PlatformKey>('');
  const loadedLimitRef = useRef(PAGE_STEP);

  useEffect(() => {
    if (reviewTab !== 'quality_audit') activeBucketRef.current = reviewTab;
  }, [reviewTab]);

  useEffect(() => {
    directionFilterRef.current = directionFilter;
  }, [directionFilter]);

  useEffect(() => {
    loadedLimitRef.current = loadedLimit;
  }, [loadedLimit]);

  const handleApiError = useCallback((err: unknown) => {
    if (err instanceof AuthRequiredError) {
      setAuthRequired(true);
      setAuthMessage(err.message);
      return true;
    }
    return false;
  }, []);

  const loadPreview = useCallback(async (
    bucket: PreviewBucketId,
    limit = loadedLimitRef.current,
    targetOverride?: '' | PlatformKey,
  ) => {
    const effectiveTarget = targetOverride === undefined ? directionFilterRef.current : targetOverride;
    try {
      const targetCount = Math.max(PAGE_STEP, limit);
      const firstPageSize = Math.min(100, targetCount);
      let data = await fetchSyncPreview({
        bucket,
        limit: firstPageSize,
        target: effectiveTarget || undefined,
      });
      if (targetCount > firstPageSize && data.nextCursor) {
        const merged = [...data.items];
        while (merged.length < targetCount && data.nextCursor) {
          const nextPage = await fetchSyncPreview({
            previewId: data.previewId || undefined,
            bucket,
            target: effectiveTarget || undefined,
            limit: Math.min(100, targetCount - merged.length),
            cursor: data.nextCursor,
          });
          if (!nextPage.items.length || nextPage.previewId !== data.previewId) break;
          merged.push(...nextPage.items);
          data = { ...nextPage, items: merged };
        }
      }
      setPreviewDetails(data);
      setAppState((curr) => (curr
        ? {
          ...curr,
          preview: {
            ...curr.preview,
            previewId: data.previewId || curr.preview.previewId,
            generatedAt: data.generatedAt || curr.preview.generatedAt,
            buckets: data.buckets,
            byTarget: data.byTarget || curr.preview.byTarget,
          },
        }
        : curr));
    } catch (err) {
      if (handleApiError(err)) return;
      setPreviewDetails(null);
    }
  }, [handleApiError]);

  const refreshState = useCallback(async (alsoPreview = true) => {
    try {
      const state = await fetchAppState();
      setAuthRequired(false);
      setAppState(state);
      setLoadError('');
      if (alsoPreview && activeRoute === 'review' && reviewTab !== 'quality_audit') {
        if (state.preview.previewId) {
          await loadPreview(reviewTab, loadedLimitRef.current);
        } else {
          setPreviewDetails(null);
        }
      }
    } catch (err) {
      if (handleApiError(err)) return;
      setLoadError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [activeRoute, handleApiError, loadPreview, reviewTab]);

  // Initial load
  useEffect(() => {
    void refreshState(false);
  }, []);

  // Sync hash changes & legacy redirects
  useEffect(() => {
    const syncFromHash = () => {
      const parsed = routeFromHash(window.location.hash);
      if (parsed.redirectHash) {
        window.history.replaceState(null, '', parsed.redirectHash);
      }
      setActiveRoute(parsed.route);
    };
    window.addEventListener('hashchange', syncFromHash);
    window.addEventListener('popstate', syncFromHash);
    return () => {
      window.removeEventListener('hashchange', syncFromHash);
      window.removeEventListener('popstate', syncFromHash);
    };
  }, []);

  const hasAppState = appState !== null;
  const currentPreviewId = appState?.preview.previewId || '';

  // Load preview automatically when entering review screen, switching tabs, or receiving a new preview
  useEffect(() => {
    if (activeRoute !== 'review' || reviewTab === 'quality_audit' || authRequired) return;
    if (!hasAppState) return;
    if (!currentPreviewId) {
      setPreviewDetails(null);
      return;
    }
    void loadPreview(reviewTab, PAGE_STEP);
  }, [activeRoute, reviewTab, authRequired, hasAppState, currentPreviewId, loadPreview]);

  // Global 800ms progress polling during active tasks
  useEffect(() => {
    if (!progressPolling && !syncBusy) return undefined;
    let cancelled = false;
    let sawActive = false;

    const poll = async () => {
      try {
        const next = await fetchSyncProgress();
        if (cancelled) return;
        if (next.active) {
          sawActive = true;
          setProgress(next);
        } else if (sawActive || !syncBusy) {
          setProgress(null);
          setProgressPolling(false);
          return;
        }
      } catch {
        // Ignore transient poll errors
      }
      if (!cancelled) {
        timer = window.setTimeout(() => void poll(), 800);
      }
    };

    let timer = window.setTimeout(() => void poll(), 350);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [progressPolling, syncBusy]);

  const navigateTo = useCallback((route: RouteId) => {
    const targetHash = hashForRoute(route);
    if (window.location.hash !== targetHash) {
      window.history.pushState(null, '', targetHash);
    }
    setActiveRoute(route);
  }, []);

  const openReviewTab = useCallback((tab: ReviewTabId) => {
    setReviewTab(tab);
    setLoadedLimit(PAGE_STEP);
    loadedLimitRef.current = PAGE_STEP;
    navigateTo('review');
  }, [navigateTo]);

  // Derived badge counts
  const reviewBadgeCount = useMemo(() => {
    const buckets = appState?.preview.buckets || [];
    const confirm = buckets.find((b) => b.id === 'needs_confirmation')?.count || 0;
    const del = buckets.find((b) => b.id === 'may_delete')?.count || 0;
    return confirm + del;
  }, [appState]);

  const connectIssue = useMemo(() => {
    if (!appState) return null;
    const hasExpired = appState.platforms.some((p) => p.status === 'expired');
    if (hasExpired) return 'danger';
    const hasDisconnected = appState.platforms.some((p) => p.status !== 'connected');
    if (hasDisconnected) return 'warning';
    return null;
  }, [appState]);

  // ---------------- Sync Actions ----------------

  async function handleRunSyncNow() {
    const isBidirectional = appState?.currentMode === 'union_convergence';
    setSyncBusy(true);
    setProgressPolling(true);
    setSyncError('');
    setSyncMessage(isBidirectional ? '正在执行 Apple Music ↔ QQ 音乐双向同步...' : '正在执行 Apple Music → QQ 音乐完整同步...');
    try {
      const res = await runAutoSync({ dryRun: false });
      await refreshState(false);
      setSyncMessage(res.message || '同步已完成。');
    } catch (err) {
      if (!handleApiError(err)) setSyncError(errorMessage(err));
      setSyncMessage('');
    } finally {
      setSyncBusy(false);
    }
  }

  async function handleRunCheckOnly() {
    setSyncBusy(true);
    setProgressPolling(true);
    setSyncError('');
    setSyncMessage('正在检查 Apple Music 与 QQ 音乐差异...');
    try {
      const res = await runSyncCheck();
      const preferredTab: ReviewTabId = pickInitialTab(res.buckets);
      const sameView = activeRoute === 'review' && preferredTab === reviewTab && res.previewId === currentPreviewId;
      setDirectionFilter('');
      directionFilterRef.current = '';
      setReviewTab(preferredTab);
      setLoadedLimit(PAGE_STEP);
      loadedLimitRef.current = PAGE_STEP;
      await refreshState(false);
      if (sameView && preferredTab !== 'quality_audit') {
        await loadPreview(preferredTab, PAGE_STEP, '');
      }
      setSyncMessage('差异预览已生成。');
      navigateTo('review');
    } catch (err) {
      if (!handleApiError(err)) setSyncError(errorMessage(err));
      setSyncMessage('');
    } finally {
      setSyncBusy(false);
    }
  }

  function handleChangeReviewTab(tab: ReviewTabId) {
    setReviewTab(tab);
    setLoadedLimit(PAGE_STEP);
    loadedLimitRef.current = PAGE_STEP;
    setSyncError('');
    setSyncMessage('');
    if (tab !== 'quality_audit' && !currentPreviewId) {
      setPreviewDetails(null);
    }
  }

  function handleChangeDirectionFilter(nextTarget: '' | PlatformKey) {
    setDirectionFilter(nextTarget);
    directionFilterRef.current = nextTarget;
    setLoadedLimit(PAGE_STEP);
    loadedLimitRef.current = PAGE_STEP;
    setSyncError('');
    setSyncMessage('');
    if (reviewTab !== 'quality_audit' && currentPreviewId) {
      void loadPreview(reviewTab, PAGE_STEP, nextTarget);
    }
  }

  async function handleModeChanged() {
    setDirectionFilter('');
    directionFilterRef.current = '';
    setPreviewDetails(null);
    setLoadedLimit(PAGE_STEP);
    loadedLimitRef.current = PAGE_STEP;
    setSyncError('');
    setSyncMessage('');
    await refreshState(false);
  }

  async function handleLoadMore() {
    if (reviewTab === 'quality_audit' || syncBusy) return;
    const cursor = previewDetails?.nextCursor || null;
    if (!cursor) {
      const nextLimit = Math.min(100, loadedLimit + PAGE_STEP);
      setSyncBusy(true);
      setSyncError('');
      try {
        await loadPreview(reviewTab, nextLimit);
        setLoadedLimit(nextLimit);
        loadedLimitRef.current = nextLimit;
      } finally {
        setSyncBusy(false);
      }
      return;
    }
    setSyncBusy(true);
    setSyncError('');
    try {
      const page = await fetchSyncPreview({
        previewId: previewDetails?.previewId || undefined,
        bucket: reviewTab,
        target: directionFilterRef.current || undefined,
        limit: PAGE_STEP,
        cursor,
      });
      setPreviewDetails((prev) => {
        if (!prev || prev.bucket !== page.bucket || prev.previewId !== page.previewId) {
          setLoadedLimit(page.items.length || PAGE_STEP);
          loadedLimitRef.current = page.items.length || PAGE_STEP;
          return page;
        }
        const seen = new Set(prev.items.map((item) => item.id));
        const merged = [...prev.items, ...page.items.filter((item) => !seen.has(item.id))];
        const nextLimit = merged.length;
        setLoadedLimit(nextLimit);
        loadedLimitRef.current = nextLimit;
        return {
          ...page,
          items: merged,
        };
      });
    } catch (err) {
      if (handleApiError(err)) return;
      const msg = errorMessage(err);
      if (msg.includes('同步预览已更新')) {
        setLoadedLimit(PAGE_STEP);
        loadedLimitRef.current = PAGE_STEP;
        await loadPreview(reviewTab, PAGE_STEP);
        setSyncError('同步预览已更新，已重新加载最新列表，请重新核对勾选项。');
      } else {
        setSyncError(msg);
      }
    } finally {
      setSyncBusy(false);
    }
  }

  async function handleResolveAdditions(operationIds?: string[], refresh = false) {
    const bucket = activeBucketRef.current;
    const activeTarget = directionFilterRef.current;
    setSyncBusy(true);
    setProgressPolling(true);
    setSyncError('');
    setSyncMessage(
      activeTarget === 'apple'
        ? '正在检索 Apple Music 目录候选...'
        : activeTarget === 'qq'
          ? '正在检索 QQ 音乐高音质官方候选...'
          : '正在检索目标平台高音质候选...',
    );
    try {
      await resolveAdditions({
        bucket,
        operationIds,
        targets: activeTarget ? [activeTarget] : undefined,
        resolveLimit: operationIds?.length || 50,
        searchLimit: 12,
        previewLimit: loadedLimitRef.current,
        refresh,
      });
      await loadPreview(bucket, loadedLimitRef.current);
      setSyncMessage('已更新候选匹配结果。');
    } catch (err) {
      if (!handleApiError(err)) setSyncError(errorMessage(err));
      setSyncMessage('');
    } finally {
      setSyncBusy(false);
    }
  }

  async function handleReviewWithAi(operationIds?: string[]) {
    const bucket = activeBucketRef.current;
    setSyncBusy(true);
    setProgressPolling(true);
    setSyncError('');
    setSyncMessage('正在请求 AI 复核当前页曲目...');
    try {
      const res = await reviewAdditionCandidates({
        operationIds,
        bucket,
        previewLimit: loadedLimitRef.current,
      });
      setPreviewDetails(res.preview);
      setSyncMessage(`AI 复核完成：建议采用 ${res.summary.add}，建议跳过 ${res.summary.skip}，仍需人工 ${res.summary.needsHuman}。`);
    } catch (err) {
      if (!handleApiError(err)) setSyncError(errorMessage(err));
      setSyncMessage('');
    } finally {
      setSyncBusy(false);
    }
  }

  async function handleApplyAdditionDecision(
    operationId: string,
    action: AdditionDecisionAction,
    alternativeIndex?: number,
  ) {
    const bucket = activeBucketRef.current;
    const previewId = previewDetails?.previewId || appState?.preview.previewId || '';
    setSyncBusy(true);
    setSyncError('');
    try {
      await applyAdditionDecision({ previewId, operationId, action, alternativeIndex });
      await loadPreview(bucket, loadedLimitRef.current);
      setSyncMessage(action === 'skip' ? '已标记为跳过。' : '已选择并采用该版本。');
    } catch (err) {
      if (!handleApiError(err)) setSyncError(errorMessage(err));
    } finally {
      setSyncBusy(false);
    }
  }

  async function handleApplyIdentityDecision(operationId: string, action: IdentityDecisionAction) {
    const bucket = activeBucketRef.current;
    const previewId = previewDetails?.previewId || appState?.preview.previewId || '';
    setSyncBusy(true);
    setSyncError('');
    try {
      await applyIdentityDecision({
        previewId,
        operationId,
        action,
        bucket,
        previewLimit: Math.min(100, loadedLimitRef.current),
      });
      await loadPreview(bucket, loadedLimitRef.current);
      setSyncMessage(action === 'keep' ? '已保留 QQ 现有版本。' : '已标记替换为 Apple 对应版本。');
    } catch (err) {
      if (!handleApiError(err)) setSyncError(errorMessage(err));
    } finally {
      setSyncBusy(false);
    }
  }

  async function handleApplyTombstoneDecision(input: {
    tombstoneKey: string;
    operationId?: string;
    action: TombstoneAction;
  }) {
    const bucket = activeBucketRef.current;
    const previewId = previewDetails?.previewId || appState?.preview.previewId || '';
    setSyncBusy(true);
    setSyncError('');
    try {
      const res = await applyTombstoneDecision({ ...input, previewId, platform: 'qq' });
      await loadPreview(bucket, loadedLimitRef.current);
      setSyncMessage(res.message);
    } catch (err) {
      if (!handleApiError(err)) setSyncError(errorMessage(err));
    } finally {
      setSyncBusy(false);
    }
  }

  async function handleExecuteAdditions(dryRun: boolean) {
    const activeTarget = directionFilterRef.current;
    const previewId = previewDetails?.previewId || appState?.preview.previewId || undefined;
    const targetPhrase = activeTarget === 'apple'
      ? 'Apple Music'
      : activeTarget === 'qq'
        ? 'QQ 音乐'
        : (appState?.currentMode === 'union_convergence' ? '双向目标平台' : 'QQ 音乐');
    setSyncBusy(true);
    setProgressPolling(true);
    setSyncError('');
    setSyncMessage(dryRun ? `正在模拟检查 ${targetPhrase} 新增写入...` : `正在将待补齐曲目写入 ${targetPhrase}...`);
    try {
      const res = await executeAdditions({
        previewId,
        targets: activeTarget ? [activeTarget] : undefined,
        dryRun,
      });
      await refreshState(true);
      const requested = res.add?.requested ?? 0;
      const succeeded = res.add?.succeeded ?? 0;
      const failed = res.add?.failed ?? 0;
      if (!dryRun && res.status === 'failed') {
        setSyncError(res.message || `新增写入失败（失败 ${formatCount(failed || requested)} 首），请检查平台登录状态。`);
        setSyncMessage('');
      } else if (!dryRun && res.status === 'partial') {
        const failedDetail = failed > 0 ? `，未确认 ${formatCount(failed)} 首` : '，部分目标平台写入失败，请检查登录状态';
        setSyncError(res.message || `部分新增完成：已提交 ${formatCount(succeeded)} 首${failedDetail}。`);
        setSyncMessage('');
      } else {
        setSyncMessage(
          res.message
          || (dryRun
            ? `模拟检查完成：预计新增 ${formatCount(requested)} 首，未修改歌单。`
            : `已提交同步 ${formatCount(succeeded)} 首到 ${targetPhrase}。`),
        );
      }
    } catch (err) {
      if (handleApiError(err)) return;
      if (err instanceof ApiRequestError && err.status === 409) {
        await refreshState(true);
        setSyncError(err.message || '当前预览已过期，已自动刷新最新差异列表，请重新核对后再执行。');
      } else {
        setSyncError(errorMessage(err));
      }
      setSyncMessage('');
    } finally {
      setSyncBusy(false);
    }
  }

  async function handleConfirmAndExecuteDeletions(operationIds: string[]): Promise<boolean> {
    const previewId = previewDetails?.previewId || appState?.preview.previewId || '';
    if (!previewId || !operationIds.length) return false;
    setSyncBusy(true);
    setProgressPolling(true);
    setSyncError('');
    setSyncMessage('正在创建恢复点并从 QQ「我喜欢」移除所选曲目...');
    try {
      const confirmation = await confirmDeletions({
        previewId,
        targets: ['qq'],
        operationIds,
        confirmed: true,
      });
      const res = await executeDeletions({
        previewId,
        confirmationId: confirmation.confirmationId,
        targets: ['qq'],
        operationIds,
        dryRun: false,
      });
      await refreshState(true);
      const removed = res.remove?.succeeded ?? 0;
      const failed = res.remove?.failed ?? 0;
      if (res.status === 'failed') {
        setSyncError(res.message || `移除失败（未能移除 ${formatCount(failed || operationIds.length)} 首），已保留恢复点。`);
        setSyncMessage('');
        return false;
      }
      if (res.status === 'partial') {
        setSyncError(res.message || `部分移除完成：已移除 ${formatCount(removed)} 首，仍残留 ${formatCount(failed)} 首。`);
        setSyncMessage('');
        return true;
      }
      setSyncMessage(`已安全移除 ${formatCount(removed)} 首（执行前已自动创建恢复点）。`);
      return true;
    } catch (err) {
      if (!handleApiError(err)) setSyncError(errorMessage(err));
      setSyncMessage('');
      return false;
    } finally {
      setSyncBusy(false);
    }
  }

  async function handleLogout() {
    await logoutAccessSession();
    setAuthRequired(true);
    setAuthMessage('已退出登录。');
  }

  if (authRequired) {
    return (
      <AuthGate
        initialMessage={authMessage}
        onUnlocked={() => {
          setAuthRequired(false);
          setAuthMessage('');
          setLoading(true);
          void refreshState(false);
        }}
      />
    );
  }

  const isBidirectional = appState?.currentMode === 'union_convergence';
  const meta = activeRoute === 'overview'
    ? {
      title: SCREEN_META.overview.title,
      description: isBidirectional
        ? 'Apple Music ↔ QQ 音乐双向红心只增不删（ET5T 车机音质优先），安全自动同步。'
        : SCREEN_META.overview.description,
    }
    : SCREEN_META[activeRoute];
  const apple = appState?.platforms.find((p) => p.key === 'apple');
  const qq = appState?.platforms.find((p) => p.key === 'qq');

  return (
    <div className="app-shell" data-testid="react-app-shell">
      {/* Left Sidebar (collapses to clean top/bottom nav on mobile) */}
      <aside className="side-nav" aria-label="主导航">
        <button className="brand-block" onClick={() => navigateTo('overview')} type="button">
          <img alt="" className="brand-mark" src={`${MUSIC_ASSET_BASE}/brand-ls.webp`} />
          <div className="brand-copy">
            <strong>Likes Sync</strong>
            <small>{isBidirectional ? 'Apple ↔ QQ 双向' : 'Apple → QQ 车机'}</small>
          </div>
        </button>

        <nav className="nav-list">
          {routes.map((route) => {
            const Icon = routeIcons[route.id];
            const active = activeRoute === route.id;
            return (
              <button
                className={active ? 'nav-item active' : 'nav-item'}
                data-testid={`react-nav-${route.id === 'review' ? 'preview' : route.id}`}
                key={route.id}
                onClick={() => navigateTo(route.id)}
                type="button"
              >
                <Icon size={18} strokeWidth={2} />
                <span className="nav-label">{route.label}</span>
                {route.id === 'review' && reviewBadgeCount > 0 ? (
                  <span className="nav-badge">{formatCount(reviewBadgeCount)}</span>
                ) : null}
                {route.id === 'connect' && connectIssue ? (
                  <span className={`nav-dot ${connectIssue}`} aria-label="平台需要关注" />
                ) : null}
              </button>
            );
          })}
        </nav>

        <div className="sidebar-footer">
          {/* Dual real platform status card */}
          <div className="sidebar-platforms">
            <div className="sidebar-platform-row">
              <span className="platform-dot-wrap">
                <i className={`status-dot ${dotClass(apple?.status)}`} />
                <span>Apple Music</span>
              </span>
              <strong>{formatCount(apple?.tracks)} 首</strong>
            </div>
            <div className="sidebar-platform-row">
              <span className="platform-dot-wrap">
                <i className={`status-dot ${dotClass(qq?.status)}`} />
                <span>QQ 音乐</span>
              </span>
              <strong>{formatCount(qq?.tracks)} 首</strong>
            </div>
          </div>

          {/* Compact mini audio bar (active only when auditioning) */}
          {auditionPlayback ? (
            <div className="sidebar-player active" data-testid="react-sidebar-player">
              <div className="sidebar-player-row">
                <AlbumArtwork size="sm" src={auditionPlayback.artworkUrl} title={auditionPlayback.title} />
                <div className="sidebar-player-info">
                  <strong data-testid="react-sidebar-player-title">{auditionPlayback.title}</strong>
                  <small>{platformLabel(auditionPlayback.platform)} · {Math.round(auditionPlayback.elapsedSeconds)}/{Math.round(auditionPlayback.limitSeconds)}s</small>
                </div>
              </div>
              <div className="sidebar-player-bar">
                <i
                  style={{
                    width: `${Math.min(100, (auditionPlayback.elapsedSeconds / Math.max(1, auditionPlayback.limitSeconds)) * 100)}%`,
                  }}
                />
              </div>
            </div>
          ) : (
            <div className="sidebar-player-hint" data-testid="react-sidebar-player">
              <Headphones size={13} />
              <span>在曲目复核中可试听对比</span>
            </div>
          )}
        </div>
      </aside>

      {/* Main Content Surface */}
      <main className="main-surface">
        <div className="main-container">
          <header className="top-bar">
            <div className="top-bar-status">
              <StatusPill tone={loadError ? 'danger' : 'success'}>
                <ShieldCheck size={13} />
                {loading ? '读取中' : loadError ? '服务异常' : '本地保护已开启'}
              </StatusPill>
            </div>
            <div className="top-bar-actions">
              <button
                className="ghost-button compact"
                disabled={loading}
                onClick={() => void refreshState(true)}
                type="button"
              >
                <RefreshCcw size={14} className={loading ? 'spin' : ''} />
                刷新
              </button>
            </div>
          </header>

          {/* Global live progress bar */}
          {progress?.active ? (
            <div className="global-progress-bar" data-testid="react-global-progress" role="status">
              <div className="progress-head">
                <span className="progress-title">
                  <LoaderCircle className="spin" size={15} />
                  <strong>{progress.title}</strong>
                  {progress.phase ? <span className="progress-phase">· {progress.phase}</span> : null}
                </span>
                <span className="progress-numbers">
                  {progress.total > 0 ? `${formatCount(progress.done)} / ${formatCount(progress.total)}` : '处理中'}
                </span>
              </div>
              <div className="progress-track">
                <i
                  className={progress.total > 0 ? '' : 'indeterminate'}
                  style={progress.total > 0 ? { width: `${Math.min(100, (progress.done / progress.total) * 100)}%` } : undefined}
                />
              </div>
              {progress.current ? <small className="progress-current">{progress.current}</small> : null}
            </div>
          ) : null}

          <section className="page-header">
            <h1>{meta.title}</h1>
            <p>{meta.description}</p>
          </section>

          {loadError ? (
            <div className="inline-feedback error" role="alert">
              无法连接本地服务：{loadError}
            </div>
          ) : null}

          {activeRoute === 'overview' ? (
            <SyncCenterScreen
              appState={appState}
              loading={loading}
              onOpenConnect={() => navigateTo('connect')}
              onOpenReview={openReviewTab}
              onOpenSettings={() => navigateTo('settings')}
              onRunCheckOnly={() => void handleRunCheckOnly()}
              onRunSyncNow={() => void handleRunSyncNow()}
              syncBusy={syncBusy}
              syncError={syncError}
              syncMessage={syncMessage}
            />
          ) : null}

          {activeRoute === 'review' ? (
            <ReviewQueueScreen
              activeTab={reviewTab}
              appState={appState}
              directionFilter={directionFilter}
              loadedLimit={loadedLimit}
              onApplyAdditionDecision={(id, action, altIdx) => void handleApplyAdditionDecision(id, action, altIdx)}
              onApplyIdentityDecision={(id, action) => void handleApplyIdentityDecision(id, action)}
              onApplyTombstoneDecision={(input) => void handleApplyTombstoneDecision(input)}
              onAuditionPlaybackChange={setAuditionPlayback}
              onChangeDirectionFilter={handleChangeDirectionFilter}
              onChangeTab={(tab) => void handleChangeReviewTab(tab)}
              onConfirmAndExecuteDeletions={handleConfirmAndExecuteDeletions}
              onExecuteAdditions={(dryRun) => void handleExecuteAdditions(dryRun)}
              onLoadMore={() => void handleLoadMore()}
              onProgressStart={() => setProgressPolling(true)}
              onResolveAdditions={(ids, refresh) => void handleResolveAdditions(ids, refresh)}
              onReviewWithAi={(ids) => void handleReviewWithAi(ids)}
              onRunCheck={() => void handleRunCheckOnly()}
              previewDetails={previewDetails}
              syncBusy={syncBusy}
              syncError={syncError}
              syncMessage={syncMessage}
            />
          ) : null}

          {activeRoute === 'connect' ? (
            <ConnectScreen
              appState={appState}
              onProgressStart={() => setProgressPolling(true)}
              onRefresh={() => refreshState(false)}
            />
          ) : null}

          {activeRoute === 'settings' ? (
            <SettingsScreen
              appState={appState}
              onLogout={() => void handleLogout()}
              onModeChanged={handleModeChanged}
              onProgressStart={() => setProgressPolling(true)}
              onRefresh={() => refreshState(false)}
            />
          ) : null}
        </div>
      </main>
    </div>
  );
}

function initialRoute(): RouteId {
  const parsed = routeFromHash(window.location.hash);
  if (parsed.redirectHash) {
    window.history.replaceState(null, '', parsed.redirectHash);
  }
  return parsed.route;
}

function pickInitialTab(buckets: AppStateSummary['preview']['buckets']): ReviewTabId {
  if (buckets.some((b) => b.id === 'needs_confirmation' && b.count > 0)) return 'needs_confirmation';
  if (buckets.some((b) => b.id === 'will_add' && b.count > 0)) return 'will_add';
  if (buckets.some((b) => b.id === 'may_delete' && b.count > 0)) return 'may_delete';
  if (buckets.some((b) => b.id === 'not_found' && b.count > 0)) return 'not_found';
  return 'needs_confirmation';
}

function dotClass(status?: string): string {
  if (status === 'connected') return 'ok';
  if (status === 'expired') return 'err';
  if (status === 'needs_attention') return 'warn';
  return 'off';
}
