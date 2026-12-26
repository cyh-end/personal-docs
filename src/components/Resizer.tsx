import { useRef } from 'react';

interface ResizerProps {
  /** 当前宽度（受控，拖动过程中由父组件更新） */
  width: number;
  min?: number;
  max?: number;
  onResize: (width: number) => void;
  /** 拖动结束（松开鼠标）时触发，用于持久化 */
  onCommit?: (width: number) => void;
}

/** 侧栏右边缘的拖拽调宽条。 */
export function Resizer({ width, min = 200, max = 480, onResize, onCommit }: ResizerProps) {
  const widthRef = useRef(width);
  widthRef.current = width;

  const handleMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = widthRef.current;

    const handleMove = (ev: MouseEvent) => {
      const next = Math.min(max, Math.max(min, startWidth + (ev.clientX - startX)));
      widthRef.current = next;
      onResize(next);
    };
    const handleUp = () => {
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
      onCommit?.(widthRef.current);
    };

    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
  };

  return (
    <div
      className="resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label="调整目录栏宽度"
      onMouseDown={handleMouseDown}
    />
  );
}
