import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export interface MenuItem {
  key: string;
  label?: string;
  icon?: ReactNode;
  danger?: boolean;
  divider?: boolean;
  onClick?: () => void;
}

interface TreeContextMenuProps {
  /** 触发按钮的视口坐标（右上角锚点） */
  anchorX: number;
  anchorY: number;
  items: MenuItem[];
  onClose: () => void;
}

const MENU_WIDTH = 176;

/** 树行「更多」菜单：Portal 到 body，避免被侧栏滚动容器裁剪；自动做视口边界翻转。 */
export function TreeContextMenu({ anchorX, anchorY, items, onClose }: TreeContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: anchorX, top: anchorY });

  useLayoutEffect(() => {
    const el = menuRef.current;
    const height = el?.offsetHeight ?? items.length * 34 + 10;
    const left = Math.max(8, Math.min(anchorX - MENU_WIDTH, window.innerWidth - MENU_WIDTH - 8));
    const top = Math.max(8, Math.min(anchorY, window.innerHeight - height - 8));
    setPos({ left, top });
  }, [anchorX, anchorY, items.length]);

  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (menuRef.current?.contains(target)) return;
      // 点击触发按钮时交给按钮自身的 toggle 处理
      if ((target as HTMLElement).closest?.('[data-menu-trigger]')) return;
      onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onScroll = () => onClose();
    window.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onClose);
    return () => {
      window.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose]);

  return createPortal(
    <div
      ref={menuRef}
      className="context-menu"
      role="menu"
      style={{ left: pos.left, top: pos.top, width: MENU_WIDTH }}
    >
      {items.map((item) =>
        item.divider ? (
          <div key={item.key} className="context-menu-divider" />
        ) : (
          <button
            key={item.key}
            type="button"
            role="menuitem"
            className={`context-menu-item${item.danger ? ' danger' : ''}`}
            onClick={() => {
              item.onClick?.();
              onClose();
            }}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        ),
      )}
    </div>,
    document.body,
  );
}
