import type { Document } from '../types/models';

/**
 * 文档内容在「纯文本（阶段二过渡）」与「TipTap JSON（阶段三起）」之间转换。
 * 统一放在这里，阶段三接入 TipTap 时无需改动存储与备份结构。
 */

/** 纯文本 → 最简 TipTap 文档 JSON：每一行一个段落，空行保留为空段落。 */
export function plainTextToDocJson(text: string): unknown {
  const lines = text.split('\n');
  return {
    type: 'doc',
    content: lines.map((line) =>
      line.length === 0
        ? { type: 'paragraph' }
        : { type: 'paragraph', content: [{ type: 'text', text: line }] },
    ),
  };
}

interface TiptapNode {
  type?: string;
  text?: string;
  content?: TiptapNode[];
  attrs?: Record<string, unknown>;
}

const BLOCK_TYPES = new Set([
  'paragraph',
  'heading',
  'listItem',
  'blockquote',
  'codeBlock',
  'bulletList',
  'orderedList',
  'horizontalRule',
]);

/** 递归提取 TipTap JSON 中的纯文本；块级节点之间补换行。 */
function collectText(node: unknown): string {
  if (!node || typeof node !== 'object') return '';
  const n = node as TiptapNode;
  if (n.type === 'text' && typeof n.text === 'string') return n.text;
  // 注意：空段落 / 空列表项等块级节点没有 content 数组，仍需补一个换行，否则空行会丢失
  const inner = Array.isArray(n.content) ? n.content.map(collectText).join('') : '';
  if (n.type && BLOCK_TYPES.has(n.type)) return `${inner}\n`;
  return inner;
}

/** 对外的纯文本提取：块间保留换行（含空段落形成的空行），仅去掉整体末尾多余换行。 */
export function extractTextFromDocJson(node: unknown): string {
  return collectText(node).replace(/\n+$/, '');
}

/**
 * 收集文档 JSON 中引用的全部图片 ID（自定义 image 节点的 attrs.imageId）。
 * 用于保存时与 images 表对账，清理已从正文删除的孤儿图片。
 */
export function collectImageIdsFromDocJson(node: unknown): Set<string> {
  const ids = new Set<string>();
  const walk = (value: unknown) => {
    if (!value || typeof value !== 'object') return;
    const n = value as TiptapNode;
    if (n.type === 'image' && n.attrs && typeof n.attrs.imageId === 'string') {
      ids.add(n.attrs.imageId);
    }
    if (Array.isArray(n.content)) n.content.forEach(walk);
  };
  walk(node);
  return ids;
}

/** 读取文档用于编辑器的纯文本：优先使用已落库的 textContent，缺失时从 JSON 提取。 */
export function docToPlainText(doc: Document): string {
  if (doc.textContent) return doc.textContent;
  if (doc.content) return extractTextFromDocJson(doc.content).replace(/\n$/, '');
  return '';
}
