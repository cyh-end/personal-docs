import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, saveSettings } from './db/database';
import { buildTreeIndex } from './utils/tree';
import { createDocument, createFolder } from './services/workspace';
import type { ID } from './types/models';
import { Toolbar } from './components/Toolbar';
import { Sidebar } from './components/Sidebar';
import { Resizer } from './components/Resizer';
import { EditorArea } from './components/EditorArea';

export default function App() {
  const folders = useLiveQuery(() => db.folders.toArray(), [], undefined);
  const documents = useLiveQuery(() => db.documents.toArray(), [], undefined);
  const settings = useLiveQuery(() => db.settings.get('app'), [], undefined);

  const index = useMemo(
    () => buildTreeIndex(folders ?? [], documents ?? []),
    [folders, documents],
  );

  const [selectedDocId, setSelectedDocId] = useState<ID | null>(null);
  const [sidebarWidth, setSidebarWidth] = useState(260);
  const restoredRef = useRef(false);

  // 首次数据就绪后：恢复侧栏宽度与上次打开的文档（文档需仍存在）
  useEffect(() => {
    if (restoredRef.current) return;
    if (!settings || folders === undefined || documents === undefined) return;
    restoredRef.current = true;
    setSidebarWidth(settings.sidebarWidth);
    const id = settings.lastOpenedDocumentId;
    if (id && index.docById.has(id)) setSelectedDocId(id);
  }, [settings, folders, documents, index]);

  const expandedIds = useMemo(
    () => new Set<ID>(settings?.expandedFolderIds ?? []),
    [settings?.expandedFolderIds],
  );

  const toggleFolder = async (id: ID) => {
    const current = settings?.expandedFolderIds ?? [];
    const next = current.includes(id)
      ? current.filter((x) => x !== id)
      : [...current, id];
    await saveSettings({ expandedFolderIds: next });
  };

  const selectDoc = async (id: ID) => {
    setSelectedDocId(id);
    await saveSettings({ lastOpenedDocumentId: id });
  };

  const ensureExpanded = async (ids: ID[]) => {
    if (ids.length === 0) return;
    const current = settings?.expandedFolderIds ?? [];
    const merged = Array.from(new Set([...current, ...ids]));
    if (merged.length !== current.length) {
      await saveSettings({ expandedFolderIds: merged });
    }
  };

  const handleCreateDoc = async () => {
    const currentDoc = selectedDocId ? index.docById.get(selectedDocId) : undefined;
    const parentId = currentDoc ? currentDoc.parentId : null;
    const doc = await createDocument(parentId);
    if (parentId) await ensureExpanded([parentId]);
    await selectDoc(doc.id);
  };

  const handleCreateFolder = async () => {
    // 阶段一先在根目录创建；根目录始终可见，无需展开。
    // 阶段二会支持在任意文件夹内新建、展开其父级并进入内联重命名。
    await createFolder(null);
  };

  const selectedDoc = selectedDocId ? index.docById.get(selectedDocId) ?? null : null;

  return (
    <div className="app">
      <Toolbar onCreateDoc={() => void handleCreateDoc()} onCreateFolder={() => void handleCreateFolder()} />
      <div className="workspace">
        <Sidebar
          width={sidebarWidth}
          index={index}
          expandedIds={expandedIds}
          selectedDocId={selectedDocId}
          onToggleFolder={(id) => void toggleFolder(id)}
          onSelectDoc={(id) => void selectDoc(id)}
        />
        <Resizer
          width={sidebarWidth}
          onResize={setSidebarWidth}
          onCommit={(w) => void saveSettings({ sidebarWidth: w })}
        />
        <EditorArea
          doc={selectedDoc}
          onCreateDoc={() => void handleCreateDoc()}
          onCreateFolder={() => void handleCreateFolder()}
        />
      </div>
    </div>
  );
}
