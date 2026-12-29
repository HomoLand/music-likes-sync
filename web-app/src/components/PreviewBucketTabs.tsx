import type { PreviewBucketSummary, ReviewTabId } from '../api/types';
import { formatCount } from '../utils/format';

interface PreviewBucketTabsProps {
  buckets: PreviewBucketSummary[];
  activeTab: ReviewTabId;
  isBidirectional?: boolean;
  qualityAlertCount?: number;
  onChange: (tab: ReviewTabId) => void;
}

const TAB_CONFIG: Array<{ id: ReviewTabId; label: string }> = [
  { id: 'needs_confirmation', label: '待确认' },
  { id: 'will_add', label: '待新增' },
  { id: 'not_found', label: '未找到 / 灰歌' },
  { id: 'may_delete', label: '取消红心' },
  { id: 'quality_audit', label: '车机音质体检' },
];

export function PreviewBucketTabs({
  buckets,
  activeTab,
  isBidirectional = false,
  qualityAlertCount,
  onChange,
}: PreviewBucketTabsProps) {
  const mayDeleteCount = buckets.find((item) => item.id === 'may_delete')?.count || 0;
  const visibleTabs = TAB_CONFIG.filter((tab) => !(tab.id === 'may_delete' && isBidirectional && mayDeleteCount === 0));

  return (
    <div className="review-tabs" role="tablist" aria-label="曲目复核分类">
      {visibleTabs.map((tab) => {
        const isQuality = tab.id === 'quality_audit';
        const bucket = buckets.find((item) => item.id === tab.id);
        const count = isQuality ? qualityAlertCount : bucket?.count;
        const active = activeTab === tab.id;
        return (
          <button
            aria-selected={active}
            className={active ? 'review-tab active' : 'review-tab'}
            data-testid={`react-preview-bucket-${tab.id}`}
            key={tab.id}
            onClick={() => onChange(tab.id)}
            role="tab"
            type="button"
          >
            <span>{tab.label}</span>
            {typeof count === 'number' ? (
              <strong className={tab.id === 'may_delete' && count > 0 ? 'count danger' : tab.id === 'needs_confirmation' && count > 0 ? 'count warning' : 'count'}>
                {formatCount(count)}
              </strong>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
