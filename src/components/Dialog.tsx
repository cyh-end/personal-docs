import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AlertIcon } from './icons';

export interface ConfirmOptions {
  title: string;
  /** 支持多行/加粗的说明内容 */
  message: ReactNode;
  confirmText?: string;
  cancelText?: string;
  /** 危险操作（删除）使用红色确认按钮 */
  danger?: boolean;
}

type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = createContext<ConfirmFn | null>(null);

export function useConfirm(): ConfirmFn {
  const ctx = useContext(ConfirmContext);
  if (!ctx) throw new Error('useConfirm 必须在 ConfirmProvider 内使用');
  return ctx;
}

interface PendingState {
  options: ConfirmOptions;
  resolve: (value: boolean) => void;
}

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<PendingState | null>(null);
  const confirmRef = useRef<ConfirmFn>(() => Promise.resolve(false));

  const confirm = useCallback<ConfirmFn>((options) => {
    return new Promise<boolean>((resolve) => {
      setPending({ options, resolve });
    });
  }, []);
  confirmRef.current = confirm;

  const close = useCallback(
    (result: boolean) => {
      setPending((current) => {
        current?.resolve(result);
        return null;
      });
    },
    [],
  );

  // Esc 取消
  useEffect(() => {
    if (!pending) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [pending, close]);

  const { options } = pending ?? {};

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {pending && options && (
        <div
          className="modal-overlay"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) close(false);
          }}
        >
          <div className="modal" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title">
            <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
              {options.danger && (
                <span
                  aria-hidden
                  style={{
                    flex: 'none',
                    width: 34,
                    height: 34,
                    borderRadius: '50%',
                    background: 'var(--danger-soft)',
                    color: 'var(--danger)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    marginTop: 2,
                  }}
                >
                  <AlertIcon size={19} />
                </span>
              )}
              <div style={{ minWidth: 0, flex: 1 }}>
                <h3 className="modal-title" id="confirm-title">
                  {options.title}
                </h3>
                <div className="modal-body" style={{ marginBottom: 22 }}>
                  {options.message}
                </div>
              </div>
            </div>
            <div className="modal-actions">
              <button type="button" className="btn btn-ghost" onClick={() => close(false)} autoFocus>
                {options.cancelText ?? '取消'}
              </button>
              <button
                type="button"
                className={options.danger ? 'btn btn-danger' : 'btn btn-primary'}
                onClick={() => close(true)}
              >
                {options.confirmText ?? '确定'}
              </button>
            </div>
          </div>
        </div>
      )}
    </ConfirmContext.Provider>
  );
}
