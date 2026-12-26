import { db } from '../db/database';
import { uid } from '../utils/format';
import type { ID, ImageRecord } from '../types/models';

/**
 * 图片二进制的唯一读写入口。
 * 图片以 Blob 存入 images 表，文档正文只保存 imageId 引用。
 */

/** 保存一张图片文件，返回含新 id 的记录（调用方随后把 id 写入文档 JSON）。 */
export async function saveImageFile(
  documentId: ID,
  file: Blob,
  meta?: { fileName?: string; mimeType?: string },
): Promise<ImageRecord> {
  const mimeType = file.type || meta?.mimeType || 'image/png';
  const fileName =
    meta?.fileName ?? (file instanceof File ? file.name : 'pasted-image.png');
  const record: ImageRecord = {
    id: uid(),
    documentId,
    blob: file,
    mimeType,
    fileName,
    size: file.size,
    createdAt: Date.now(),
  };
  await db.images.put(record);
  return record;
}

export async function getImageRecord(id: ID): Promise<ImageRecord | undefined> {
  return db.images.get(id);
}

export async function bulkDeleteImages(ids: ID[]): Promise<void> {
  if (ids.length === 0) return;
  await db.images.bulkDelete(ids);
}
