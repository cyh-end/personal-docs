/**
 * 领域模型与 Dexie 表结构对应。
 * 所有时间字段均为毫秒时间戳（number），便于排序与备份序列化。
 */

export type ID = string;

/** 文件夹节点（folders 表） */
export interface Folder {
  id: ID;
  /** 父文件夹 ID；根目录为 null */
  parentId: ID | null;
  name: string;
  /** 同一 parentId 下的排序值，越小越靠前 */
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
  /** 以下为未来多端同步预留字段，第一阶段仅存储、不实现同步逻辑 */
  revision?: number;
  deletedAt?: number | null;
  lastModifiedDeviceId?: string;
}

/** 文档节点（documents 表） */
export interface Document {
  id: ID;
  parentId: ID | null;
  title: string;
  /** TipTap JSON（ProseMirror 文档节点）；未编辑过为 null */
  content: unknown | null;
  /** 由 content 提取的纯文本，用于全文搜索 */
  textContent: string;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
  revision?: number;
  deletedAt?: number | null;
  lastModifiedDeviceId?: string;
}

/**
 * 图片二进制记录（images 表）。
 * 图片以 Blob 单独存储，文档正文只保存 imageId 引用，
 * 避免 Base64 内嵌导致文档数据膨胀。
 */
export interface ImageRecord {
  id: ID;
  /** 所属文档 ID（删除文档时据此清理） */
  documentId: ID;
  blob: Blob;
  mimeType: string;
  fileName: string;
  size: number;
  createdAt: number;
}

/** 应用设置（settings 表，固定单行 key='app'） */
export interface AppSettings {
  key: 'app';
  /** 左侧目录栏宽度（px） */
  sidebarWidth: number;
  /** 展开的文件夹 ID 列表 */
  expandedFolderIds: ID[];
  /** 最近打开的文档 ID */
  lastOpenedDocumentId: ID | null;
  editorPrefs: {
    fontSize: number;
    lineHeight: number;
  };
  updatedAt: number;
}

/** 树节点类型 */
export type NodeType = 'folder' | 'document';

/** 统一的树节点视图模型（文件夹与文档混合排序） */
export interface TreeItemData {
  id: ID;
  type: NodeType;
  parentId: ID | null;
  /** 文件夹取 name，文档取 title */
  name: string;
  sortOrder: number;
  updatedAt: number;
  raw: Folder | Document;
}

/** 保存状态（自动保存指示器） */
export type SaveStatus = 'idle' | 'pending' | 'saving' | 'saved' | 'error';
