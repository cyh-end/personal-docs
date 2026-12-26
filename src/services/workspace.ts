import { db } from '../db/database';
import { uid } from '../utils/format';
import { nextSortOrder } from '../utils/tree';
import type { Document, Folder, ID } from '../types/models';

/**
 * 所有写操作的唯一入口，便于统一保证：
 * - 排序值计算一致
 * - 关联数据使用 Dexie 事务（阶段三图片、阶段四导入）
 * - updatedAt / revision 维护一致
 */

async function siblingItems(parentId: ID | null): Promise<Array<{ sortOrder: number }>> {
  const [folders, documents] = await Promise.all([
    db.folders.filter((f) => f.parentId === parentId).toArray(),
    db.documents.filter((d) => d.parentId === parentId).toArray(),
  ]);
  return [...folders, ...documents];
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
