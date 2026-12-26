import { useEffect, useReducer, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import {
  BoldIcon,
  ImageIcon,
  ItalicIcon,
  LinkIcon,
  ListBulletsIcon,
  ListOrderedIcon,
  MinusIcon,
  OpenExternalIcon,
  QuoteIcon,
  RedoIcon,
  StrikeIcon,
  UndoIcon,
} from '../icons';

interface FormatToolbarProps {
  editor: Editor;
  onPickImageFiles: (files: File[]) => void;
}

function normalizeUrl(raw: string): string {
  const value = raw.trim();
  if (!value) return '';
  if (/^(https?:|mailto:|tel:|#|\/)/i.test(value)) return value;
  return `https://${value}`;
}

function ToolButton({
  title,
  active = false,
  disabled = false,
  onClick,
  children,
}: {
  title: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      className={`tool-btn${active ? ' is-active' : ''}`}
      title={title}
      aria-label={title}
      aria-pressed={active}
      disabled={disabled}
      // 按下时阻止编辑器失焦，保留当前选区，命令才能作用到选中文字
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

export function FormatToolbar({ editor, onPickImageFiles }: FormatToolbarProps) {
  const [, forceRender] = useReducer((x: number) => x + 1, 0);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState('');
  const [linkError, setLinkError] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const linkInputRef = useRef<HTMLInputElement>(null);

  // 选区 / 格式 / 撤销栈变化时刷新按钮激活态与禁用态
  useEffect(() => {
    const refresh = () => forceRender();
    editor.on('transaction', refresh);
    return () => {
      editor.off('transaction', refresh);
    };
  }, [editor]);

  useEffect(() => {
    if (linkOpen) {
      const current = editor.isActive('link') ? (editor.getAttributes('link').href as string) : '';
      setLinkUrl(current ?? '');
      setLinkError('');
      const t = window.setTimeout(() => {
        linkInputRef.current?.focus();
        linkInputRef.current?.select();
      }, 0);
      return () => window.clearTimeout(t);
    }
  }, [linkOpen, editor]);

  const openLinkBar = () => {
    setLinkOpen((v) => !v);
  };

  const applyLink = () => {
    const href = normalizeUrl(linkUrl);
    if (!href) {
      setLinkError('请输入有效的链接地址');
      return;
    }
    const chain = editor.chain().focus();
    if (editor.isActive('link')) {
      chain.extendMarkRange('link').setLink({ href }).run();
    } else if (editor.state.selection.empty) {
      chain
        .insertContent({
          type: 'text',
          text: href,
          marks: [{ type: 'link', attrs: { href } }],
        })
        .run();
    } else {
      chain.setLink({ href }).run();
    }
    setLinkOpen(false);
  };

  const removeLink = () => {
    editor.chain().focus().unsetLink().run();
    setLinkOpen(false);
  };

  const openLinkExternal = () => {
    const href = normalizeUrl(linkUrl);
    if (href) window.open(href, '_blank', 'noopener,noreferrer');
  };

  const headingLevel = editor.isActive('heading', { level: 1 })
    ? 1
    : editor.isActive('heading', { level: 2 })
      ? 2
      : editor.isActive('heading', { level: 3 })
        ? 3
        : 0;

  return (
    <div className="format-bar-wrap">
      <div className="editor-toolbar" role="toolbar" aria-label="文本格式">
        <span className="tool-group">
          <ToolButton
            title="正文"
            active={headingLevel === 0 && editor.isActive('paragraph')}
            onClick={() => editor.chain().focus().setParagraph().run()}
          >
            正文
          </ToolButton>
          <ToolButton
            title="一级标题"
            active={headingLevel === 1}
            onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
          >
            H1
          </ToolButton>
          <ToolButton
            title="二级标题"
            active={headingLevel === 2}
            onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
          >
            H2
          </ToolButton>
          <ToolButton
            title="三级标题"
            active={headingLevel === 3}
            onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
          >
            H3
          </ToolButton>
        </span>

        <span className="tool-group">
          <ToolButton title="加粗 (Ctrl/Cmd+B)" active={editor.isActive('bold')} onClick={() => editor.chain().focus().toggleBold().run()}>
            <BoldIcon size={16} />
          </ToolButton>
          <ToolButton title="斜体 (Ctrl/Cmd+I)" active={editor.isActive('italic')} onClick={() => editor.chain().focus().toggleItalic().run()}>
            <ItalicIcon size={16} />
          </ToolButton>
          <ToolButton title="删除线" active={editor.isActive('strike')} onClick={() => editor.chain().focus().toggleStrike().run()}>
            <StrikeIcon size={16} />
          </ToolButton>
        </span>

        <span className="tool-group">
          <ToolButton title="无序列表" active={editor.isActive('bulletList')} onClick={() => editor.chain().focus().toggleBulletList().run()}>
            <ListBulletsIcon size={16} />
          </ToolButton>
          <ToolButton title="有序列表" active={editor.isActive('orderedList')} onClick={() => editor.chain().focus().toggleOrderedList().run()}>
            <ListOrderedIcon size={16} />
          </ToolButton>
        </span>

        <span className="tool-group">
          <ToolButton title="引用" active={editor.isActive('blockquote')} onClick={() => editor.chain().focus().toggleBlockquote().run()}>
            <QuoteIcon size={16} />
          </ToolButton>
          <ToolButton title="分割线" onClick={() => editor.chain().focus().setHorizontalRule().run()}>
            <MinusIcon size={16} />
          </ToolButton>
        </span>

        <span className="tool-group">
          <ToolButton title="插入链接" active={editor.isActive('link') || linkOpen} onClick={openLinkBar}>
            <LinkIcon size={16} />
          </ToolButton>
          <ToolButton title="插入图片（也可直接粘贴或拖入）" onClick={() => fileInputRef.current?.click()}>
            <ImageIcon size={16} />
          </ToolButton>
        </span>

        <span className="tool-group tool-group-right">
          <ToolButton title="撤销 (Ctrl/Cmd+Z)" disabled={!editor.can().undo()} onClick={() => editor.chain().focus().undo().run()}>
            <UndoIcon size={16} />
          </ToolButton>
          <ToolButton title="重做 (Ctrl/Cmd+Shift+Z)" disabled={!editor.can().redo()} onClick={() => editor.chain().focus().redo().run()}>
            <RedoIcon size={16} />
          </ToolButton>
        </span>

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden-file-input"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            if (files.length > 0) onPickImageFiles(files);
            e.target.value = '';
          }}
        />
      </div>

      {linkOpen && (
        <div className="link-bar">
          <LinkIcon size={15} className="link-bar-icon" />
          <input
            ref={linkInputRef}
            className="link-input"
            value={linkUrl}
            placeholder="输入链接地址，例如 https://example.com"
            onChange={(e) => {
              setLinkUrl(e.target.value);
              setLinkError('');
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') {
                e.preventDefault();
                applyLink();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                setLinkOpen(false);
              }
            }}
          />
          {linkError && <span className="link-error">{linkError}</span>}
          <button type="button" className="btn btn-primary btn-sm" onMouseDown={(e) => e.preventDefault()} onClick={applyLink}>
            应用
          </button>
          {linkUrl && (
            <button type="button" className="btn btn-ghost btn-sm" title="在新标签页打开" onMouseDown={(e) => e.preventDefault()} onClick={openLinkExternal}>
              <OpenExternalIcon size={14} />
              打开
            </button>
          )}
          {editor.isActive('link') && (
            <button type="button" className="btn btn-ghost btn-sm" onMouseDown={(e) => e.preventDefault()} onClick={removeLink}>
              移除链接
            </button>
          )}
          <button type="button" className="btn btn-ghost btn-sm" onMouseDown={(e) => e.preventDefault()} onClick={() => setLinkOpen(false)}>
            取消
          </button>
        </div>
      )}
    </div>
  );
}
