import { AlertTriangle, ShieldCheck, Trash2, X } from 'lucide-react';

import type { PreviewTrackItem } from '../api/types';
import { formatCount } from '../utils/format';

interface ConfirmDeleteModalProps {
  open: boolean;
  items: PreviewTrackItem[];
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function ConfirmDeleteModal({
  open,
  items,
  busy,
  onCancel,
  onConfirm,
}: ConfirmDeleteModalProps) {
  if (!open) return null;

  return (
    <div className="modal-backdrop" role="presentation" onClick={busy ? undefined : onCancel}>
      <section
        aria-modal="true"
        className="modal-card confirm-delete-modal"
        data-testid="react-confirm-delete-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
      >
        <header className="modal-header">
          <div className="modal-title-group">
            <span className="modal-icon danger"><AlertTriangle size={20} /></span>
            <div>
              <h2>确认从 QQ「我喜欢」移除</h2>
              <p>即将移除以下 {formatCount(items.length)} 首在 Apple Music 已取消红心的曲目。</p>
            </div>
          </div>
          <button
            aria-label="关闭弹窗"
            className="icon-button"
            disabled={busy}
            onClick={onCancel}
            type="button"
          >
            <X size={18} />
          </button>
        </header>

        <div className="modal-body">
          <div className="delete-safety-note">
            <ShieldCheck size={16} />
            <span>执行移除前系统会自动创建恢复点；若之后改变主意，可在「自动化与设置 → 恢复点」中随时补回。</span>
          </div>

          <ul className="confirm-delete-list">
            {items.slice(0, 50).map((item) => (
              <li key={item.id}>
                <strong>{item.title}</strong>
                <span>{item.artist}</span>
              </li>
            ))}
            {items.length > 50 ? (
              <li className="more-hint">另有 {formatCount(items.length - 50)} 首未完全展开…</li>
            ) : null}
          </ul>
        </div>

        <footer className="modal-footer">
          <button className="ghost-button" disabled={busy} onClick={onCancel} type="button">
            取消
          </button>
          <button
            className="danger-button"
            data-testid="react-confirm-delete-submit"
            disabled={busy || !items.length}
            onClick={onConfirm}
            type="button"
          >
            <Trash2 size={16} />
            {busy ? '正在创建备份并移除...' : `确认移除 (${formatCount(items.length)} 首)`}
          </button>
        </footer>
      </section>
    </div>
  );
}
