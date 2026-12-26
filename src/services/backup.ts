// 仅类型导入：JSZip 体积较大且只在导入/导出时使用，运行时改为按需动态 import 分包。
import type JSZip from 'jszip';
import { db, DB_VERSION } from '../db/database';
import { uid } from '../utils/format';
import { collectImageIdsFromDocJson } from '../utils/docContent';
import type { Document, Folder, ID, ImageRecord } from '../types/models';

/**
 * 备份 / 恢复服务（第一阶段数据可靠性的关键一环）。
 *
 * 备份 ZIP 结构：
 *   manifest.json   备份版本、数据结构版本、导出时间、计数、图片元数据清单
 *   folders.json    全部文件夹（保留原 ID / parentId / 排序 / 时间）
 *   documents.json  全部文档（content 为 TipTap JSON，图片只存 imageId 引用）
 *   images/         全部图片原始二进制，文件名 `<imageId>.<ext>`
 *
 * 设计要点：
 * - 导出只读取本地 IndexedDB，不发起任何网络请求；
 * - 导入先完整解析与校验（格式 / 版本 / 必需文件 / 图片完整性 / 引用完整性），
 *   校验通过后才在单个 Dexie 事务内写库，失败整体回滚，不留半套数据；
 * - 完整恢复清空 folders/documents/images 后写回（保留本机 settings 偏好）；
 * - 合并导入为所有节点生成新 ID，重映射 parentId、图片 documentId 与正文 imageId，
 *   并把导入节点排到各父级现有内容之后，绝不覆盖或删除现有数据。
 */

export const BACKUP_APP = 'personal-docs';
/** 备份文件格式版本（ZIP 内部结构演进时递增）。 */
export const BACKUP_VERSION = 1;
/** 当前应用能读取的数据结构版本（与 Dexie DB version 对齐）。 */
export const SUPPORTED_DATA_STRUCTURE_VERSION = DB_VERSION;

const MANIFEST_FILE = 'manifest.json';
const FOLDERS_FILE = 'folders.json';
const DOCUMENTS_FILE = 'documents.json';
const IMAGES_DIR = 'images';

export interface BackupImageMeta {
  id: ID;
  documentId: ID;
  mimeType: string;
  fileName: string;
  size: number;
  createdAt: number;
  /** ZIP 内相对路径 */
  file: string;
}

export interface BackupManifest {
  app: string;
  backupVersion: number;
  dataStructureVersion: number;
  exportedAt: string;
  exportedAtMs: number;
  counts: { folders: number; documents: number; images: number; bytes: number };
  images: BackupImageMeta[];
}

export interface ParsedBackup {
  manifest: BackupManifest;
  folders: Folder[];
  documents: Document[];
  images: Array<{ meta: BackupImageMeta; blob: Blob }>;
}

export interface ImportResult {
  mode: 'replace' | 'merge';
  folders: number;
  documents: number;
  images: number;
}

export type ProgressFn = (percent: number, label: string) => void;

/* ------------------------------ 工具函数 ------------------------------ */

function extForMime(mimeType?: string): string {
  const map: Record<string, string> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'image/bmp': 'bmp',
    'image/svg+xml': 'svg',
    'image/avif': 'avif',
  };
  if (mimeType && map[mimeType.toLowerCase()]) return map[mimeType.toLowerCase()];
  return 'bin';
}

function extFromFileName(fileName?: string): string | null {
  if (!fileName) return null;
  const dot = fileName.lastIndexOf('.');
  if (dot === -1 || dot === fileName.length - 1) return null;
  return fileName.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5) || null;
}

export function backupFileName(now: number = Date.now()): string {
  const d = new Date(now);
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  return `personal-docs-backup-${stamp}.zip`;
}

/** 触发浏览器下载一个 Blob。 */
export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // 稍后回收，确保下载已开始
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

async function readJsonArray<T>(zip: JSZip, path: string): Promise<T[]> {
  const file = zip.file(path);
  if (!file) throw new Error(`备份缺少必需文件 ${path}，可能不是完整的 Personal Docs 备份`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(await file.async('string'));
  } catch {
    throw new Error(`${path} 解析失败，备份文件已损坏`);
  }
  if (!Array.isArray(parsed)) throw new Error(`${path} 内容格式不正确（应为数组）`);
  return parsed as T[];
}

function normalizeFolder(raw: unknown, index: number): Folder {
  const f = (raw ?? {}) as Partial<Folder>;
  if (typeof f.id !== 'string' || !f.id) throw new Error(`folders.json 第 ${index + 1} 项缺少 id`);
  const now = typeof f.createdAt === 'number' ? f.createdAt : Date.now();
  return {
    id: f.id,
    parentId: typeof f.parentId === 'string' ? f.parentId : null,
    name: typeof f.name === 'string' && f.name.trim() ? f.name : '新建文件夹',
    sortOrder: typeof f.sortOrder === 'number' ? f.sortOrder : index,
    createdAt: now,
    updatedAt: typeof f.updatedAt === 'number' ? f.updatedAt : now,
    revision: typeof f.revision === 'number' ? f.revision : 1,
  };
}

function normalizeDocument(raw: unknown, index: number): Document {
  const d = (raw ?? {}) as Partial<Document>;
  if (typeof d.id !== 'string' || !d.id) throw new Error(`documents.json 第 ${index + 1} 项缺少 id`);
  const now = typeof d.createdAt === 'number' ? d.createdAt : Date.now();
  return {
    id: d.id,
    parentId: typeof d.parentId === 'string' ? d.parentId : null,
    title: typeof d.title === 'string' && d.title.trim() ? d.title : '无标题文档',
    content: d.content ?? null,
    textContent: typeof d.textContent === 'string' ? d.textContent : '',
    sortOrder: typeof d.sortOrder === 'number' ? d.sortOrder : index,
    createdAt: now,
    updatedAt: typeof d.updatedAt === 'number' ? d.updatedAt : now,
    revision: typeof d.revision === 'number' ? d.revision : 1,
  };
}

/** 递归替换 TipTap JSON 中所有 image 节点的 imageId（合并导入时重映射引用）。 */
export function rewriteImageIdsInDocJson(node: unknown, imageMap: Map<ID, ID>): unknown {
  if (Array.isArray(node)) return node.map((child) => rewriteImageIdsInDocJson(child, imageMap));
  if (node && typeof node === 'object') {
    const n = node as { type?: string; attrs?: Record<string, unknown>; content?: unknown };
    const clone: Record<string, unknown> = { ...(n as Record<string, unknown>) };
    if (n.type === 'image' && n.attrs && typeof n.attrs.imageId === 'string') {
      const nextId = imageMap.get(n.attrs.imageId);
      if (nextId) clone.attrs = { ...n.attrs, imageId: nextId };
    }
    if (Array.isArray(n.content)) {
      clone.content = n.content.map((child) => rewriteImageIdsInDocJson(child, imageMap));
    }
    return clone;
  }
  return node;
}

/* ------------------------------ 导出 ------------------------------ */

export async function exportBackup(onProgress?: ProgressFn): Promise<Blob> {
  const { default: JSZip } = await import('jszip');
  onProgress?.(2, '正在读取本地数据…');
  const [folders, documents, images] = await Promise.all([
    db.folders.toArray(),
    db.documents.toArray(),
    db.images.toArray(),
  ]);

  const zip = new JSZip();
  const imageDir = zip.folder(IMAGES_DIR)!;
  const imageMetas: BackupImageMeta[] = [];
  let totalBytes = 0;

  for (let i = 0; i < images.length; i += 1) {
    const img = images[i];
    const ext = extFromFileName(img.fileName) ?? extForMime(img.mimeType);
    const fileName = `${img.id}.${ext}`;
    imageDir.file(fileName, img.blob);
    imageMetas.push({
      id: img.id,
      documentId: img.documentId,
      mimeType: img.mimeType || 'image/png',
      fileName: img.fileName || fileName,
      size: img.size ?? img.blob.size,
      createdAt: img.createdAt,
      file: `${IMAGES_DIR}/${fileName}`,
    });
    totalBytes += img.size ?? img.blob.size;
    if (images.length > 0 && (i % 25 === 0 || i === images.length - 1)) {
      onProgress?.(Math.round(5 + (i / images.length) * 45), `正在打包图片 ${i + 1}/${images.length}`);
    }
  }

  const now = Date.now();
  const manifest: BackupManifest = {
    app: BACKUP_APP,
    backupVersion: BACKUP_VERSION,
    dataStructureVersion: SUPPORTED_DATA_STRUCTURE_VERSION,
    exportedAt: new Date(now).toISOString(),
    exportedAtMs: now,
    counts: {
      folders: folders.length,
      documents: documents.length,
      images: images.length,
      bytes: totalBytes,
    },
    images: imageMetas,
  };

  zip.file(MANIFEST_FILE, JSON.stringify(manifest, null, 2));
  zip.file(FOLDERS_FILE, JSON.stringify(folders, null, 2));
  zip.file(DOCUMENTS_FILE, JSON.stringify(documents, null, 2));

  onProgress?.(55, '正在压缩 ZIP…');
  const blob = await zip.generateAsync(
    {
      type: 'blob',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
    },
    (meta) => onProgress?.(55 + Math.round(meta.percent * 0.45), '正在压缩 ZIP…'),
  );
  onProgress?.(100, '导出完成');
  return blob;
}

/* ------------------------------ 解析与校验 ------------------------------ */

export async function parseBackup(file: File): Promise<ParsedBackup> {
  const { default: JSZip } = await import('jszip');
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(file);
  } catch {
    throw new Error('文件不是有效的 ZIP 压缩包，请选择 Personal Docs 导出的备份文件');
  }

  const manifestFile = zip.file(MANIFEST_FILE);
  if (!manifestFile) {
    throw new Error('备份缺少 manifest.json，可能不是 Personal Docs 的备份文件');
  }

  let manifest: BackupManifest;
  try {
    manifest = JSON.parse(await manifestFile.async('string')) as BackupManifest;
  } catch {
    throw new Error('manifest.json 解析失败，备份文件已损坏');
  }

  if (manifest.app !== BACKUP_APP) {
    throw new Error('这不是 Personal Docs 的备份文件（缺少正确的应用标识）');
  }
  if (typeof manifest.backupVersion !== 'number' || manifest.backupVersion > BACKUP_VERSION) {
    throw new Error(`备份格式版本 v${manifest.backupVersion ?? '?'} 高于当前应用支持的 v${BACKUP_VERSION}，请先升级应用`);
  }
  if ((manifest.dataStructureVersion ?? 1) > SUPPORTED_DATA_STRUCTURE_VERSION) {
    throw new Error('备份的数据结构版本高于当前应用，无法读取，请先升级应用');
  }

  const rawFolders = await readJsonArray<unknown>(zip, FOLDERS_FILE);
  const rawDocuments = await readJsonArray<unknown>(zip, DOCUMENTS_FILE);
  const folders = rawFolders.map(normalizeFolder);
  const documents = rawDocuments.map(normalizeDocument);

  const folderIds = new Set(folders.map((f) => f.id));
  const docIds = new Set(documents.map((d) => d.id));

  // 父级缺失不硬失败：把指向不存在文件夹的 parentId 兜底为根目录，避免节点在树中不可见
  for (const f of folders) {
    if (f.parentId && !folderIds.has(f.parentId)) f.parentId = null;
  }
  for (const d of documents) {
    if (d.parentId && !folderIds.has(d.parentId)) d.parentId = null;
  }

  // 图片清单：优先使用 manifest.images；缺失时回退扫描 images/ 目录（尽力兼容）
  const metas: BackupImageMeta[] = Array.isArray(manifest.images) ? manifest.images : [];
  const imageEntries: Array<{ meta: BackupImageMeta; blob: Blob }> = [];
  const usedPaths = new Set<string>();

  for (const meta of metas) {
    if (!meta || typeof meta.id !== 'string') continue;
    const path = meta.file || `${IMAGES_DIR}/${meta.id}.${extForMime(meta.mimeType)}`;
    usedPaths.add(path);
    const zipFile = zip.file(path);
    if (!zipFile) throw new Error(`备份缺少图片文件：${meta.fileName || meta.id}`);
    const rawBlob = await zipFile.async('blob');
    if (rawBlob.size === 0) throw new Error(`图片文件为空：${meta.fileName || meta.id}`);
    if (typeof meta.size === 'number' && meta.size > 0 && meta.size !== rawBlob.size) {
      throw new Error(`图片大小与清单不一致，备份可能已损坏：${meta.fileName || meta.id}`);
    }
    if (typeof meta.documentId !== 'string' || !docIds.has(meta.documentId)) {
      throw new Error(`图片「${meta.fileName || meta.id}」关联的文档不存在，备份不完整，已取消导入`);
    }
    // JSZip 解压出的 Blob 可能缺失原生 type，按清单 MIME 重新包装，保证预览与再次导出类型可靠
    const mimeType = meta.mimeType || rawBlob.type || 'image/png';
    const blob = rawBlob.type === mimeType ? rawBlob : new Blob([rawBlob], { type: mimeType });
    imageEntries.push({
      meta: {
        id: meta.id,
        documentId: meta.documentId,
        mimeType,
        fileName: meta.fileName || `${meta.id}.png`,
        size: blob.size,
        createdAt: typeof meta.createdAt === 'number' ? meta.createdAt : Date.now(),
        file: path,
      },
      blob,
    });
  }

  // 回退：manifest 未列清单但 images/ 下有文件时，按文件名（imageId）恢复
  const imageDir = zip.folder(IMAGES_DIR);
  if (imageDir && metas.length === 0) {
    const walk = async (dir: JSZip): Promise<void> => {
      const entries = Object.values(dir.files).filter((f) => !f.dir);
      for (const entry of entries) {
        const rawBlob = await entry.async('blob');
        const base = entry.name.split('/').pop() ?? entry.name;
        const id = base.replace(/\.[^.]+$/, '');
        const referencedDoc = documents.find((d) => collectImageIdsFromDocJson(d.content).has(id));
        if (!referencedDoc) continue; // 无法确定归属的孤立图片跳过
        const mimeType = rawBlob.type || 'image/png';
        const blob = rawBlob.type === mimeType ? rawBlob : new Blob([rawBlob], { type: mimeType });
        imageEntries.push({
          meta: {
            id,
            documentId: referencedDoc.id,
            mimeType,
            fileName: base,
            size: blob.size,
            createdAt: Date.now(),
            file: entry.name,
          },
          blob,
        });
      }
    };
    await walk(imageDir);
  }

  // 引用完整性：文档正文引用的每张图片都必须在备份中
  const imageIds = new Set(imageEntries.map((e) => e.meta.id));
  for (const doc of documents) {
    const refs = collectImageIdsFromDocJson(doc.content);
    for (const refId of refs) {
      if (!imageIds.has(refId)) {
        throw new Error(`文档「${doc.title}」引用的图片缺失（${refId.slice(0, 8)}…），备份不完整，已取消导入`);
      }
    }
  }

  return {
    manifest: {
      ...manifest,
      counts: {
        folders: folders.length,
        documents: documents.length,
        images: imageEntries.length,
        bytes: manifest.counts?.bytes ?? imageEntries.reduce((s, e) => s + e.blob.size, 0),
      },
    },
    folders,
    documents,
    images: imageEntries,
  };
}

/* ------------------------------ 导入 ------------------------------ */

/** 完整恢复：清空业务三表后写回备份；settings（本机偏好）保留。单事务原子完成。 */
export async function importBackupReplace(parsed: ParsedBackup): Promise<ImportResult> {
  const imageRecords: ImageRecord[] = parsed.images.map(({ meta, blob }) => ({ ...meta, blob }));

  await db.transaction('rw', db.folders, db.documents, db.images, async () => {
    await db.images.clear();
    await db.documents.clear();
    await db.folders.clear();
    await db.folders.bulkAdd(parsed.folders);
    await db.documents.bulkAdd(parsed.documents);
    await db.images.bulkAdd(imageRecords);
  });

  return {
    mode: 'replace',
    folders: parsed.folders.length,
    documents: parsed.documents.length,
    images: imageRecords.length,
  };
}

/**
 * 合并导入：保留现有数据，备份内容全部作为新副本加入。
 * 所有 folder/document/image 都生成新 ID，并修复 parentId、图片 documentId、
 * 正文 imageId 三类关联；排序接到各父级现有内容之后。单事务原子完成。
 */
export async function importBackupMerge(parsed: ParsedBackup): Promise<ImportResult> {
  const folderMap = new Map<ID, ID>();
  const docMap = new Map<ID, ID>();
  const imageMap = new Map<ID, ID>();
  for (const f of parsed.folders) folderMap.set(f.id, uid());
  for (const d of parsed.documents) docMap.set(d.id, uid());
  for (const img of parsed.images) imageMap.set(img.meta.id, uid());

  const newFolders: Folder[] = parsed.folders.map((f) => ({
    ...f,
    id: folderMap.get(f.id)!,
    parentId: f.parentId && folderMap.has(f.parentId) ? folderMap.get(f.parentId)! : null,
  }));

  const newDocuments: Document[] = parsed.documents.map((d) => ({
    ...d,
    id: docMap.get(d.id)!,
    parentId: d.parentId && folderMap.has(d.parentId) ? folderMap.get(d.parentId)! : null,
    content: rewriteImageIdsInDocJson(d.content, imageMap),
  }));

  const newImages: ImageRecord[] = parsed.images.map(({ meta, blob }) => ({
    ...meta,
    id: imageMap.get(meta.id)!,
    // parseBackup 已保证 meta.documentId 对应备份内文档，docMap 必有映射
    documentId: docMap.get(meta.documentId)!,
    blob,
  }));

  // 按新的 parentId 分组，把导入节点的 sortOrder 接到该父级现有（含同批）节点之后，
  // 组内保持备份中的相对顺序（文件夹与文档混合编号，与树的同级排序一致）。
  const groups = new Map<ID | null, Array<{ sortOrder: number }>>();
  const collect = (pid: ID | null, item: { sortOrder: number }) => {
    const list = groups.get(pid) ?? [];
    list.push(item);
    groups.set(pid, list);
  };
  newFolders.forEach((f) => collect(f.parentId, f));
  newDocuments.forEach((d) => collect(d.parentId, d));

  await db.transaction('rw', db.folders, db.documents, db.images, async () => {
    const [existingFolders, existingDocuments] = await Promise.all([
      db.folders.toArray(),
      db.documents.toArray(),
    ]);
    const maxSort = new Map<ID | null, number>();
    const bump = (pid: ID | null, sortOrder: number) => {
      const cur = maxSort.get(pid) ?? -1;
      if (sortOrder > cur) maxSort.set(pid, sortOrder);
    };
    existingFolders.forEach((f) => bump(f.parentId, f.sortOrder));
    existingDocuments.forEach((d) => bump(d.parentId, d.sortOrder));

    for (const [pid, items] of groups) {
      items.sort((a, b) => a.sortOrder - b.sortOrder);
      let cursor = (maxSort.get(pid) ?? -1) + 1;
      for (const item of items) item.sortOrder = cursor++;
      maxSort.set(pid, cursor - 1);
    }

    await db.folders.bulkAdd(newFolders);
    await db.documents.bulkAdd(newDocuments);
    await db.images.bulkAdd(newImages);
  });

  return {
    mode: 'merge',
    folders: newFolders.length,
    documents: newDocuments.length,
    images: newImages.length,
  };
}
