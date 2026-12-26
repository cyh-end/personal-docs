import { useEffect, useRef } from 'react';
import { EditorContent, useEditor, type Editor, type JSONContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Link from '@tiptap/extension-link';
import Placeholder from '@tiptap/extension-placeholder';
import type { Document } from '../../types/models';
import { extractTextFromDocJson } from '../../utils/docContent';
import { saveImageFile } from '../../services/images';
import { DocImage } from './DocImage';
import { FormatToolbar } from './FormatToolbar';

interface DocEditorProps {
  doc: Document;
  /** 编辑器内容变化时上报（id 用于快速切换时校验归属）。 */
  onUpdate: (id: string, content: JSONContent, textContent: string) => void;
  /** 图片等需要尽快落库的操作完成后，请求立即保存（跳过防抖）。 */
  onRequestFlush?: () => void;
}

const EMPTY_DOC: JSONContent = { type: 'doc', content: [{ type: 'paragraph' }] };

export function DocEditor({ doc, onUpdate, onRequestFlush }: DocEditorProps) {
  const onUpdateRef = useRef(onUpdate);
  useEffect(() => {
    onUpdateRef.current = onUpdate;
  }, [onUpdate]);

  const flushRef = useRef(onRequestFlush);
  useEffect(() => {
    flushRef.current = onRequestFlush;
  }, [onRequestFlush]);

  const editorRef = useRef<Editor | null>(null);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
      }),
      Link.configure({
        openOnClick: false,
        autolink: true,
        linkOnPaste: true,
        HTMLAttributes: {
          target: '_blank',
          rel: 'noopener noreferrer',
        },
      }),
      Placeholder.configure({
        placeholder: '开始输入正文，停止输入约 0.6 秒后自动保存…',
      }),
      DocImage,
    ],
    content: (doc.content as JSONContent | null) ?? EMPTY_DOC,
    editorProps: {
      // 粘贴图片文件（截图 / 复制的图片）：存 IndexedDB，正文只留 imageId
      handlePaste: (_view, event) => {
        const files = pickImageFiles(event.clipboardData);
        if (files.length === 0) return false; // 其余（含网页富文本）走默认粘贴
        event.preventDefault();
        void insertImageFiles(editorRef.current, doc.id, files, {
          afterAll: () => flushRef.current?.(),
        });
        return true;
      },
      // 拖拽图片文件到编辑器：存库并插入到落点
      handleDrop: (view, event) => {
        const files = pickImageFiles(event.dataTransfer);
        if (files.length === 0) return false;
        event.preventDefault();
        const coords = view.posAtCoords({ left: event.clientX, top: event.clientY });
        void insertImageFiles(editorRef.current, doc.id, files, {
          atPos: coords?.pos,
          afterAll: () => flushRef.current?.(),
        });
        return true;
      },
      // 编辑态下 Cmd/Ctrl+点击链接，直接在新标签页打开（普通点击用于编辑链接）
      handleClick: (_view, _pos, event) => {
        if (!(event.metaKey || event.ctrlKey)) return false;
        const anchor = (event.target as HTMLElement | null)?.closest?.('a[href]') as
          | HTMLAnchorElement
          | null;
        if (anchor?.href) {
          event.preventDefault();
          window.open(anchor.href, '_blank', 'noopener,noreferrer');
          return true;
        }
        return false;
      },
    },
    onUpdate: ({ editor: ed }) => {
      const json = ed.getJSON();
      onUpdateRef.current(doc.id, json, extractTextFromDocJson(json));
    },
  });

  useEffect(() => {
    editorRef.current = editor;
  }, [editor]);

  if (!editor) {
    return (
      <div className="editor-loading">
        <span className="spinner" aria-hidden />
        正在加载编辑器…
      </div>
    );
  }

  return (
    <div className="doc-editor">
      <FormatToolbar
        editor={editor}
        onPickImageFiles={(files) =>
          void insertImageFiles(editor, doc.id, files, { afterAll: () => flushRef.current?.() })
        }
      />
      <EditorContent editor={editor} className="doc-editor-content" />
    </div>
  );
}

/** 从 ClipboardEvent / DragEvent 的 dataTransfer 中提取图片文件（files 与 items 不重复采集）。 */
function pickImageFiles(dataTransfer: DataTransfer | null): File[] {
  if (!dataTransfer) return [];
  const fromFiles = Array.from(dataTransfer.files ?? []).filter((f) => f.type.startsWith('image/'));
  if (fromFiles.length > 0) return fromFiles;
  const fromItems: File[] = [];
  for (const item of Array.from(dataTransfer.items ?? [])) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const file = item.getAsFile();
      if (file) fromItems.push(file);
    }
  }
  return fromItems;
}

/**
 * 先逐张把图片写入 images 表（拿到 imageId），再用一次 insertContent 批量插入。
 *
 * 为什么不能边存边逐张 insertContent：image 是 atom 节点，插入后选区会停在该图片的
 * NodeSelection 上；若紧接着再 insertContent，新图片会「替换」掉上一张而不是追加。
 * 批量插入节点数组可在同一个事务里顺序落位；每张图后补一个空段落，让光标落到文本段落，
 * 也方便继续输入。全部完成后调用 afterAll（立即触发一次保存，缩短引用未落库的窗口）。
 */
async function insertImageFiles(
  editor: Editor | null,
  documentId: string,
  files: File[],
  options?: { atPos?: number; afterAll?: () => void },
): Promise<void> {
  if (!editor || editor.isDestroyed) return;

  const records = [];
  for (const file of files) {
    try {
      const record = await saveImageFile(documentId, file, { fileName: file.name });
      records.push(record);
    } catch (err) {
      // 单张失败不影响其余图片；错误记录到控制台（图片保存失败通常是本地存储异常）
      console.error('图片保存失败', err);
    }
  }

  if (records.length > 0 && !editor.isDestroyed) {
    const nodes = records.flatMap((record) => [
      {
        type: 'image',
        attrs: { imageId: record.id, alt: record.fileName, title: record.fileName },
      },
      { type: 'paragraph' },
    ]);
    const chain = editor.chain().focus();
    if (typeof options?.atPos === 'number') chain.setTextSelection(options.atPos);
    chain.insertContent(nodes).run();
  }

  options?.afterAll?.();
}
