import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, getSettings, saveSettings } from './db/database';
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
import { backupFileName, downloadBlob, exportBackup, type ImportResult } from './services/backup';
import { useDocumentEditor } from './hooks/useDocumentEditor';
import type { ID, TreeItemData } from './types/models';
import { ToastProvider, useToast } from './components/Toast';
import { ConfirmProvider, useConfirm } from './components/Dialog';
import { Toolbar } from './components/Toolbar';
import { Sidebar } from './components/Sidebar';
import { Resizer } from './components/Resizer';
import { EditorArea } from './components/EditorArea';
import { SearchBox } from './components/SearchBox';
import { ImportDialog } from './components/ImportDialog';
import { SettingsDialog } from './components/SettingsDialog';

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
  const [importOpen, setImportOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const restoredRef = useRef(false);

  // 确保 settings 单行存在（全新库写入默认偏好），让设置弹窗与各偏好读取有统一数据源
  useEffect(() => {
    void getSettings();
  }, []);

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

  /** 搜索结果打开：除切换文档外，展开其全部祖先文件夹，让目标在树中可见。 */
  const openDocumentFromSearch = async (id: ID) => {
    const doc = index.docById.get(id);
    if (!doc) return;
    await editor.flush();
    const ancestorIds = index.documentFolderPath(doc).map((f) => f.id);
    await ensureExpanded(ancestorIds);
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

  /** 导出前先把防抖窗口内的编辑落库，保证备份是最新内容。 */
  const handleExport = async () => {
    if (exportBusy) return;
    setExportBusy(true);
    setExportProgress(0);
    try {
      await editor.flush();
      const blob = await exportBackup((percent) => setExportProgress(percent));
      downloadBlob(blob, backupFileName());
      notify('备份已导出，包含全部文件夹、文档与图片');
    } catch (err) {
      notify(err instanceof Error ? err.message : '导出失败，请重试', 'error');
    } finally {
      setExportBusy(false);
      setExportProgress(0);
    }
  };

  /** 打开导入向导前同样先保存当前编辑，避免未保存内容在覆盖恢复时丢失。 */
  const handleOpenImport = async () => {
    await editor.flush();
    setImportOpen(true);
  };

  const handleImported = (result: ImportResult) => {
    if (result.mode === 'replace') {
      notify(`完整恢复完成：${result.folders} 个文件夹、${result.documents} 篇文档、${result.images} 张图片`);
    } else {
      notify(`合并导入完成：新增 ${result.folders} 个文件夹、${result.documents} 篇文档、${result.images} 张图片`);
    }
  };

  const handleEditorPrefsChange = (prefs: { fontSize: number; lineHeight: number }) => {
    void saveSettings({ editorPrefs: prefs });
  };

  // 完整恢复清空数据后，若当前选中的文档已不存在，兜底回到空状态
  useEffect(() => {
    if (selectedDocId && !index.docById.has(selectedDocId)) {
      setSelectedDocId(null);
      void saveSettings({ lastOpenedDocumentId: null });
    }
  }, [index, selectedDocId]);

  const currentDoc = selectedDoc;
  const defaultParentId = currentDoc ? currentDoc.parentId : null;

  return (
    <div className="app">
      <Toolbar
        searchSlot={
          <SearchBox documents={documents ?? []} index={index} onOpen={(id) => void openDocumentFromSearch(id)} />
        }
        onCreateDoc={() => void handleCreateDocIn(defaultParentId)}
        onCreateFolder={() => void handleCreateFolderIn(null)}
        onExport={() => void handleExport()}
        onImport={() => void handleOpenImport()}
        onOpenSettings={() => setSettingsOpen(true)}
        exportBusy={exportBusy}
        exportProgress={exportProgress}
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
          editorPrefs={settings?.editorPrefs ?? null}
          titleFocusToken={titleFocusToken}
          onCreateDoc={() => void handleCreateDocIn(defaultParentId)}
          onCreateFolder={() => void handleCreateFolderIn(null)}
        />
      </div>

      <ImportDialog open={importOpen} onClose={() => setImportOpen(false)} onImported={handleImported} />
      <SettingsDialog
        open={settingsOpen}
        settings={settings ?? null}
        exportBusy={exportBusy}
        onClose={() => setSettingsOpen(false)}
        onEditorPrefsChange={handleEditorPrefsChange}
        onExport={() => {
          setSettingsOpen(false);
          void handleExport();
        }}
        onImport={() => {
          setSettingsOpen(false);
          void handleOpenImport();
        }}
      />
    </div>
  );
}
