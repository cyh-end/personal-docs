import type { ID } from '../types/models';
import type { TreeIndex } from '../utils/tree';
import { TreeItem } from './TreeItem';
import { FileIcon } from './icons';

interface TreeViewProps {
  index: TreeIndex;
  expandedIds: Set<ID>;
  selectedDocId: ID | null;
  onToggleFolder: (id: ID) => void;
  onSelectDoc: (id: ID) => void;
}

export function TreeView({
  index,
  expandedIds,
  selectedDocId,
  onToggleFolder,
  onSelectDoc,
}: TreeViewProps) {
  const roots = index.childrenOf.get(null) ?? [];

  if (roots.length === 0) {
    return (
      <div className="tree-empty">
        <FileIcon size={28} />
        <p className="tree-empty-title">还没有任何内容</p>
        <p className="tree-empty-desc">点击顶部「新建文档」或「新建文件夹」开始整理你的知识。</p>
      </div>
    );
  }

  return (
    <div className="tree-view" role="tree">
      {roots.map((item) => (
        <TreeItem
          key={item.id}
          item={item}
          depth={0}
          index={index}
          expandedIds={expandedIds}
          selectedDocId={selectedDocId}
          onToggleFolder={onToggleFolder}
          onSelectDoc={onSelectDoc}
        />
      ))}
    </div>
  );
}
