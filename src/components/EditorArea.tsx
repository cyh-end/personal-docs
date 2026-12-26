import { useEffect, useRef, type CSSProperties } from 'react';
import type { Document } from '../types/models';
import type { DocumentEditorApi } from '../hooks/useDocumentEditor';
import { formatDateTime } from '../utils/format';
import { DocPlusIcon, FileIcon, FolderPlusIcon, RefreshIcon } from './icons';
import { DocEditor } from './editor/DocEditor';

interface EditorAreaProps {
  doc: Document | null;
  editor: DocumentEditorApi;
  /** 编辑器字号 / 行高偏好（来自 settings，作用于正文 CSS 变量） */
  editorPrefs: { fontSize: number; lineHeight: number } | null;
  /** 递增该值会聚焦并全选标题（新建文档后） */
  titleFocusToken: number;
  onCreateDoc: () => void;
  onCreateFolder: () => void;
}

export function EditorArea({
  doc,
  editor,
  editorPrefs,
  titleFocusToken,
  onCreateDoc,
  onCreateFolder,
}: EditorAreaProps) {
  const titleRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (titleFocusToken > 0) {
      const el = titleRef.current;
      if (el) {
        el.focus();
        el.select();
      }
    }
  }, [titleFocusToken]);

  const pageStyle = editorPrefs
    ? ({
        '--editor-font-size': `${editorPrefs.fontSize}px`,
        '--editor-line-height': String(editorPrefs.lineHeight),
      } as CSSProperties)
    : undefined;

  if (!doc) {
    return (
      <main className="editor-area editor-empty">
        <div className="empty-state">
          <span className="empty-icon">
            <FileIcon size={34} />
          </span>
          <h2 className="empty-title">选择一篇文档开始阅读</h2>
          <p className="empty-desc">
            左侧目录会展示你所有的文件夹和文档；也可以立即新建一篇，内容会自动保存在当前浏览器。
          </p>
          <div className="empty-actions">
            <button type="button" className="btn btn-primary" onClick={onCreateDoc}>
              <DocPlusIcon size={16} />
              新建文档
            </button>
            <button type="button" className="btn btn-ghost" onClick={onCreateFolder}>
              <FolderPlusIcon size={16} />
              新建文件夹
            </button>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="editor-area">
      <article className="editor-page" style={pageStyle}>
        {editor.status === 'error' && (
          <div className="save-error-banner" role="alert">
            <span>
              自动保存失败：{editor.errorMessage ?? '本地数据库写入异常'}。当前内容仍保留在页面中，请重试。
            </span>
            <button type="button" className="btn btn-danger btn-sm" onClick={editor.retry}>
              <RefreshIcon size={13} />
              重试保存
            </button>
          </div>
        )}

        <input
          ref={titleRef}
          className="doc-title-input"
          value={editor.title}
          placeholder="无标题文档"
          onChange={(e) => editor.updateTitle(e.target.value)}
          aria-label="文档标题"
        />

        <div className="doc-meta">
          <span>创建于 {formatDateTime(doc.createdAt)}</span>
          <span className="meta-dot">·</span>
          <span>最后更新 {formatDateTime(doc.updatedAt)}</span>
        </div>

        {/* key=doc.id：切换文档时重建编辑器，内容以该文档持久化数据初始化，避免跨文档 setContent 干扰光标 */}
        <DocEditor
          key={doc.id}
          doc={doc}
          onUpdate={editor.handleEditorUpdate}
          onRequestFlush={() => void editor.flush()}
        />
      </article>
    </main>
  );
}
