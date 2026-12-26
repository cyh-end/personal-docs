import type { ReactNode } from 'react';
import type { SaveStatus as SaveStatusType } from '../types/models';
import { DocPlusIcon, ExportIcon, FolderPlusIcon, ImportIcon, SettingsIcon } from './icons';
import { SaveStatus } from './SaveStatus';

interface ToolbarProps {
  /** 搜索框等需要放在品牌与状态区之间的节点 */
  searchSlot?: ReactNode;
  onCreateDoc: () => void;
  onCreateFolder: () => void;
  onExport: () => void;
  onImport: () => void;
  onOpenSettings: () => void;
  exportBusy: boolean;
  exportProgress?: number;
  saveStatus: SaveStatusType;
  savedAt: number | null;
  onRetrySave: () => void;
}

export function Toolbar({
  searchSlot,
  onCreateDoc,
  onCreateFolder,
  onExport,
  onImport,
  onOpenSettings,
  exportBusy,
  exportProgress = 0,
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

      {searchSlot}

      <div className="toolbar-center">
        <SaveStatus status={saveStatus} savedAt={savedAt} onRetry={onRetrySave} />
      </div>

      <div className="toolbar-actions">
        <button
          type="button"
          className={`icon-btn toolbar-export${exportBusy ? ' is-busy' : ''}`}
          title={exportBusy ? '正在导出…' : '导出备份（ZIP，含全部文档与图片）'}
          aria-label="导出备份"
          onClick={onExport}
          disabled={exportBusy}
        >
          {exportBusy ? <span className="export-progress-text">{exportProgress}%</span> : <ExportIcon size={17} />}
        </button>
        <button
          type="button"
          className="icon-btn"
          title="导入备份（合并或完整恢复）"
          aria-label="导入备份"
          onClick={onImport}
        >
          <ImportIcon size={17} />
        </button>
        <button type="button" className="icon-btn" title="设置" aria-label="设置" onClick={onOpenSettings}>
          <SettingsIcon size={17} />
        </button>

        <span className="toolbar-divider" aria-hidden />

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
