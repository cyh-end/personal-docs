import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { useConfirm } from './Dialog';
import {
  importBackupMerge,
  importBackupReplace,
  parseBackup,
  type ImportResult,
  type ParsedBackup,
} from '../services/backup';
import { formatDateTime, formatFileSize } from '../utils/format';
import { AlertIcon, CheckIcon, CloseIcon, FileIcon, FolderIcon, ImageIcon, ImportIcon } from './icons';

type Stage = 'idle' | 'ready' | 'working' | 'done' | 'error';
type ImportMode = 'merge' | 'replace';

interface ImportDialogProps {
  open: boolean;
  onClose: () => void;
  onImported: (result: ImportResult) => void;
}

/**
 * 导入备份向导：
 * 选择 ZIP → 解析校验（格式/版本/必需文件/图片与引用完整性）→
 * 选择「合并导入」或「完整恢复」（后者二次确认）→ 单事务写库 → 结果。
 * 校验或写库失败都不会改动现有数据（写库事务整体回滚）。
 */
export function ImportDialog({ open, onClose, onImported }: ImportDialogProps) {
  const confirm = useConfirm();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [stage, setStage] = useState<Stage>('idle');
  const [mode, setMode] = useState<ImportMode>('merge');
  const [parsed, setParsed] = useState<ParsedBackup | null>(null);
  const [fileName, setFileName] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [progressLabel, setProgressLabel] = useState('');
  const [result, setResult] = useState<ImportResult | null>(null);

  // 每次打开都重置为初始状态
  useEffect(() => {
    if (open) {
      setStage('idle');
      setMode('merge');
      setParsed(null);
      setFileName('');
      setErrorMsg('');
      setProgressLabel('');
      setResult(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }, [open]);

  if (!open) return null;

  const reset = () => {
    setStage('idle');
    setParsed(null);
    setFileName('');
    setErrorMsg('');
    setResult(null);
    setMode('merge');
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleClose = () => {
    if (stage === 'working') return; // 写入过程中不允许关闭，避免状态不明
    onClose();
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    setErrorMsg('');
    setStage('working');
    setProgressLabel('正在校验备份文件…');
    try {
      const backup = await parseBackup(file);
      setParsed(backup);
      setStage('ready');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '备份解析失败');
      setStage('error');
    }
  };

  const handleStart = async () => {
    if (!parsed || stage === 'working') return;

    if (mode === 'replace') {
      const ok = await confirm({
        title: '确认完整恢复？',
        danger: true,
        confirmText: '全部覆盖并恢复',
        message: (
          <>
            完整恢复会<strong>清空当前所有文件夹、文档和图片</strong>，再写入备份中的内容，此操作不可撤销。
            <br />
            建议先取消并「导出备份」保存当前数据。
          </>
        ),
      });
      if (!ok) return;
    }

    setStage('working');
    setProgressLabel(mode === 'replace' ? '正在清空并恢复数据…' : '正在合并导入…');
    try {
      const importResult =
        mode === 'replace' ? await importBackupReplace(parsed) : await importBackupMerge(parsed);
      setResult(importResult);
      setStage('done');
      onImported(importResult);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '导入失败，数据已回滚，现有内容未被修改');
      setStage('error');
    }
  };

  const counts = parsed?.manifest.counts;

  return (
    <div
      className="modal-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div className="modal import-modal" role="dialog" aria-modal="true" aria-labelledby="import-title">
        <div className="import-head">
          <h3 className="modal-title" id="import-title" style={{ margin: 0 }}>
            导入备份
          </h3>
          {stage !== 'working' && (
            <button type="button" className="icon-btn" aria-label="关闭" onClick={handleClose}>
              <CloseIcon size={16} />
            </button>
          )}
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept=".zip,application/zip"
          className="hidden-file-input"
          onChange={(e) => void handleFileChange(e)}
        />

        {stage === 'idle' && (
          <div className="import-body">
            <p className="modal-body" style={{ marginBottom: 16 }}>
              选择此前通过「导出备份」生成的 ZIP 文件。导入前会先校验文件格式、版本、必需数据与图片完整性，
              校验通过后才会写入。
            </p>
            <button type="button" className="import-dropzone" onClick={() => fileInputRef.current?.click()}>
              <span className="import-dropzone-icon">
                <ImportIcon size={26} />
              </span>
              <span className="import-dropzone-title">点击选择备份 ZIP 文件</span>
              <span className="import-dropzone-hint">仅读取本地文件，不会上传到任何服务器</span>
            </button>
          </div>
        )}

        {stage === 'working' && (
          <div className="import-body import-status">
            <span className="import-spinner" aria-hidden />
            <p className="import-status-text">{progressLabel || '处理中…'}</p>
            {fileName && <p className="import-status-file">{fileName}</p>}
          </div>
        )}

        {stage === 'error' && (
          <div className="import-body">
            <div className="import-error">
              <AlertIcon size={20} />
              <div>
                <strong>无法导入</strong>
                <p>{errorMsg}</p>
              </div>
            </div>
            <div className="modal-actions" style={{ marginTop: 18 }}>
              <button type="button" className="btn btn-ghost" onClick={handleClose}>
                取消
              </button>
              <button type="button" className="btn btn-primary" onClick={() => fileInputRef.current?.click()}>
                重新选择文件
              </button>
            </div>
          </div>
        )}

        {stage === 'ready' && parsed && counts && (
          <div className="import-body">
            <div className="import-summary">
              <div className="import-summary-file">
                <FileIcon size={16} />
                <span title={fileName}>{fileName}</span>
              </div>
              <div className="import-summary-meta">
                备份时间：{formatDateTime(parsed.manifest.exportedAtMs)} · 版本 v{parsed.manifest.backupVersion}
              </div>
              <div className="import-counts">
                <span>
                  <FolderIcon size={15} /> {counts.folders} 个文件夹
                </span>
                <span>
                  <FileIcon size={15} /> {counts.documents} 篇文档
                </span>
                <span>
                  <ImageIcon size={15} /> {counts.images} 张图片
                </span>
                <span>{formatFileSize(counts.bytes)}</span>
              </div>
            </div>

            <div className="import-modes" role="radiogroup" aria-label="导入模式">
              <label className={`import-mode${mode === 'merge' ? ' is-selected' : ''}`}>
                <input
                  type="radio"
                  name="import-mode"
                  value="merge"
                  checked={mode === 'merge'}
                  onChange={() => setMode('merge')}
                />
                <span className="import-mode-text">
                  <strong>合并导入（推荐）</strong>
                  <span>保留现有全部内容，把备份作为新副本加入；ID 冲突时自动生成新 ID 并修复目录、文档与图片关联。</span>
                </span>
              </label>
              <label className={`import-mode danger${mode === 'replace' ? ' is-selected' : ''}`}>
                <input
                  type="radio"
                  name="import-mode"
                  value="replace"
                  checked={mode === 'replace'}
                  onChange={() => setMode('replace')}
                />
                <span className="import-mode-text">
                  <strong>完整恢复（覆盖）</strong>
                  <span>先清空当前所有文件夹、文档和图片，再完整恢复为备份内容；本机界面偏好设置保留。操作不可撤销。</span>
                </span>
              </label>
            </div>

            <div className="modal-actions" style={{ marginTop: 20 }}>
              <button type="button" className="btn btn-ghost" onClick={handleClose}>
                取消
              </button>
              <button
                type="button"
                className={`btn ${mode === 'replace' ? 'btn-danger' : 'btn-primary'}`}
                onClick={() => void handleStart()}
              >
                {mode === 'replace' ? '完整恢复…' : '开始合并导入'}
              </button>
            </div>
          </div>
        )}

        {stage === 'done' && result && (
          <div className="import-body import-done">
            <span className="import-done-icon">
              <CheckIcon size={26} />
            </span>
            <h4>导入完成</h4>
            <p>
              已{result.mode === 'replace' ? '恢复' : '合并导入'} <strong>{result.folders}</strong> 个文件夹、
              <strong> {result.documents}</strong> 篇文档、<strong>{result.images}</strong> 张图片。
            </p>
            <div className="modal-actions" style={{ marginTop: 18 }}>
              <button type="button" className="btn btn-primary" onClick={handleClose}>
                完成
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
