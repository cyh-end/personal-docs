import { memo } from 'react';
import type { ID, TreeItemData } from '../types/models';
import type { TreeIndex } from '../utils/tree';
import {
  ChevronRightIcon,
  FileIcon,
  FolderIcon,
  FolderOpenIcon,
} from './icons';

interface TreeItemProps {
  item: TreeItemData;
  depth: number;
  index: TreeIndex;
  expandedIds: Set<ID>;
  selectedDocId: ID | null;
  onToggleFolder: (id: ID) => void;
  onSelectDoc: (id: ID) => void;
}

function TreeItemImpl({
  item,
  depth,
  index,
  expandedIds,
  selectedDocId,
  onToggleFolder,
  onSelectDoc,
}: TreeItemProps) {
  const isFolder = item.type === 'folder';
  const isOpen = expandedIds.has(item.id);
  const children = isFolder ? index.childrenOf.get(item.id) ?? [] : [];
  const isSelected = !isFolder && selectedDocId === item.id;

  const handleClick = () => {
    if (isFolder) onToggleFolder(item.id);
    else onSelectDoc(item.id);
  };

  return (
    <div className="tree-node" role="treeitem" aria-expanded={isFolder ? isOpen : undefined}>
      <div
        className={[
          'tree-row',
          isFolder ? 'is-folder' : 'is-doc',
          isSelected ? 'is-selected' : '',
        ].join(' ')}
        style={{ paddingLeft: 8 + depth * 14 }}
        onClick={handleClick}
        title={item.name}
      >
        <span className="tree-caret" aria-hidden>
          {isFolder ? (
            <ChevronRightIcon size={14} className={isOpen ? 'caret-open' : ''} />
          ) : null}
        </span>
        <span className="tree-icon" aria-hidden>
          {isFolder ? (
            isOpen ? <FolderOpenIcon size={16} /> : <FolderIcon size={16} />
          ) : (
            <FileIcon size={15} />
          )}
        </span>
        <span className="tree-label">{item.name}</span>
      </div>

      {isFolder && isOpen && (
        <div className="tree-children" role="group">
          {children.length === 0 ? (
            <div className="tree-empty-folder" style={{ paddingLeft: 8 + (depth + 1) * 14 + 22 }}>
              空文件夹
            </div>
          ) : (
            children.map((child) => (
              <TreeItem
                key={child.id}
                item={child}
                depth={depth + 1}
                index={index}
                expandedIds={expandedIds}
                selectedDocId={selectedDocId}
                onToggleFolder={onToggleFolder}
                onSelectDoc={onSelectDoc}
              />
            ))
          )}
        </div>
      )}
    </div>
  );
}

export const TreeItem = memo(TreeItemImpl);
