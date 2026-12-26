import type { Document } from '../types/models';
import { formatDateTime } from '../utils/format';
import { DocPlusIcon, FileIcon, FolderPlusIcon } from './icons';

interface EditorAreaProps {
  doc: Document | null;
  onCreateDoc: () => void;
  onCreateFolder: () => void;
}

/**
 * 阶段一：右侧编辑区为只读骨架。
 * 标题编辑与自动保存在阶段二接入，富文本编辑器在阶段三接入。
 */
export function EditorArea({ doc, onCreateDoc, onCreateFolder }: EditorAreaProps) {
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
      <article className="editor-page">
        <h1 className="doc-title-readonly">{doc.title || '无标题文档'}</h1>
        <div className="doc-meta">
          <span>创建于 {formatDateTime(doc.createdAt)}</span>
          <span className="meta-dot">·</span>
          <span>最后更新 {formatDateTime(doc.updatedAt)}</span>
        </div>
        <div className="stage-notice">
          基础框架与本地数据库已就绪。标题编辑、自动保存将在下一步接入，富文本排版与图片将在随后接入。
        </div>
      </article>
    </main>
  );
}
