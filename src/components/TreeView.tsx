import { useRef, useState, type DragEvent, type MouseEvent } from 'react';
import type { ID, NodeType, TreeItemData } from '../types/models';
import type { TreeIndex } from '../utils/tree';
import { planMove, type DropPosition } from '../utils/move';
import { applyMove } from '../services/workspace';
import { TreeItem } from './TreeItem';
import { TreeContextMenu, type MenuItem } from './TreeContextMenu';
import { DocPlusIcon, EditIcon, FileIcon, FolderPlusIcon, TrashIcon } from './icons';
import { useToast } from './Toast';

interface TreeViewProps {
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

interface MenuState {
  item: TreeItemData;
  x: number;
  y: number;
}

/** 根据鼠标在目标行内的纵向位置判断放置方式：文件夹支持上/中/下三区，文档只有前/后。 */
function computePosition(item: TreeItemData, row: HTMLElement, clientY: number): DropPosition {
  const rect = row.getBoundingClientRect();
  const ratio = (clientY - rect.top) / rect.height;
  if (item.type === 'folder') {
    if (ratio < 0.25) return 'before';
    if (ratio > 0.75) return 'after';
    return 'inside';
  }
  return ratio < 0.5 ? 'before' : 'after';
}

export function TreeView(props: TreeViewProps) {
  const {
    index,
    expandedIds,
    selectedDocId,
    renamingId,
    onToggleFolder,
    onSelectDoc,
    onStartRename,
    onRenameCommit,
    onRenameCancel,
    onCreateDocIn,
    onCreateFolderIn,
    onRequestDelete,
    onExpandFolder,
  } = props;
  const { notify } = useToast();

  // 拖拽源与当前指示行用 ref / 直接操作 DOM，避免 dragover 高频触发 React 重渲染
  const dragRef = useRef<{ id: ID; type: NodeType } | null>(null);
  const indicatorRowRef = useRef<HTMLDivElement | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);

  const clearIndicator = () => {
    const row = indicatorRowRef.current;
    if (row) {
      row.classList.remove('drop-before', 'drop-after', 'drop-inside');
      indicatorRowRef.current = null;
    }
  };

  const showIndicator = (row: HTMLDivElement, position: DropPosition) => {
    const cls = position === 'inside' ? 'drop-inside' : `drop-${position}`;
    if (indicatorRowRef.current !== row) {
      clearIndicator();
      row.classList.add(cls);
      indicatorRowRef.current = row;
    } else if (!row.classList.contains(cls)) {
      row.classList.remove('drop-before', 'drop-after', 'drop-inside');
      row.classList.add(cls);
    }
  };

  const handleDragStartItem = (event: DragEvent<HTMLDivElement>, item: TreeItemData) => {
    dragRef.current = { id: item.id, type: item.type };
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', item.id);
    event.currentTarget.classList.add('dragging');
    document.body.classList.add('is-dragging');
  };

  const handleDragOverItem = (event: DragEvent<HTMLDivElement>, item: TreeItemData) => {
    const drag = dragRef.current;
    if (!drag) return;
    event.preventDefault();

    const position = computePosition(item, event.currentTarget, event.clientY);
    // 复用纯函数校验合法性（循环放置 / 目标不存在等），非法时不显示放置指示
    const plan = planMove(index, drag.id, drag.type, { position, targetId: item.id });
    if (!plan.ok) {
      event.dataTransfer.dropEffect = 'none';
      clearIndicator();
      return;
    }

    event.dataTransfer.dropEffect = 'move';
    showIndicator(event.currentTarget, position);
  };

  const handleDragLeaveItem = (event: DragEvent<HTMLDivElement>) => {
    const related = event.relatedTarget as Node | null;
    if (related && event.currentTarget.contains(related)) return;
    if (indicatorRowRef.current === event.currentTarget) clearIndicator();
  };

  const handleDropItem = async (event: DragEvent<HTMLDivElement>, item: TreeItemData) => {
    event.preventDefault();
    event.stopPropagation();
    const drag = dragRef.current;
    const position = computePosition(item, event.currentTarget, event.clientY);
    clearIndicator();
    dragRef.current = null;
    document.body.classList.remove('is-dragging');
    if (!drag) return;

    // drop 时以最新索引做一次权威校验与计算
    const plan = planMove(index, drag.id, drag.type, { position, targetId: item.id });
    if (!plan.ok) {
      if (!plan.noop) notify(plan.error ?? '无法移动到该位置', 'error');
      return;
    }

    try {
      const result = await applyMove(drag.id, drag.type, { position, targetId: item.id });
      if (result.moved) {
        if (position === 'inside') await onExpandFolder(item.id);
        notify('已移动到新位置');
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : '移动失败', 'error');
    }
  };

  const handleDragEndItem = (event: DragEvent<HTMLDivElement>) => {
    event.currentTarget.classList.remove('dragging');
    clearIndicator();
    dragRef.current = null;
    document.body.classList.remove('is-dragging');
  };

  const handleOpenMenu = (item: TreeItemData, event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    // 必须在事件同步阶段读取 currentTarget（事件结束后会被置空），再把普通坐标对象传入 updater
    const rect = event.currentTarget.getBoundingClientRect();
    setMenu((prev) => {
      if (prev?.item.id === item.id) return null;
      return { item, x: rect.right, y: rect.bottom + 4 };
    });
  };

  const menuItems: MenuItem[] = menu
    ? [
        ...(menu.item.type === 'folder'
          ? [
              {
                key: 'new-doc',
                label: '新建文档',
                icon: <DocPlusIcon size={15} />,
                onClick: () => onCreateDocIn(menu.item.id),
              },
              {
                key: 'new-folder',
                label: '新建文件夹',
                icon: <FolderPlusIcon size={15} />,
                onClick: () => onCreateFolderIn(menu.item.id),
              },
              { key: 'sep', divider: true },
            ]
          : []),
        {
          key: 'rename',
          label: '重命名',
          icon: <EditIcon size={15} />,
          onClick: () => onStartRename(menu.item),
        },
        {
          key: 'delete',
          label: '删除',
          icon: <TrashIcon size={15} />,
          danger: true,
          onClick: () => onRequestDelete(menu.item),
        },
      ]
    : [];

  const roots = index.childrenOf.get(null) ?? [];

  const dnd = {
    onDragStartItem: handleDragStartItem,
    onDragOverItem: handleDragOverItem,
    onDragLeaveItem: handleDragLeaveItem,
    onDropItem: handleDropItem,
    onDragEndItem: handleDragEndItem,
  };

  return (
    <>
      {roots.length === 0 ? (
        <div className="tree-empty">
          <FileIcon size={28} />
          <p className="tree-empty-title">还没有任何内容</p>
          <p className="tree-empty-desc">点击顶部「新建文档」或「新建文件夹」开始整理你的知识。</p>
        </div>
      ) : (
        <div className="tree-view" role="tree">
          {roots.map((item) => (
            <TreeItem
              key={item.id}
              item={item}
              depth={0}
              index={index}
              expandedIds={expandedIds}
              selectedDocId={selectedDocId}
              renamingId={renamingId}
              onToggleFolder={onToggleFolder}
              onSelectDoc={onSelectDoc}
              onRenameCommit={onRenameCommit}
              onRenameCancel={onRenameCancel}
              onOpenMenu={handleOpenMenu}
              {...dnd}
            />
          ))}
        </div>
      )}

      {menu && (
        <TreeContextMenu
          anchorX={menu.x}
          anchorY={menu.y}
          items={menuItems}
          onClose={() => setMenu(null)}
        />
      )}
    </>
  );
}
