import type { ID, TreeItemData } from '../types/models';
import type { TreeIndex } from '../utils/tree';
import { TreeView } from './TreeView';
import { CloudOffIcon } from './icons';

interface SidebarProps {
  width: number;
  index: TreeIndex;
  expandedIds: Set<ID>;
  selectedDocId: ID | null;
  renamingId: ID | null;
  onToggleFolder: (id: ID) => void;
  onSelectDoc: (id: ID) => void;
  onStartRename: (item: TreeItemData) => void;
  onRenameCommit: (id: ID, value: string) => void;
  onRenameCancel: () => void;
  onCreateDocIn: (parentId: ID) => void;
  onCreateFolderIn: (parentId: ID) => void;
  onRequestDelete: (item: TreeItemData) => void;
  onExpandFolder: (id: ID) => void;
}

export function Sidebar(props: SidebarProps) {
  const { width, index } = props;
  const total = index.docById.size + index.folderById.size;

  return (
    <aside className="sidebar" style={{ width }}>
      <div className="sidebar-header">
        <span className="sidebar-title">目录</span>
        <span className="sidebar-count">{total}</span>
      </div>

      <div className="sidebar-scroll">
        <TreeView
          index={props.index}
          expandedIds={props.expandedIds}
          selectedDocId={props.selectedDocId}
          renamingId={props.renamingId}
          onToggleFolder={props.onToggleFolder}
          onSelectDoc={props.onSelectDoc}
          onStartRename={props.onStartRename}
          onRenameCommit={props.onRenameCommit}
          onRenameCancel={props.onRenameCancel}
          onCreateDocIn={props.onCreateDocIn}
          onCreateFolderIn={props.onCreateFolderIn}
          onRequestDelete={props.onRequestDelete}
          onExpandFolder={props.onExpandFolder}
        />
      </div>

      <div className="sidebar-footer">
        <CloudOffIcon size={14} />
        <span>数据仅保存在当前浏览器，不会自动同步到其他设备</span>
      </div>
    </aside>
  );
}
