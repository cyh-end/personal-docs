import { db } from '../db/database';
import { uid } from '../utils/format';
import { buildTreeIndex, nextSortOrder, type TreeIndex } from '../utils/tree';
import { planMove, type DropTarget } from '../utils/move';
import { collectImageIdsFromDocJson } from '../utils/docContent';
import type { Document, Folder, ID, NodeType } from '../types/models';

/**
 * 所有写操作的唯一入口，便于统一保证：
 * - 排序值计算一致
 * - 关联数据使用 Dexie 事务（级联删除、文档+图片一致性、导入恢复）
 * - updatedAt / revision 维护一致
 */

async function siblingItems(parentId: ID | null): Promise<Array<{ sortOrder: number }>> {
  const [folders, documents] = await Promise.all([
    db.folders.filter((f) => f.parentId === parentId).toArray(),
    db.documents.filter((d) => d.parentId === parentId).toArray(),
  ]);
  return [...folders, ...documents];
}

/** 从数据库读取全量数据并构建树索引（写操作前取最新状态，避免使用过期内存索引）。 */
export async function loadTreeIndex(): Promise<TreeIndex> {
  const [folders, documents] = await Promise.all([
    db.folders.toArray(),
    db.documents.toArray(),
  ]);
  return buildTreeIndex(folders, documents);
}

export async function createFolder(parentId: ID | null = null, name?: string): Promise<Folder> {
  const siblings = await siblingItems(parentId);
  const now = Date.now();
  const folder: Folder = {
    id: uid(),
    parentId,
    name: (name ?? '').trim() || '新建文件夹',
    sortOrder: nextSortOrder(siblings),
    createdAt: now,
    updatedAt: now,
    revision: 1,
  };
  await db.folders.add(folder);
  return folder;
}

export async function createDocument(parentId: ID | null = null, title?: string): Promise<Document> {
  const siblings = await siblingItems(parentId);
  const now = Date.now();
  const doc: Document = {
    id: uid(),
    parentId,
    title: (title ?? '').trim() || '无标题文档',
    content: null,
    textContent: '',
    sortOrder: nextSortOrder(siblings),
    createdAt: now,
    updatedAt: now,
    revision: 1,
  };
  await db.documents.add(doc);
  return doc;
}

export async function renameFolder(id: ID, name: string): Promise<void> {
  const trimmed = name.trim();
  if (!trimmed) throw new Error('文件夹名称不能为空');
  await db.folders.update(id, { name: trimmed, updatedAt: Date.now() });
}

export async function renameDocument(id: ID, title: string): Promise<void> {
  const trimmed = title.trim();
  if (!trimmed) throw new Error('文档标题不能为空');
  await db.documents.update(id, { title: trimmed, updatedAt: Date.now() });
}

/**
 * 保存文档内容（标题 / TipTap JSON / 纯文本）。
 * 事务同时覆盖 documents 与 images：
 * - 新图片在插入时已先写入 images 表（documentId 已绑定），因此正文引用一定能找到 Blob；
 * - 本次内容若携带 content，则在同一事务内删除「属于本文档、但最新 JSON 已不再引用」的
 *   孤儿图片（用户在编辑器里删掉图片节点后，对应 Blob 随之清理）。
 * 文档更新与图片清理要么一起成功，要么一起回滚，不会留下半套关联数据。
 */
export async function saveDocumentContent(
  id: ID,
  patch: { title?: string; content?: unknown; textContent?: string },
): Promise<void> {
  await db.transaction('rw', db.documents, db.images, async () => {
    const existing = await db.documents.get(id);
    if (!existing) throw new Error('文档不存在或已被删除，保存失败');
    const now = Date.now();
    await db.documents.update(id, {
      ...patch,
      updatedAt: now,
      revision: (existing.revision ?? 1) + 1,
    });

    if (patch.content !== undefined) {
      const referenced = collectImageIdsFromDocJson(patch.content);
      const ownedIds = await db.images.where('documentId').equals(id).primaryKeys();
      const staleIds = ownedIds.filter((imageId) => !referenced.has(imageId));
      if (staleIds.length > 0) await db.images.bulkDelete(staleIds);
    }
  });
}

export interface DeleteResult {
  folderIds: ID[];
  documentIds: ID[];
  imageCount: number;
}

/** 删除单篇文档及其图片（事务）。 */
export async function deleteDocumentCascade(docId: ID): Promise<DeleteResult> {
  return db.transaction('rw', db.documents, db.images, async () => {
    const imageIds = await db.images.where('documentId').equals(docId).primaryKeys();
    if (imageIds.length > 0) await db.images.bulkDelete(imageIds);
    await db.documents.delete(docId);
    return { folderIds: [], documentIds: [docId], imageCount: imageIds.length };
  });
}

/**
 * 删除文件夹，并级联删除其全部子孙文件夹、文档与图片。
 * 整个过程在一个事务内，失败全部回滚，不会留下半套数据。
 */
export async function deleteFolderCascade(folderId: ID): Promise<DeleteResult> {
  return db.transaction('rw', db.folders, db.documents, db.images, async () => {
    const allFolders = await db.folders.toArray();
    const byParent = new Map<ID | null, Folder[]>();
    for (const f of allFolders) {
      const list = byParent.get(f.parentId) ?? [];
      list.push(f);
      byParent.set(f.parentId, list);
    }

    // BFS 收集自身及所有子孙文件夹
    const folderIds: ID[] = [];
    const queue: ID[] = [folderId];
    const seen = new Set<ID>();
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (seen.has(current)) continue;
      seen.add(current);
      folderIds.push(current);
      for (const child of byParent.get(current) ?? []) queue.push(child.id);
    }

    const allDocuments = await db.documents.toArray();
    const documentIds = allDocuments
      .filter((d) => d.parentId !== null && folderIds.includes(d.parentId))
      .map((d) => d.id);

    const imageIds =
      documentIds.length > 0
        ? await db.images.where('documentId').anyOf(documentIds).primaryKeys()
        : [];

    if (imageIds.length > 0) await db.images.bulkDelete(imageIds);
    if (documentIds.length > 0) await db.documents.bulkDelete(documentIds);
    await db.folders.bulkDelete(folderIds);

    return { folderIds, documentIds, imageCount: imageIds.length };
  });
}

/** 统计一个文件夹子树内的文件夹数（不含自身）与文档数，用于删除确认文案。 */
export function countFolderContents(index: TreeIndex, folderId: ID): { folders: number; documents: number } {
  let folders = 0;
  let documents = 0;
  const queue: ID[] = [folderId];
  const seen = new Set<ID>();
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (seen.has(current)) continue;
    seen.add(current);
    for (const item of index.childrenOf.get(current) ?? []) {
      if (item.type === 'folder') {
        folders += 1;
        queue.push(item.id);
      } else {
        documents += 1;
      }
    }
  }
  return { folders, documents };
}

/**
 * 拖拽移动 / 排序：先基于最新数据规划，再在单个事务内写回所有受影响节点。
 * 非法放置（如拖入自身子孙）抛出错误，由 UI 提示。
 */
export async function applyMove(
  draggedId: ID,
  draggedType: NodeType,
  target: DropTarget,
): Promise<{ moved: boolean }> {
  const index = await loadTreeIndex();
  const plan = planMove(index, draggedId, draggedType, target);

  if (!plan.ok) {
    if (plan.noop) return { moved: false };
    throw new Error(plan.error ?? '无法移动到该位置');
  }

  await db.transaction('rw', db.folders, db.documents, async () => {
    for (const [id, update] of plan.updates) {
      if (index.folderById.has(id)) {
        await db.folders.update(id, { parentId: update.parentId, sortOrder: update.sortOrder });
      } else if (index.docById.has(id)) {
        await db.documents.update(id, { parentId: update.parentId, sortOrder: update.sortOrder });
      }
    }
  });

  return { moved: true };
}
