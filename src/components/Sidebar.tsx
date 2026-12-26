import type { ID } from '../types/models';
import type { TreeIndex } from '../utils/tree';
import { TreeView } from './TreeView';
import { CloudOffIcon } from './icons';

interface SidebarProps {
  width: number;
  index: TreeIndex;
  expandedIds: Set<ID>;
  selectedDocId: ID | null;
  onToggleFolder: (id: ID) => void;
  onSelectDoc: (id: ID) => void;
}

export function Sidebar({
  width,
  index,
  expandedIds,
  selectedDocId,
  onToggleFolder,
  onSelectDoc,
}: SidebarProps) {
  const total = index.docById.size + index.folderById.size;

  return (
    <aside className="sidebar" style={{ width }}>
      <div className="sidebar-header">
        <span className="sidebar-title">目录</span>
        <span className="sidebar-count">{total}</span>
      </div>

      <div className="sidebar-scroll">
        <TreeView
          index={index}
          expandedIds={expandedIds}
          selectedDocId={selectedDocId}
          onToggleFolder={onToggleFolder}
          onSelectDoc={onSelectDoc}
        />
      </div>

      <div className="sidebar-footer">
        <CloudOffIcon size={14} />
        <span>数据仅保存在当前浏览器，不会自动同步到其他设备</span>
      </div>
    </aside>
  );
}
