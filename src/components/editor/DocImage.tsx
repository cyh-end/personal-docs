import { useEffect, useState } from 'react';
import {
  Node,
  ReactNodeViewRenderer,
  NodeViewWrapper,
  type NodeViewProps,
} from '@tiptap/react';
import { db } from '../../db/database';
import { ImageOffIcon, TrashIcon } from '../icons';

/**
 * 自定义图片节点：
 * - 文档 JSON 中只保存 attrs.imageId，绝不保存 base64 / 远程 URL；
 * - NodeView 挂载时按 imageId 从 IndexedDB 读取 Blob，用 ObjectURL 显示，
 *   卸载时 revoke，避免内存泄漏；
 * - parseHTML 只接受我们自己的 data-image-id 标记，网页粘贴的远程 <img src> 不会被导入，
 *   从源头保证正文图片全部来自本地数据库。
 */
export const DocImage = Node.create({
  name: 'image',
  group: 'block',
  atom: true,
  draggable: true,
  selectable: true,

  addAttributes() {
    return {
      imageId: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-image-id'),
        renderHTML: (attrs) => ({ 'data-image-id': attrs.imageId }),
      },
      alt: {
        default: null,
        parseHTML: (el) => el.getAttribute('alt'),
        renderHTML: (attrs) => (attrs.alt ? { alt: attrs.alt } : {}),
      },
      title: {
        default: null,
        parseHTML: (el) => el.getAttribute('title'),
        renderHTML: (attrs) => (attrs.title ? { title: attrs.title } : {}),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'img[data-image-id]' }];
  },

  renderHTML({ node }) {
    return [
      'img',
      {
        'data-image-id': node.attrs.imageId,
        alt: node.attrs.alt ?? '',
        title: node.attrs.title ?? '',
      },
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(ImageNodeView);
  },
});

function ImageNodeView({ node, selected, deleteNode }: NodeViewProps) {
  const imageId = node.attrs.imageId as string;
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    let alive = true;
    let createdUrl: string | null = null;

    db.images
      .get(imageId)
      .then((record) => {
        if (!alive) return;
        if (!record) {
          setMissing(true);
          return;
        }
        const url = URL.createObjectURL(record.blob);
        createdUrl = url;
        setObjectUrl(url);
      })
      .catch(() => {
        if (alive) setMissing(true);
      });

    return () => {
      alive = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [imageId]);

  return (
    <NodeViewWrapper
      className={`doc-image-node${selected ? ' is-selected' : ''}`}
      data-image-id={imageId}
    >
      <div className="doc-image-frame">
        {missing ? (
          <div className="doc-image-fallback">
            <ImageOffIcon size={22} />
            <span>图片数据缺失或已被删除</span>
          </div>
        ) : objectUrl ? (
          <img src={objectUrl} alt={node.attrs.alt ?? ''} title={node.attrs.title ?? ''} />
        ) : (
          <div className="doc-image-loading">图片加载中…</div>
        )}

        <button
          type="button"
          className="doc-image-remove"
          title="删除图片"
          aria-label="删除图片"
          onClick={(e) => {
            e.stopPropagation();
            deleteNode();
          }}
        >
          <TrashIcon size={14} />
        </button>
      </div>
    </NodeViewWrapper>
  );
}
