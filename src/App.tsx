import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, saveSettings } from './db/database';
import { buildTreeIndex, isSelfOrDescendant } from './utils/tree';
import {
  countFolderContents,
  createDocument,
  createFolder,
  deleteDocumentCascade,
  deleteFolderCascade,
  renameDocument,
  renameFolder,
} from './services/workspace';
import { useDocumentEditor } from './hooks/useDocumentEditor';
import type { ID, TreeItemData } from './types/models';
import { ToastProvider, useToast } from './components/Toast';
import { ConfirmProvider, useConfirm } from './components/Dialog';
import { Toolbar } from './components/Toolbar';
import { Sidebar } from './components/Sidebar';
import { Resizer } from './components/Resizer';
import { EditorArea } from './components/EditorArea';

export default function App() {
  return (
    <ToastProvider>
      <ConfirmProvider>
        <AppInner />
      </ConfirmProvider>
    </ToastProvider>
  );
}

function AppInner() {
  const folders = useLiveQuery(() => db.folders.toArray(), [], undefined);
  const documents = useLiveQuery(() => db.documents.toArray(), [], undefined);
  const settings = useLiveQuery(() => db.settings.get('app'), [], undefined);

  const index = useMemo(
    () => buildTreeIndex(folders ?? [], documents ?? []),
    [folders, documents],
  );

  const [selectedDocId, setSelectedDocId] = useState<ID | null>(null);
  const [sidebarWidth, setSidebarWidth] = useState(260);
  const [renamingId, setRenamingId] = useState<ID | null>(null);
  const [titleFocusToken, setTitleFocusToken] = useState(0);
  const restoredRef = useRef(false);

  const selectedDoc = selectedDocId ? index.docById.get(selectedDocId) ?? null : null;
  const editor = useDocumentEditor(selectedDoc);
  const { notify } = useToast();
  const confirm = useConfirm();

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

  const ensureExpanded = async (ids: ID[]) => {
    if (ids.length === 0) return;
    const current = settings?.expandedFolderIds ?? [];
    const merged = Array.from(new Set([...current, ...ids]));
    if (merged.length !== current.length) {
      await saveSettings({ expandedFolderIds: merged });
    }
  };

  /** 切换文档前必须先 flush，确保上一篇的防抖保存已落库。 */
  const selectDoc = async (id: ID) => {
    await editor.flush();
    setSelectedDocId(id);
    await saveSettings({ lastOpenedDocumentId: id });
  };

  const handleCreateDocIn = async (parentId: ID | null) => {
    await editor.flush();
    const doc = await createDocument(parentId);
    if (parentId) await ensureExpanded([parentId]);
    setSelectedDocId(doc.id);
    await saveSettings({ lastOpenedDocumentId: doc.id });
    setTitleFocusToken((t) => t + 1);
  };

  const handleCreateFolderIn = async (parentId: ID | null) => {
    const folder = await createFolder(parentId);
    if (parentId) await ensureExpanded([parentId]);
    setRenamingId(folder.id);
  };

  const handleStartRename = (item: TreeItemData) => setRenamingId(item.id);
  const handleRenameCancel = () => setRenamingId(null);

  const handleRenameCommit = async (id: ID, value: string) => {
    const trimmed = value.trim();
    setRenamingId(null);
    if (!trimmed) {
      notify('名称不能为空', 'error');
      return;
    }
    const isFolder = index.folderById.has(id);
    try {
      if (isFolder) {
        await renameFolder(id, trimmed);
      } else {
        // 若正在编辑该文档，先保存旧草稿，再用树内新标题覆盖，并同步编辑器，防止旧草稿回写
        if (selectedDocId === id) await editor.flush();
        await renameDocument(id, trimmed);
        if (selectedDocId === id) editor.syncTitle(id, trimmed);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : '重命名失败', 'error');
    }
  };

  const handleRequestDelete = async (item: TreeItemData) => {
    if (item.type === 'folder') {
      const { folders: folderCount, documents: docCount } = countFolderContents(index, item.id);
      const ok = await confirm({
        title: `删除文件夹「${item.name}」？`,
        danger: true,
        confirmText: '全部删除',
        message: (
          <>
            将同时删除其中的 <strong>{folderCount}</strong> 个子文件夹和{' '}
            <strong>{docCount}</strong> 篇文档（含文档内图片）。
            <br />
            此操作不可恢复，建议先导出备份。
          </>
        ),
      });
      if (!ok) return;

      const currentDoc = selectedDocId ? index.docById.get(selectedDocId) : null;
      const docInside =
        !!currentDoc &&
        currentDoc.parentId !== null &&
        isSelfOrDescendant(index, currentDoc.parentId, item.id);
      if (selectedDocId === item.id || docInside) {
        await editor.flush();
        setSelectedDocId(null);
        await saveSettings({ lastOpenedDocumentId: null });
      }

      const result = await deleteFolderCascade(item.id);
      notify(`已删除 ${result.folderIds.length} 个文件夹、${result.documentIds.length} 篇文档`);
    } else {
      const ok = await confirm({
        title: `删除文档「${item.name}」？`,
        danger: true,
        confirmText: '删除文档',
        message: '文档正文与其中的图片将被永久删除，此操作不可恢复。',
      });
      if (!ok) return;

      if (selectedDocId === item.id) {
        await editor.flush();
        setSelectedDocId(null);
        await saveSettings({ lastOpenedDocumentId: null });
      }
      await deleteDocumentCascade(item.id);
      notify('文档已删除');
    }
  };

  const handleExpandFolder = async (id: ID) => {
    if (!expandedIds.has(id)) await ensureExpanded([id]);
  };

  const currentDoc = selectedDoc;
  const defaultParentId = currentDoc ? currentDoc.parentId : null;

  return (
    <div className="app">
      <Toolbar
        onCreateDoc={() => void handleCreateDocIn(defaultParentId)}
        onCreateFolder={() => void handleCreateFolderIn(null)}
        saveStatus={selectedDoc ? editor.status : 'idle'}
        savedAt={editor.savedAt}
        onRetrySave={editor.retry}
      />

      <div className="workspace">
        <Sidebar
          width={sidebarWidth}
          index={index}
          expandedIds={expandedIds}
          selectedDocId={selectedDocId}
          renamingId={renamingId}
          onToggleFolder={(id) => void toggleFolder(id)}
          onSelectDoc={(id) => void selectDoc(id)}
          onStartRename={handleStartRename}
          onRenameCommit={(id, value) => void handleRenameCommit(id, value)}
          onRenameCancel={handleRenameCancel}
          onCreateDocIn={(pid) => void handleCreateDocIn(pid)}
          onCreateFolderIn={(pid) => void handleCreateFolderIn(pid)}
          onRequestDelete={(item) => void handleRequestDelete(item)}
          onExpandFolder={(id) => void handleExpandFolder(id)}
        />

        <Resizer
          width={sidebarWidth}
          onResize={setSidebarWidth}
          onCommit={(w) => void saveSettings({ sidebarWidth: w })}
        />

        <EditorArea
          doc={selectedDoc}
          editor={editor}
          titleFocusToken={titleFocusToken}
          onCreateDoc={() => void handleCreateDocIn(defaultParentId)}
          onCreateFolder={() => void handleCreateFolderIn(null)}
        />
      </div>
    </div>
  );
}
