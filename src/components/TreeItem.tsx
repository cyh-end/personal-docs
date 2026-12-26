import { memo, useEffect, useRef, type DragEvent, type MouseEvent } from 'react';
import type { ID, TreeItemData } from '../types/models';
import type { TreeIndex } from '../utils/tree';
import {
  ChevronRightIcon,
  FileIcon,
  FolderIcon,
  FolderOpenIcon,
  MoreHorizontalIcon,
} from './icons';

export interface TreeDndHandlers {
  onDragStartItem: (event: DragEvent<HTMLDivElement>, item: TreeItemData) => void;
  onDragOverItem: (event: DragEvent<HTMLDivElement>, item: TreeItemData) => void;
  onDragLeaveItem: (event: DragEvent<HTMLDivElement>, item: TreeItemData) => void;
  onDropItem: (event: DragEvent<HTMLDivElement>, item: TreeItemData) => void;
  onDragEndItem: (event: DragEvent<HTMLDivElement>) => void;
}

interface TreeItemProps extends TreeDndHandlers {
  item: TreeItemData;
  depth: number;
  index: TreeIndex;
  expandedIds: Set<ID>;
  selectedDocId: ID | null;
  renamingId: ID | null;
  onToggleFolder: (id: ID) => void;
  onSelectDoc: (id: ID) => void;
  onRenameCommit: (id: ID, value: string) => void;
  onRenameCancel: () => void;
  onOpenMenu: (item: TreeItemData, event: MouseEvent<HTMLButtonElement>) => void;
}

/** 内联重命名输入框：非受控，避免每次按键触发整棵树重渲染。 */
function RenameInput({
  initial,
  onCommit,
  onCancel,
}: {
  initial: string;
  onCommit: (value: string) => void;
  onCancel: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const canceledRef = useRef(false);

  useEffect(() => {
    const el = inputRef.current;
    if (el) {
      el.focus();
      el.select();
    }
  }, []);

  const commit = () => {
    if (canceledRef.current) return;
    onCommit(inputRef.current?.value ?? '');
  };

  return (
    <input
      ref={inputRef}
      className="tree-rename-input"
      defaultValue={initial}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onDragStart={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          canceledRef.current = true;
          onCancel();
        }
      }}
      onBlur={commit}
    />
  );
}

function TreeItemImpl(props: TreeItemProps) {
  const {
    item,
    depth,
    index,
    expandedIds,
    selectedDocId,
    renamingId,
    onToggleFolder,
    onSelectDoc,
    onRenameCommit,
    onRenameCancel,
    onOpenMenu,
    onDragStartItem,
    onDragOverItem,
    onDragLeaveItem,
    onDropItem,
    onDragEndItem,
  } = props;

  const isFolder = item.type === 'folder';
  const isOpen = expandedIds.has(item.id);
  const isRenaming = renamingId === item.id;
  const children = isFolder ? index.childrenOf.get(item.id) ?? [] : [];
  const isSelected = !isFolder && selectedDocId === item.id;

  const handleClick = () => {
    if (isRenaming) return;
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
          isRenaming ? 'is-renaming' : '',
        ].join(' ')}
        style={{ paddingLeft: 8 + depth * 13 }}
        onClick={handleClick}
        title={isRenaming ? undefined : item.name}
        draggable={!isRenaming}
        onDragStart={(e) => onDragStartItem(e, item)}
        onDragOver={(e) => onDragOverItem(e, item)}
        onDragLeave={(e) => onDragLeaveItem(e, item)}
        onDrop={(e) => onDropItem(e, item)}
        onDragEnd={(e) => onDragEndItem(e)}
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

        {isRenaming ? (
          <RenameInput
            initial={item.name}
            onCommit={(value) => onRenameCommit(item.id, value)}
            onCancel={onRenameCancel}
          />
        ) : (
          <span className="tree-label">{item.name}</span>
        )}

        {!isRenaming && (
          <span className="tree-row-actions" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="icon-btn"
              title="更多操作"
              aria-label="更多操作"
              data-menu-trigger={item.id}
              onClick={(e) => onOpenMenu(item, e)}
            >
              <MoreHorizontalIcon size={16} />
            </button>
          </span>
        )}
      </div>

      {isFolder && isOpen && (
        <div className="tree-children" role="group">
          {children.length === 0 ? (
            <div className="tree-empty-folder" style={{ paddingLeft: 8 + (depth + 1) * 13 + 22 }}>
              空文件夹
            </div>
          ) : (
            children.map((child) => <TreeItem key={child.id} {...props} item={child} depth={depth + 1} />)
          )}
        </div>
      )}
    </div>
  );
}

export const TreeItem = memo(TreeItemImpl);
