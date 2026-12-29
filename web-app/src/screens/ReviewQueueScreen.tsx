import {
  Bot,
  Check,
  CheckSquare,
  ChevronDown,
  LoaderCircle,
  Play,
  RefreshCcw,
  Search,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import type {
  AdditionDecisionAction,
  AppStateSummary,
  IdentityDecisionAction,
  PlatformKey,
  PreviewBucketId,
  PreviewTrackItem,
  ReviewTabId,
  SyncPreviewDetails,
  TombstoneAction,
} from '../api/types';
import { ConfirmDeleteModal } from '../components/ConfirmDeleteModal';
import { AlbumArtwork, QualityBadge, StatusPill } from '../components/MusicVisuals';
import { PreviewBucketTabs } from '../components/PreviewBucketTabs';
import { QualityAuditView } from '../components/QualityAuditView';
import { type AuditionPlaybackState, VersionAuditionPanel } from '../components/VersionAuditionPanel';
import {
  directionLabel,
  formatCount,
  inferTrackQualityTier,
  platformLabel,
  scoreTone,
  translateCode,
} from '../utils/format';

interface ReviewQueueScreenProps {
  activeTab: ReviewTabId;
  appState: AppStateSummary | null;
  directionFilter: '' | PlatformKey;
  previewDetails: SyncPreviewDetails | null;
  loadedLimit: number;
  syncBusy: boolean;
  syncMessage: string;
  syncError: string;
  onChangeTab: (tab: ReviewTabId) => void;
  onChangeDirectionFilter: (target: '' | PlatformKey) => void;
  onLoadMore: () => void;
  onRunCheck: () => void;
  onResolveAdditions: (operationIds?: string[], refresh?: boolean) => void;
  onReviewWithAi: (operationIds?: string[]) => void;
  onApplyAdditionDecision: (operationId: string, action: AdditionDecisionAction, alternativeIndex?: number) => void;
  onApplyIdentityDecision: (operationId: string, action: IdentityDecisionAction) => void;
  onApplyTombstoneDecision: (input: { tombstoneKey: string; operationId?: string; action: TombstoneAction }) => void;
  onExecuteAdditions: (dryRun: boolean) => void;
  onConfirmAndExecuteDeletions: (operationIds: string[]) => Promise<boolean>;
  onAuditionPlaybackChange: (state: AuditionPlaybackState | null) => void;
  onProgressStart: () => void;
}

const EMPTY_PREVIEW_ITEMS: PreviewTrackItem[] = [];

export function ReviewQueueScreen({
  activeTab,
  appState,
  directionFilter,
  previewDetails,
  loadedLimit,
  syncBusy,
  syncMessage,
  syncError,
  onChangeTab,
  onChangeDirectionFilter,
  onLoadMore,
  onRunCheck,
  onResolveAdditions,
  onReviewWithAi,
  onApplyAdditionDecision,
  onApplyIdentityDecision,
  onApplyTombstoneDecision,
  onExecuteAdditions,
  onConfirmAndExecuteDeletions,
  onAuditionPlaybackChange,
  onProgressStart,
}: ReviewQueueScreenProps) {
  const [selectedId, setSelectedId] = useState('');
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);
  const [checkedDeleteIds, setCheckedDeleteIds] = useState<string[]>([]);
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [qualityAlertCount, setQualityAlertCount] = useState<number | undefined>(undefined);

  const isBidirectional = appState?.currentMode === 'union_convergence';
  const buckets = previewDetails?.buckets.length
    ? previewDetails.buckets
    : (appState?.preview.buckets || []);
  const byTarget = previewDetails?.byTarget || appState?.preview.byTarget;
  const mayDeleteCount = buckets.find((b) => b.id === 'may_delete')?.count || 0;
  const needsConfirmCount = buckets.find((b) => b.id === 'needs_confirmation')?.count || 0;
  const items = previewDetails?.items ?? EMPTY_PREVIEW_ITEMS;
  const previewId = previewDetails?.previewId || '';
  const totalInBucket = previewDetails?.total ?? items.length;
  const isQualityTab = activeTab === 'quality_audit';
  const showDirectionFilters = isBidirectional && (
    activeTab === 'will_add' || activeTab === 'needs_confirmation' || activeTab === 'not_found'
  );

  // Gracefully leave may_delete when hidden in union_convergence with 0 deletions
  useEffect(() => {
    if (isBidirectional && mayDeleteCount === 0 && activeTab === 'may_delete') {
      onChangeTab(needsConfirmCount > 0 ? 'needs_confirmation' : 'will_add');
    }
  }, [isBidirectional, mayDeleteCount, activeTab, needsConfirmCount, onChangeTab]);

  const selectedItem = useMemo(
    () => items.find((item) => item.id === selectedId) || items[0] || null,
    [items, selectedId],
  );

  // Clear delete selections whenever preview version changes so positional operationIds cannot drift
  useEffect(() => {
    setCheckedDeleteIds((prev) => (prev.length ? [] : prev));
    setDeleteModalOpen((prev) => (prev ? false : prev));
  }, [previewId]);

  // Reset multi-select when switching away from may_delete or changing preview items
  useEffect(() => {
    if (activeTab !== 'may_delete') {
      setCheckedDeleteIds((prev) => (prev.length ? [] : prev));
      setDeleteModalOpen((prev) => (prev ? false : prev));
      return;
    }
    setCheckedDeleteIds((prev) => {
      const next = prev.filter((id) => items.some((item) => item.id === id));
      return next.length === prev.length && next.every((v, i) => v === prev[i]) ? prev : next;
    });
  }, [activeTab, items]);

  const checkedDeleteItems = useMemo(
    () => items.filter((item) => checkedDeleteIds.includes(item.id)),
    [items, checkedDeleteIds],
  );

  const allDeleteChecked = items.length > 0 && checkedDeleteIds.length === items.length;

  function toggleDeleteItem(id: string) {
    setCheckedDeleteIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  }

  function toggleSelectAllDelete() {
    if (allDeleteChecked) setCheckedDeleteIds([]);
    else setCheckedDeleteIds(items.map((item) => item.id));
  }

  async function handleConfirmDeleteSubmit() {
    if (!checkedDeleteItems.length || deleteBusy) return;
    setDeleteBusy(true);
    try {
      const ok = await onConfirmAndExecuteDeletions(checkedDeleteItems.map((i) => i.id));
      if (ok) {
        setDeleteModalOpen(false);
        setCheckedDeleteIds([]);
      }
    } finally {
      setDeleteBusy(false);
    }
  }

  const aiConfigured = Boolean(appState?.aiConfigured);
  const hasMore = Boolean(previewDetails?.nextCursor) || items.length < totalInBucket;
  const executeAdditionsLabel = directionFilter === 'apple'
    ? '同步待补齐到 Apple Music'
    : directionFilter === 'qq'
      ? '同步待补齐到 QQ 音乐'
      : isBidirectional
        ? '执行双向全部新增'
        : '同步全部新增到 QQ 音乐';
  const directionCount = (target: PlatformKey): number | undefined => {
    if (activeTab === 'quality_audit' || !byTarget?.[target]) return undefined;
    const raw = byTarget[target]?.[activeTab];
    return typeof raw === 'number' ? raw : undefined;
  };

  return (
    <section className="review-screen" data-testid="react-review-screen">
      <PreviewBucketTabs
        activeTab={activeTab}
        buckets={buckets}
        isBidirectional={isBidirectional}
        onChange={onChangeTab}
        qualityAlertCount={qualityAlertCount}
      />

      {isQualityTab ? (
        <QualityAuditView
          onAuditSummaryLoaded={setQualityAlertCount}
          onProgressStart={onProgressStart}
        />
      ) : (
        <>
          {showDirectionFilters ? (
            <div className="direction-filter-bar" role="group" aria-label="按同步方向筛选">
              {([
                { id: '' as const, label: '全部方向', count: undefined },
                { id: 'qq' as const, label: 'Apple → QQ', count: directionCount('qq') },
                { id: 'apple' as const, label: 'QQ → Apple', count: directionCount('apple') },
              ]).map((opt) => (
                <button
                  aria-pressed={directionFilter === opt.id}
                  className={directionFilter === opt.id ? 'direction-filter-pill active' : 'direction-filter-pill'}
                  data-testid={`direction-filter-${opt.id || 'all'}`}
                  key={opt.id || 'all'}
                  onClick={() => onChangeDirectionFilter(opt.id)}
                  type="button"
                >
                  <span>{opt.label}</span>
                  {typeof opt.count === 'number' ? <strong>{formatCount(opt.count)}</strong> : null}
                </button>
              ))}
            </div>
          ) : null}

          {/* In-flow Contextual Action Toolbar (never floating, never occludes content!) */}
          <div className="review-toolbar">
            <div className="review-toolbar-left">
              {activeTab === 'will_add' ? (
                <>
                  <button
                    className="primary-button"
                    data-testid="react-execute-additions-write"
                    disabled={syncBusy || !totalInBucket}
                    onClick={() => onExecuteAdditions(false)}
                    type="button"
                  >
                    <Play size={15} fill="currentColor" />
                    {executeAdditionsLabel}
                  </button>
                  <button
                    className="ghost-button"
                    data-testid="react-execute-additions-dry-run"
                    disabled={syncBusy || !totalInBucket}
                    onClick={() => onExecuteAdditions(true)}
                    type="button"
                  >
                    先模拟检查
                  </button>
                </>
              ) : null}

              {activeTab === 'needs_confirmation' ? (
                <>
                  <button
                    className="secondary-button"
                    disabled={syncBusy || !items.length}
                    onClick={() => onResolveAdditions(undefined, true)}
                    type="button"
                  >
                    <Search size={15} />
                    重新查找高音质候选
                  </button>
                  <button
                    className="ghost-button"
                    data-testid="react-ai-review-additions"
                    disabled={syncBusy || !aiConfigured || !items.some((i) => !i.aiReview)}
                    onClick={() => {
                      const unreviewed = items.filter((i) => !i.aiReview).map((i) => i.id);
                      if (unreviewed.length) onReviewWithAi(unreviewed);
                    }}
                    title={aiConfigured ? '使用已配置的 AI 模型复核当前页未复核的灰区曲目' : '请先在「自动化与设置」中配置 AI 模型'}
                    type="button"
                  >
                    <Bot size={15} />
                    AI 复核当前页
                  </button>
                </>
              ) : null}

              {activeTab === 'not_found' ? (
                <button
                  className="secondary-button"
                  disabled={syncBusy || !items.length}
                  onClick={() => onResolveAdditions(items.map((i) => i.id), true)}
                  type="button"
                >
                  <Search size={15} />
                  重试搜索候选
                </button>
              ) : null}

              {activeTab === 'may_delete' ? (
                <>
                  <button
                    className="ghost-button"
                    disabled={syncBusy || !items.length}
                    onClick={toggleSelectAllDelete}
                    type="button"
                  >
                    {allDeleteChecked ? <CheckSquare size={15} /> : <Square size={15} />}
                    {allDeleteChecked ? '取消全选' : '全选当前页'}
                  </button>
                  <button
                    className="danger-button"
                    data-testid="react-open-delete-modal"
                    disabled={syncBusy || !checkedDeleteItems.length}
                    onClick={() => setDeleteModalOpen(true)}
                    type="button"
                  >
                    <Trash2 size={15} />
                    从 QQ「我喜欢」移除已选 ({formatCount(checkedDeleteItems.length)} 首)
                  </button>
                </>
              ) : null}
            </div>

            <div className="review-toolbar-right">
              <span className="toolbar-count">
                当前显示 {formatCount(items.length)} / {formatCount(totalInBucket)} 首
              </span>
              <button
                className="ghost-button compact"
                disabled={syncBusy}
                onClick={onRunCheck}
                type="button"
              >
                <RefreshCcw size={14} className={syncBusy ? 'spin' : ''} />
                重新检查
              </button>
            </div>
          </div>

          {syncError ? <p className="inline-feedback error" role="alert">{syncError}</p> : null}
          {!syncError && syncMessage ? <p className="inline-feedback success" role="status">{syncMessage}</p> : null}

          <div className="review-master-detail">
            {/* Left adaptive list */}
            <div className="review-list-col">
              {items.length ? (
                <>
                  <div className="review-list" data-testid="react-preview-list">
                    {items.map((item) => (
                      <ReviewTrackRow
                        activeTab={activeTab as PreviewBucketId}
                        checked={checkedDeleteIds.includes(item.id)}
                        item={item}
                        key={item.id}
                        onApplyAdditionDecision={onApplyAdditionDecision}
                        onApplyIdentityDecision={onApplyIdentityDecision}
                        onApplyTombstoneDecision={onApplyTombstoneDecision}
                        onResolveOne={(id, retry) => onResolveAdditions([id], retry)}
                        onSelect={() => {
                          setSelectedId(item.id);
                          setMobileInspectorOpen(true);
                        }}
                        onToggleCheck={() => toggleDeleteItem(item.id)}
                        selected={selectedItem?.id === item.id}
                        syncBusy={syncBusy}
                      />
                    ))}
                  </div>

                  <div className="review-pagination">
                    <span>已加载 {formatCount(items.length)} / {formatCount(totalInBucket)} 首</span>
                    {hasMore ? (
                      <button
                        className="secondary-button"
                        data-testid="react-preview-load-more"
                        disabled={syncBusy}
                        onClick={onLoadMore}
                        type="button"
                      >
                        {syncBusy ? <LoaderCircle className="spin" size={15} /> : <ChevronDown size={15} />}
                        加载更多（当前上限 {formatCount(loadedLimit)}）
                      </button>
                    ) : (
                      <small>已显示全部</small>
                    )}
                  </div>
                </>
              ) : (
                <div className="empty-state">
                  <strong>{emptyTitle(activeTab)}</strong>
                  <p>{emptyDescription(activeTab)}</p>
                  <button className="secondary-button" disabled={syncBusy} onClick={onRunCheck} type="button">
                    <RefreshCcw size={15} />
                    检查两端差异
                  </button>
                </div>
              )}
            </div>

            {/* Right Inspector */}
            <div className={mobileInspectorOpen ? 'review-inspector-col open' : 'review-inspector-col'}>
              <VersionAuditionPanel
                aiConfigured={aiConfigured}
                item={selectedItem}
                onApplyAdditionDecision={onApplyAdditionDecision}
                onApplyIdentityDecision={onApplyIdentityDecision}
                onAuditionPlaybackChange={onAuditionPlaybackChange}
                onCloseMobile={() => setMobileInspectorOpen(false)}
                onResolveAdditions={onResolveAdditions}
                previewId={previewDetails?.previewId || ''}
                syncBusy={syncBusy}
              />
            </div>
          </div>

          <ConfirmDeleteModal
            busy={deleteBusy}
            items={checkedDeleteItems}
            onCancel={() => setDeleteModalOpen(false)}
            onConfirm={() => void handleConfirmDeleteSubmit()}
            open={deleteModalOpen}
          />
        </>
      )}
    </section>
  );
}

function ReviewTrackRow({
  activeTab,
  item,
  selected,
  checked,
  syncBusy,
  onSelect,
  onToggleCheck,
  onApplyAdditionDecision,
  onApplyIdentityDecision,
  onApplyTombstoneDecision,
  onResolveOne,
}: {
  activeTab: PreviewBucketId;
  item: PreviewTrackItem;
  selected: boolean;
  checked: boolean;
  syncBusy: boolean;
  onSelect: () => void;
  onToggleCheck: () => void;
  onApplyAdditionDecision: (operationId: string, action: AdditionDecisionAction, alternativeIndex?: number) => void;
  onApplyIdentityDecision: (operationId: string, action: IdentityDecisionAction) => void;
  onApplyTombstoneDecision: (input: { tombstoneKey: string; operationId?: string; action: TombstoneAction }) => void;
  onResolveOne: (operationId: string, retry: boolean) => void;
}) {
  const targetPlatform: PlatformKey = item.targetPlatforms[0] || (item.sourcePlatforms[0] === 'qq' ? 'apple' : 'qq');
  const targetShort = targetPlatform === 'apple' ? 'Apple' : 'QQ';
  const targetTrack = item.resolvedTarget || item.candidateTarget || item.targetTrack;
  const tier = targetTrack && targetPlatform === 'qq' ? inferTrackQualityTier(targetTrack) : undefined;
  const isDeleteTab = activeTab === 'may_delete';
  const scorePct = typeof item.score === 'number' ? Math.round(item.score * 100) : null;
  const reasonLabel = item.blockedReason
    ? translateCode(item.blockedReason)
    : item.reason
      ? translateCode(item.reason)
      : '';

  return (
    <article
      className={`review-row ${selected ? 'selected' : ''} ${item.destructive ? 'destructive' : ''}`}
      data-testid="react-preview-item"
      onClick={onSelect}
    >
      {isDeleteTab ? (
        <button
          aria-label={checked ? `取消勾选 ${item.title}` : `勾选 ${item.title}`}
          className="row-checkbox"
          onClick={(e) => {
            e.stopPropagation();
            onToggleCheck();
          }}
          type="button"
        >
          {checked ? <CheckSquare size={17} /> : <Square size={17} />}
        </button>
      ) : null}

      <AlbumArtwork size="md" src={item.artworkUrl || item.sourceTrack?.artworkUrl} title={item.title} />

      <div className="review-row-main">
        <div className="review-row-source">
          <div className="review-row-title-line">
            <strong>{item.title}</strong>
            <span className={`direction-badge ${targetPlatform === 'apple' ? 'to-apple' : 'to-qq'}`}>
              {directionLabel(targetPlatform)}
            </span>
          </div>
          <span>{item.artist}{item.album ? ` · ${item.album}` : ''}</span>
        </div>

        <div className="review-row-target">
          {targetTrack ? (
            <>
              <span className="target-name">{targetShort}：{targetTrack.title}</span>
              {targetPlatform === 'qq' ? <QualityBadge tier={tier} track={targetTrack} /> : null}
            </>
          ) : (
            <span className="target-missing">
              {item.status === 'not_found'
                ? `暂未找到 ${platformLabel(targetPlatform)} 对应曲目`
                : `待检索 ${targetShort} 候选`}
            </span>
          )}
          {scorePct !== null ? (
            <span className={`score-badge ${scoreTone(item.score)}`}>{scorePct}%</span>
          ) : null}
          {reasonLabel ? <StatusPill tone="warning">{reasonLabel}</StatusPill> : null}
          {item.addDecision?.action === 'accept_candidate' ? <StatusPill tone="success">已采用</StatusPill> : null}
          {item.addDecision?.action === 'skip' ? <StatusPill tone="neutral">已跳过</StatusPill> : null}
        </div>
      </div>

      {/* Always-visible compact actions (never clipped at 1440px!) */}
      <div className="review-row-actions" onClick={(e) => e.stopPropagation()}>
        {isDeleteTab ? (
          item.tombstoneKey ? (
            <>
              <button
                className="row-btn"
                disabled={syncBusy}
                onClick={() => onApplyTombstoneDecision({ tombstoneKey: item.tombstoneKey || '', operationId: item.id, action: 'ignore' })}
                type="button"
              >
                忽略
              </button>
              <button
                className="row-btn primary"
                disabled={syncBusy}
                onClick={() => onApplyTombstoneDecision({ tombstoneKey: item.tombstoneKey || '', operationId: item.id, action: 'restore' })}
                type="button"
              >
                保留
              </button>
            </>
          ) : (
            <button
              className={checked ? 'row-btn primary' : 'row-btn'}
              disabled={syncBusy}
              onClick={onToggleCheck}
              type="button"
            >
              {checked ? '已选待移除' : '勾选移除'}
            </button>
          )
        ) : item.action === 'review' ? (
          <>
            <button
              className="row-btn primary"
              disabled={syncBusy}
              onClick={() => onApplyIdentityDecision(item.id, 'keep')}
              type="button"
            >
              <Check size={13} />
              保留现有
            </button>
            <button
              className="row-btn"
              disabled={syncBusy}
              onClick={() => onApplyIdentityDecision(item.id, 'separate')}
              type="button"
            >
              <X size={13} />
              重找替换
            </button>
          </>
        ) : !targetTrack ? (
          <>
            <button
              className="row-btn primary"
              disabled={syncBusy}
              onClick={() => onResolveOne(item.id, true)}
              type="button"
            >
              <Search size={13} />
              重搜
            </button>
            <button
              className="row-btn"
              disabled={syncBusy}
              onClick={() => onApplyAdditionDecision(item.id, 'skip')}
              type="button"
            >
              跳过
            </button>
          </>
        ) : (
          <>
            <button
              className="row-btn primary"
              disabled={syncBusy || !item.candidateTarget}
              onClick={() => onApplyAdditionDecision(item.id, 'accept_candidate')}
              type="button"
            >
              <Check size={13} />
              采用
            </button>
            <button
              className="row-btn"
              disabled={syncBusy}
              onClick={() => onApplyAdditionDecision(item.id, 'skip')}
              type="button"
            >
              <X size={13} />
              跳过
            </button>
          </>
        )}
      </div>
    </article>
  );
}

function emptyTitle(tab: ReviewTabId): string {
  if (tab === 'needs_confirmation') return '没有需要人工确认的曲目';
  if (tab === 'will_add') return '当前没有待新增曲目';
  if (tab === 'not_found') return '没有未找到或灰歌';
  if (tab === 'may_delete') return '没有检测到取消红心信号';
  return '暂无数据';
}

function emptyDescription(tab: ReviewTabId): string {
  if (tab === 'needs_confirmation') return '所有匹配清晰的歌曲都可以直接进入「待新增」自动同步。';
  if (tab === 'will_add') return 'Apple Music 与 QQ 音乐「我喜欢」已基本对齐，或可重新检查差异。';
  if (tab === 'not_found') return 'Apple 红心曲目均在 QQ 音乐曲库找到对应版本。';
  if (tab === 'may_delete') return '当你在 Apple Music 取消红心时，这里会列出待你确认的曲目。';
  return '请点击重新检查以刷新状态。';
}
