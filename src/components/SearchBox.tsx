import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { Document } from '../types/models';
import type { TreeIndex } from '../utils/tree';
import { highlightSegments, searchDocuments, type SearchHit } from '../utils/search';
import { CloseIcon, SearchIcon } from './icons';

interface SearchBoxProps {
  documents: Document[];
  index: TreeIndex;
  onOpen: (docId: string) => void;
}

/**
 * 顶部全局搜索：标题 + 正文（textContent）。
 * 结果展示标题（高亮）、所属目录路径与命中片段，点击 / 回车打开对应文档。
 * 纯内存过滤，不额外查询 IndexedDB，也不会触发整库重载。
 */
export function SearchBox({ documents, index, onOpen }: SearchBoxProps) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const trimmed = query.trim();
  const hits = useMemo(() => searchDocuments(documents, index, query), [documents, index, query]);
  const showPanel = open && trimmed.length > 0;

  // 点击组件外部关闭结果面板
  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, []);

  // 每次新查询回到第一项
  useEffect(() => {
    setActive(0);
  }, [query]);

  const openHit = (hit: SearchHit) => {
    onOpen(hit.doc.id);
    setQuery('');
    setOpen(false);
    inputRef.current?.blur();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive((i) => Math.min(hits.length - 1, i + 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (event.key === 'Enter') {
      if (hits[active]) {
        event.preventDefault();
        openHit(hits[active]);
      }
    } else if (event.key === 'Escape') {
      setOpen(false);
      inputRef.current?.blur();
    }
  };

  return (
    <div className="search-box" ref={rootRef}>
      <span className="search-icon" aria-hidden>
        <SearchIcon size={15} />
      </span>
      <input
        ref={inputRef}
        className="search-input"
        type="search"
        value={query}
        placeholder="搜索标题或正文…"
        aria-label="搜索文档标题或正文"
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
      />
      {query && (
        <button
          type="button"
          className="search-clear"
          aria-label="清空搜索"
          onClick={() => {
            setQuery('');
            inputRef.current?.focus();
          }}
        >
          <CloseIcon size={13} />
        </button>
      )}

      {showPanel && (
        <div className="search-panel" role="listbox" aria-label="搜索结果">
          {hits.length === 0 ? (
            <div className="search-empty">没有找到包含「{trimmed}」的文档</div>
          ) : (
            <>
              <div className="search-panel-head">
                找到 {hits.length} 篇文档{hits.length >= 50 ? '（最多显示前 50 条）' : ''}
              </div>
              <div className="search-results">
                {hits.map((hit, i) => (
                  <div
                    key={hit.doc.id}
                    role="option"
                    aria-selected={i === active}
                    className={`search-result${i === active ? ' is-active' : ''}`}
                    onMouseEnter={() => setActive(i)}
                    onClick={() => openHit(hit)}
                  >
                    <div className="search-result-title">
                      {highlightSegments(hit.title, trimmed).map((seg, j) => (
                        <span key={j} className={seg.hit ? 'search-hl' : undefined}>
                          {seg.text}
                        </span>
                      ))}
                      {hit.matchInBody && !hit.matchInTitle && (
                        <span className="search-tag">正文命中</span>
                      )}
                    </div>
                    <div className="search-result-path">{hit.folderPath}</div>
                    {hit.snippet && hit.snippet !== hit.title && (
                      <div className="search-result-snippet">
                        {highlightSegments(hit.snippet, trimmed).map((seg, j) => (
                          <span key={j} className={seg.hit ? 'search-hl' : undefined}>
                            {seg.text}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
