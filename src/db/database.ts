import Dexie, { type Table } from 'dexie';
import type { AppSettings, Document, Folder, ImageRecord } from '../types/models';

export const DB_NAME = 'personal-docs-db';
export const DB_VERSION = 1;
export const SETTINGS_KEY = 'app';

/**
 * 本地数据库。
 * 所有私人文档、图片均只保存在当前浏览器的 IndexedDB 中，
 * 不经过任何网络请求，也不会进入 Git 仓库。
 */
export class PersonalDocsDB extends Dexie {
  folders!: Table<Folder, string>;
  documents!: Table<Document, string>;
  images!: Table<ImageRecord, string>;
  settings!: Table<AppSettings, string>;

  constructor() {
    super(DB_NAME);
    this.version(DB_VERSION).stores({
      // 索引字段用于查询；其余字段（含预留字段）直接随记录存储，无需建索引。
      folders: 'id, parentId, sortOrder, updatedAt',
      documents: 'id, parentId, sortOrder, updatedAt, textContent',
      images: 'id, documentId, createdAt',
      settings: 'key',
    });
  }
}

export const db = new PersonalDocsDB();

export const DEFAULT_SETTINGS: AppSettings = {
  key: SETTINGS_KEY,
  sidebarWidth: 260,
  expandedFolderIds: [],
  lastOpenedDocumentId: null,
  editorPrefs: {
    fontSize: 15,
    lineHeight: 1.75,
  },
  updatedAt: Date.now(),
};

/** 读取设置；不存在时写入默认值（保证单行始终存在）。 */
export async function getSettings(): Promise<AppSettings> {
  const existing = await db.settings.get(SETTINGS_KEY);
  if (existing) {
    return {
      ...DEFAULT_SETTINGS,
      ...existing,
      editorPrefs: { ...DEFAULT_SETTINGS.editorPrefs, ...(existing.editorPrefs ?? {}) },
    };
  }
  await db.settings.put(DEFAULT_SETTINGS);
  return DEFAULT_SETTINGS;
}

/** 局部更新设置并持久化。 */
export async function saveSettings(patch: Partial<Omit<AppSettings, 'key'>>): Promise<AppSettings> {
  const current = await getSettings();
  const next: AppSettings = {
    ...current,
    ...patch,
    key: SETTINGS_KEY,
    editorPrefs: { ...current.editorPrefs, ...(patch.editorPrefs ?? {}) },
    updatedAt: Date.now(),
  };
  await db.settings.put(next);
  return next;
}
