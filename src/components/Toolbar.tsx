import type { SaveStatus as SaveStatusType } from '../types/models';
import { DocPlusIcon, FolderPlusIcon } from './icons';
import { SaveStatus } from './SaveStatus';

interface ToolbarProps {
  onCreateDoc: () => void;
  onCreateFolder: () => void;
  saveStatus: SaveStatusType;
  savedAt: number | null;
  onRetrySave: () => void;
}

export function Toolbar({
  onCreateDoc,
  onCreateFolder,
  saveStatus,
  savedAt,
  onRetrySave,
}: ToolbarProps) {
  return (
    <header className="toolbar">
      <div className="toolbar-brand">
        <span className="brand-mark" aria-hidden>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" />
            <path d="M14 3v5h5" />
            <path d="M9 13h6M9 17h4" />
          </svg>
        </span>
        <span className="brand-name">Personal Docs</span>
      </div>

      <div className="toolbar-center">
        <SaveStatus status={saveStatus} savedAt={savedAt} onRetry={onRetrySave} />
      </div>

      <div className="toolbar-actions">
        <button type="button" className="btn btn-ghost" onClick={onCreateFolder}>
          <FolderPlusIcon size={16} />
          <span>新建文件夹</span>
        </button>
        <button type="button" className="btn btn-primary" onClick={onCreateDoc}>
          <DocPlusIcon size={16} />
          <span>新建文档</span>
        </button>
      </div>
    </header>
  );
}
