import type { Document } from '../types/models';
import { pathLabel, type TreeIndex } from './tree';

/**
 * 本地全文搜索（第一阶段不引入搜索引擎）：
 * 数据量在 1000 篇文档量级，直接在已加载到内存的 documents 上做
 * 标题 + 纯文本正文的大小写不敏感子串匹配即可，避免每次按键查库。
 */

export interface SearchHit {
  doc: Document;
  title: string;
  /** 所属目录的完整路径，根目录为「根目录」 */
  folderPath: string;
  /** 命中片段（已把换行压成空格、裁剪到命中附近） */
  snippet: string;
  matchInTitle: boolean;
  matchInBody: boolean;
}

const SNIPPET_RADIUS = 38;
export const SEARCH_LIMIT = 50;

/** 生成命中位置附近的纯文本片段；优先正文命中，其次用标题。 */
function buildSnippet(doc: Document, queryLower: string): { snippet: string; inTitle: boolean; inBody: boolean } {
  const title = doc.title ?? '';
  const body = doc.textContent ?? '';
  const titleLower = title.toLowerCase();
  const bodyLower = body.toLowerCase();
  const inTitle = titleLower.includes(queryLower);
  const bodyIndex = bodyLower.indexOf(queryLower);
  const inBody = bodyIndex !== -1;

  if (inBody) {
    const start = Math.max(0, bodyIndex - SNIPPET_RADIUS);
    const end = Math.min(body.length, bodyIndex + queryLower.length + SNIPPET_RADIUS);
    const raw = body.slice(start, end).replace(/\s+/g, ' ').trim();
    const prefix = start > 0 ? '…' : '';
    const suffix = end < body.length ? '…' : '';
    return { snippet: `${prefix}${raw}${suffix}`, inTitle, inBody };
  }
  return { snippet: title, inTitle, inBody };
}

/**
 * 执行搜索。
 * @param documents 已在内存中的全部文档（来自 useLiveQuery，不额外查库）
 * @param index     树索引，用于计算所属目录路径
 */
export function searchDocuments(
  documents: Document[],
  index: TreeIndex,
  query: string,
  limit: number = SEARCH_LIMIT,
): SearchHit[] {
  const q = query.trim();
  if (!q) return [];
  const qLower = q.toLowerCase();

  const hits: SearchHit[] = [];
  for (const doc of documents) {
    const title = doc.title ?? '';
    const body = doc.textContent ?? '';
    const inTitle = title.toLowerCase().includes(qLower);
    const inBody = body.toLowerCase().includes(qLower);
    if (!inTitle && !inBody) continue;

    const { snippet } = buildSnippet(doc, qLower);
    hits.push({
      doc,
      title: title.trim() || '无标题文档',
      folderPath: pathLabel(index.documentFolderPath(doc)),
      snippet,
      matchInTitle: inTitle,
      matchInBody: inBody,
    });
  }

  // 标题命中优先；同级按更新时间倒序
  hits.sort((a, b) => {
    if (a.matchInTitle !== b.matchInTitle) return a.matchInTitle ? -1 : 1;
    return b.doc.updatedAt - a.doc.updatedAt;
  });
  return hits.slice(0, limit);
}

export interface TextSegment {
  text: string;
  hit: boolean;
}

/** 把文本按查询词切分，供高亮渲染（大小写不敏感，保留原始大小写）。 */
export function highlightSegments(text: string, query: string): TextSegment[] {
  const q = query.trim();
  if (!q) return [{ text, hit: false }];
  const lower = text.toLowerCase();
  const qLower = q.toLowerCase();
  const segments: TextSegment[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    const idx = lower.indexOf(qLower, cursor);
    if (idx === -1) {
      segments.push({ text: text.slice(cursor), hit: false });
      break;
    }
    if (idx > cursor) segments.push({ text: text.slice(cursor, idx), hit: false });
    segments.push({ text: text.slice(idx, idx + q.length), hit: true });
    cursor = idx + q.length;
  }
  return segments;
}
