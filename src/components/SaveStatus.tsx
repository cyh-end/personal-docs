import type { SaveStatus as SaveStatusType } from '../types/models';
import { RefreshIcon } from './icons';

interface SaveStatusProps {
  status: SaveStatusType;
  savedAt: number | null;
  onRetry: () => void;
}

function hhmm(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 顶部工具栏的自动保存状态指示器；失败时可点击重试。 */
export function SaveStatus({ status, savedAt, onRetry }: SaveStatusProps) {
  if (status === 'idle') return null;

  if (status === 'error') {
    return (
      <button type="button" className="save-status error retry" onClick={onRetry} title="点击重试保存">
        <span className="dot" />
        <span>保存失败，点击重试</span>
        <RefreshIcon size={13} />
      </button>
    );
  }

  const label =
    status === 'pending'
      ? '编辑中…'
      : status === 'saving'
        ? '正在保存…'
        : savedAt
          ? `已保存 ${hhmm(savedAt)}`
          : '已保存';

  return (
    <span className={`save-status ${status}`} role="status" aria-live="polite">
      <span className="dot" />
      <span>{label}</span>
    </span>
  );
}
