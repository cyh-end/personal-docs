import { useCallback, useEffect, useRef, useState } from 'react';
import type { JSONContent } from '@tiptap/react';
import { saveDocumentContent } from '../services/workspace';
import { extractTextFromDocJson } from '../utils/docContent';
import type { Document, ID, SaveStatus } from '../types/models';

/** 停止输入后多久触发自动保存（任务包要求 500~800ms）。 */
const AUTOSAVE_DELAY = 600;

interface Draft {
  id: ID;
  title: string;
  /** TipTap 文档 JSON */
  content: JSONContent | null;
  /** 从 JSON 提取的纯文本，用于搜索 */
  textContent: string;
}

export interface DocumentEditorApi {
  title: string;
  status: SaveStatus;
  savedAt: number | null;
  errorMessage: string | null;
  updateTitle: (value: string) => void;
  /** TipTap 编辑器每次更新时上报最新 JSON 与纯文本（同时重置防抖）。 */
  handleEditorUpdate: (id: ID, content: JSONContent, textContent: string) => void;
  /** 立即取消防抖并保存；切换文档前必须 await。 */
  flush: () => Promise<void>;
  /** 保存失败后手动重试。 */
  retry: () => void;
  /** 树内重命名等外部改动标题后同步本地草稿，防止旧草稿覆盖新标题。 */
  syncTitle: (id: ID, title: string) => void;
}

function draftFromDoc(doc: Document): Draft {
  const content = (doc.content as JSONContent | null) ?? null;
  return {
    id: doc.id,
    title: doc.title ?? '',
    content,
    textContent: doc.textContent || extractTextFromDocJson(content),
  };
}

/**
 * 文档编辑 + 自动保存编排（数据可靠性核心）：
 * - 停止输入 600ms 后写入 IndexedDB；
 * - 保存串行化：保存期间继续输入，会在当前写入完成后用最新草稿再写一次，杜绝旧内容覆盖新内容；
 * - 切换文档前由外部 await flush()，保证前一篇落库；
 * - 失败进入 error 状态并保留草稿，可重试，绝不假装已保存；
 * - 页面隐藏 / 关闭时尽力 flush，缩短刷新丢内容的窗口。
 *
 * TipTap Editor 实例由 DocEditor 组件持有；本 hook 只负责草稿与持久化，
 * 因此切换文档前的 flush 不依赖编辑器实例是否已卸载。
 */
export function useDocumentEditor(doc: Document | null): DocumentEditorApi {
  const [title, setTitle] = useState('');
  const [status, setStatus] = useState<SaveStatus>('idle');
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const docId = doc?.id ?? null;
  const idRef = useRef<ID | null>(null);
  const draftRef = useRef<Draft | null>(null);
  const titleRef = useRef(title);
  const dirtyRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const inflightRef = useRef<Promise<void> | null>(null);
  const seqRef = useRef(0);

  useEffect(() => {
    titleRef.current = title;
  }, [title]);

  const persist = useCallback(async (draft: Draft) => {
    const seq = ++seqRef.current;
    setStatus('saving');
    setErrorMessage(null);
    try {
      await saveDocumentContent(draft.id, {
        title: draft.title,
        content: draft.content,
        textContent: draft.textContent,
      });
      // 若保存期间又产生了新编辑，状态交给下一轮保存管理，避免提前显示「已保存」
      if (seq === seqRef.current && !dirtyRef.current) {
        setStatus('saved');
        setSavedAt(Date.now());
      }
    } catch (err) {
      if (seq === seqRef.current) {
        setStatus('error');
        setErrorMessage(err instanceof Error ? err.message : '本地数据库写入失败');
      }
    }
  }, []);

  const flush = useCallback(async () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    // 已有写入进行中：等它结束；若期间又有改动，递归保存最新草稿
    if (inflightRef.current) {
      try {
        await inflightRef.current;
      } catch {
        /* 错误已在 persist 内记录 */
      }
      if (dirtyRef.current) return flush();
      return;
    }

    const draft = draftRef.current;
    if (!draft || !dirtyRef.current) {
      setStatus((s) => (s === 'error' ? s : 'saved'));
      return;
    }

    dirtyRef.current = false;
    const task = persist(draft);
    inflightRef.current = task;
    try {
      await task;
    } finally {
      inflightRef.current = null;
    }

    if (dirtyRef.current) return flush();
  }, [persist]);

  const schedule = useCallback(() => {
    dirtyRef.current = true;
    setStatus('pending');
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      void flush();
    }, AUTOSAVE_DELAY);
  }, [flush]);

  // 仅在切换到另一篇文档时用已持久化内容重置草稿；
  // 同一篇文档保存后 doc 对象会变化，但 id 不变，绝不能重置，否则会打断输入/覆盖光标。
  useEffect(() => {
    if (docId === idRef.current) return;

    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    dirtyRef.current = false;
    idRef.current = docId;
    draftRef.current = doc ? draftFromDoc(doc) : null;

    setTitle(doc?.title ?? '');
    setErrorMessage(null);
    setStatus(doc ? 'saved' : 'idle');
    setSavedAt(doc?.updatedAt ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId]);

  // 页面隐藏 / 关闭时尽力把防抖窗口内的内容写入
  useEffect(() => {
    const flushNow = () => {
      void flush();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') void flush();
    };
    window.addEventListener('pagehide', flushNow);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', flushNow);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [flush]);

  const updateTitle = useCallback(
    (value: string) => {
      setTitle(value);
      if (draftRef.current) {
        draftRef.current = { ...draftRef.current, title: value };
        schedule();
      }
    },
    [schedule],
  );

  const handleEditorUpdate = useCallback(
    (id: ID, content: JSONContent, textContent: string) => {
      // 仅接受当前文档的上报，避免快速切换时旧编辑器的延迟回调污染新草稿
      if (id !== idRef.current) return;
      if (draftRef.current && draftRef.current.id === id) {
        draftRef.current = { ...draftRef.current, content, textContent };
      } else {
        draftRef.current = { id, title: titleRef.current, content, textContent };
      }
      schedule();
    },
    [schedule],
  );

  const retry = useCallback(() => {
    if (!draftRef.current) return;
    setErrorMessage(null);
    dirtyRef.current = true;
    void flush();
  }, [flush]);

  const syncTitle = useCallback((id: ID, nextTitle: string) => {
    if (draftRef.current && draftRef.current.id === id) {
      draftRef.current = { ...draftRef.current, title: nextTitle };
      setTitle(nextTitle);
    }
  }, []);

  return {
    title,
    status,
    savedAt,
    errorMessage,
    updateTitle,
    handleEditorUpdate,
    flush,
    retry,
    syncTitle,
  };
}
