import type { ID, NodeType } from '../types/models';
import { isSelfOrDescendant, type TreeIndex } from './tree';

/**
 * 拖拽落点：
 * - before / after：放到目标节点的前/后（同父排序，或跨父移动到该位置）
 * - inside：放进目标文件夹内部（仅文件夹可作为 inside 目标）
 */
export type DropPosition = 'before' | 'after' | 'inside';

export interface DropTarget {
  position: DropPosition;
  targetId: ID;
}

export interface MoveUpdate {
  parentId: ID | null;
  sortOrder: number;
}

export type MovePlanResult =
  | { ok: true; draggedId: ID; updates: Map<ID, MoveUpdate> }
  | { ok: false; noop?: boolean; error?: string };

/**
 * 纯函数：根据当前树索引与拖拽落点，计算需要写回的 parentId / sortOrder。
 * 不触碰数据库，便于单元测试；service 层在事务中按结果批量写入。
 *
 * 关键约束：文件夹不能移动到它自己或它的任意子孙文件夹/文档旁边，
 * 否则会形成 parentId 循环。
 */
export function planMove(
  index: TreeIndex,
  draggedId: ID,
  draggedType: NodeType,
  target: DropTarget,
): MovePlanResult {
  const draggedFolder = index.folderById.get(draggedId);
  const draggedDoc = index.docById.get(draggedId);

  if (draggedType === 'folder' && !draggedFolder) {
    return { ok: false, error: '源文件夹不存在' };
  }
  if (draggedType === 'document' && !draggedDoc) {
    return { ok: false, error: '源文档不存在' };
  }

  const sourceParent: ID | null =
    draggedType === 'folder' ? draggedFolder!.parentId : draggedDoc!.parentId;

  // 解析落点所在的父级
  let targetParent: ID | null;
  if (target.position === 'inside') {
    const folder = index.folderById.get(target.targetId);
    if (!folder) return { ok: false, error: '只能放入文件夹中' };
    targetParent = folder.id;
  } else {
    const targetFolder = index.folderById.get(target.targetId);
    const targetDoc = index.docById.get(target.targetId);
    const targetNode = targetFolder ?? targetDoc;
    if (!targetNode) return { ok: false, error: '目标节点不存在' };
    targetParent = targetNode.parentId;

    // 拖到自己的前/后，顺序无变化
    if (target.targetId === draggedId) return { ok: false, noop: true };
  }

  // 循环保护：目标父级是被拖文件夹自身或其子孙时拒绝
  if (
    draggedType === 'folder' &&
    targetParent !== null &&
    isSelfOrDescendant(index, targetParent, draggedId)
  ) {
    return { ok: false, error: '不能移动到它自己或它的子文件夹中' };
  }

  const sourceList = index.childrenOf.get(sourceParent)?.map((i) => i.id) ?? [];
  const targetList = index.childrenOf.get(targetParent)?.map((i) => i.id) ?? [];
  const updates = new Map<ID, MoveUpdate>();

  // 同层级内排序
  if (sourceParent === targetParent) {
    const next = targetList.filter((id) => id !== draggedId);
    let insertAt: number;

    if (target.position === 'inside') {
      insertAt = next.length;
    } else {
      const idx = next.indexOf(target.targetId);
      if (idx === -1) return { ok: false, error: '目标位置无效' };
      insertAt = target.position === 'before' ? idx : idx + 1;
    }

    next.splice(insertAt, 0, draggedId);
    next.forEach((id, i) => updates.set(id, { parentId: targetParent, sortOrder: i }));
    return { ok: true, draggedId, updates };
  }

  // 跨父移动：原父级剩余节点重新连续编号
  const sourceRemaining = sourceList.filter((id) => id !== draggedId);
  sourceRemaining.forEach((id, i) =>
    updates.set(id, { parentId: sourceParent, sortOrder: i }),
  );

  // 目标父级插入
  const next = targetList.filter((id) => id !== draggedId);
  let insertAt: number;
  if (target.position === 'inside') {
    insertAt = next.length;
  } else {
    const idx = next.indexOf(target.targetId);
    if (idx === -1) return { ok: false, error: '目标位置无效' };
    insertAt = target.position === 'before' ? idx : idx + 1;
  }
  next.splice(insertAt, 0, draggedId);
  next.forEach((id, i) => updates.set(id, { parentId: targetParent, sortOrder: i }));

  return { ok: true, draggedId, updates };
}
