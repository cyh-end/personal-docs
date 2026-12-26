import type { Document, Folder, ID, TreeItemData } from '../types/models';

/**
 * 把扁平的 folders / documents 列表在内存中构建成树索引。
 * 1000 篇文档级别下全量加载 + 内存分组足够轻量，
 * 避免每次展开都查库，也让拖拽重排后的排序计算更简单。
 */
export interface TreeIndex {
  folderById: Map<ID, Folder>;
  docById: Map<ID, Document>;
  /** key 为 parentId（根目录为 null），value 为该层级混合排序后的节点 */
  childrenOf: Map<ID | null, TreeItemData[]>;
  /** 从根到指定文件夹的祖先链（含自身）；folderId 为 null 时返回空数组 */
  folderPath: (folderId: ID | null) => Folder[];
  /** 文档所在目录的祖先链（根 -> 直接父文件夹） */
  documentFolderPath: (doc: Document) => Folder[];
}

function folderToItem(f: Folder): TreeItemData {
  return {
    id: f.id,
    type: 'folder',
    parentId: f.parentId,
    name: f.name,
    sortOrder: f.sortOrder,
    updatedAt: f.updatedAt,
    raw: f,
  };
}

function docToItem(d: Document): TreeItemData {
  return {
    id: d.id,
    type: 'document',
    parentId: d.parentId,
    name: d.title?.trim() || '无标题文档',
    sortOrder: d.sortOrder,
    updatedAt: d.updatedAt,
    raw: d,
  };
}

function compareItems(a: TreeItemData, b: TreeItemData): number {
  if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
  if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
  return a.name.localeCompare(b.name, 'zh-Hans-CN');
}

export function buildTreeIndex(folders: Folder[], documents: Document[]): TreeIndex {
  const folderById = new Map<ID, Folder>(folders.map((f) => [f.id, f]));
  const docById = new Map<ID, Document>(documents.map((d) => [d.id, d]));
  const childrenOf = new Map<ID | null, TreeItemData[]>();

  const ensure = (pid: ID | null): TreeItemData[] => {
    let arr = childrenOf.get(pid);
    if (!arr) {
      arr = [];
      childrenOf.set(pid, arr);
    }
    return arr;
  };

  for (const f of folders) ensure(f.parentId).push(folderToItem(f));
  for (const d of documents) ensure(d.parentId).push(docToItem(d));
  for (const arr of childrenOf.values()) arr.sort(compareItems);

  const folderPath = (folderId: ID | null): Folder[] => {
    const path: Folder[] = [];
    let current = folderId ? folderById.get(folderId) : undefined;
    const guard = new Set<ID>();
    while (current && !guard.has(current.id)) {
      guard.add(current.id);
      path.unshift(current);
      current = current.parentId ? folderById.get(current.parentId) : undefined;
    }
    return path;
  };

  const documentFolderPath = (doc: Document): Folder[] => folderPath(doc.parentId);

  return { folderById, docById, childrenOf, folderPath, documentFolderPath };
}

/** 同级下一个排序值（追加到末尾）。 */
export function nextSortOrder(items: Array<{ sortOrder: number }>): number {
  if (items.length === 0) return 0;
  return Math.max(...items.map((i) => i.sortOrder)) + 1;
}

/** 目录路径文本：根目录返回「根目录」，否则「工作 / 项目A」。 */
export function pathLabel(path: Folder[]): string {
  return path.length === 0 ? '根目录' : path.map((f) => f.name).join(' / ');
}

/** 判断 candidateId 是否为 ancestorId 的后代（含自身），用于禁止把文件夹拖入自己的子孙。 */
export function isSelfOrDescendant(
  index: TreeIndex,
  candidateId: ID,
  ancestorId: ID,
): boolean {
  if (candidateId === ancestorId) return true;
  const candidate = index.folderById.get(candidateId);
  if (!candidate) return false;
  let pid = candidate.parentId;
  const guard = new Set<ID>();
  while (pid && !guard.has(pid)) {
    if (pid === ancestorId) return true;
    guard.add(pid);
    const parent = index.folderById.get(pid);
    pid = parent?.parentId ?? null;
  }
  return false;
}
