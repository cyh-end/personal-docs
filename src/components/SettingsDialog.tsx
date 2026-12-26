import { useEffect, useRef, useState } from 'react';
import { DEFAULT_SETTINGS } from '../db/database';
import type { AppSettings } from '../types/models';
import { CloseIcon, CloudOffIcon, ExportIcon, ImportIcon } from './icons';

interface SettingsDialogProps {
  open: boolean;
  settings: AppSettings | null;
  exportBusy: boolean;
  onClose: () => void;
  onEditorPrefsChange: (prefs: { fontSize: number; lineHeight: number }) => void;
  onExport: () => void;
  onImport: () => void;
}

/**
 * 轻量设置：数据隐私说明、编辑器字号/行高偏好、备份恢复入口。
 * 第一阶段不做账号、同步与任何云端配置。
 */
export function SettingsDialog({
  open,
  settings,
  exportBusy,
  onClose,
  onEditorPrefsChange,
  onExport,
  onImport,
}: SettingsDialogProps) {
  const [fontSize, setFontSize] = useState(settings?.editorPrefs.fontSize ?? DEFAULT_SETTINGS.editorPrefs.fontSize);
  const [lineHeight, setLineHeight] = useState(settings?.editorPrefs.lineHeight ?? DEFAULT_SETTINGS.editorPrefs.lineHeight);
  const saveTimer = useRef<number | null>(null);

  useEffect(() => {
    if (open) {
      setFontSize(settings?.editorPrefs.fontSize ?? DEFAULT_SETTINGS.editorPrefs.fontSize);
      setLineHeight(settings?.editorPrefs.lineHeight ?? DEFAULT_SETTINGS.editorPrefs.lineHeight);
    }
  }, [open, settings]);

  if (!open) return null;

  const scheduleSave = (next: { fontSize: number; lineHeight: number }) => {
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => onEditorPrefsChange(next), 250);
  };

  const changeFontSize = (value: number) => {
    setFontSize(value);
    scheduleSave({ fontSize: value, lineHeight });
  };
  const changeLineHeight = (value: number) => {
    setLineHeight(value);
    scheduleSave({ fontSize, lineHeight: value });
  };

  return (
    <div
      className="modal-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal settings-modal" role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <div className="import-head">
          <h3 className="modal-title" id="settings-title" style={{ margin: 0 }}>
            设置
          </h3>
          <button type="button" className="icon-btn" aria-label="关闭" onClick={onClose}>
            <CloseIcon size={16} />
          </button>
        </div>

        <section className="settings-section">
          <h4 className="settings-section-title">数据与隐私</h4>
          <div className="settings-privacy">
            <CloudOffIcon size={18} />
            <p>
              所有文档、文件夹和图片都只保存在当前浏览器的本地数据库（IndexedDB）中，不会上传到 GitHub
              或任何服务器，也没有统计或广告 SDK。
              <br />
              更换浏览器、设备或访问网址后，本地数据不会自动同步；请使用「导出备份 / 导入备份」迁移，
              并定期导出 ZIP 防止清理浏览器数据时丢失。
            </p>
          </div>
        </section>

        <section className="settings-section">
          <h4 className="settings-section-title">编辑器偏好</h4>
          <label className="settings-row">
            <span className="settings-row-label">正文字号</span>
            <input
              type="range"
              min={14}
              max={18}
              step={1}
              value={fontSize}
              onChange={(e) => changeFontSize(Number(e.target.value))}
            />
            <span className="settings-row-value">{fontSize}px</span>
          </label>
          <label className="settings-row">
            <span className="settings-row-label">行高</span>
            <input
              type="range"
              min={1.5}
              max={2.1}
              step={0.05}
              value={lineHeight}
              onChange={(e) => changeLineHeight(Number(e.target.value))}
            />
            <span className="settings-row-value">{lineHeight.toFixed(2)}</span>
          </label>
        </section>

        <section className="settings-section">
          <h4 className="settings-section-title">备份与恢复</h4>
          <div className="settings-data-actions">
            <button type="button" className="btn btn-ghost" onClick={onExport} disabled={exportBusy}>
              <ExportIcon size={15} />
              {exportBusy ? '正在导出…' : '导出备份 ZIP'}
            </button>
            <button type="button" className="btn btn-ghost" onClick={onImport}>
              <ImportIcon size={15} />
              导入备份
            </button>
          </div>
        </section>

        <div className="modal-actions" style={{ marginTop: 22 }}>
          <button type="button" className="btn btn-primary" onClick={onClose}>
            完成
          </button>
        </div>
      </div>
    </div>
  );
}
