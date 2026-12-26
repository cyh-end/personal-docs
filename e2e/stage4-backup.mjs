/**
 * 阶段四（2/2）：ZIP 备份导出 / 完整恢复 / 合并导入 / 异常校验 / 设置偏好。
 *
 * 数据可靠性重点：
 *  - 导出 ZIP 内部结构、ID/关系/时间/排序、图片原始字节逐一校验；
 *  - 完整恢复先测「二次确认取消不写库」，再测确认后清空垃圾并恢复，图片可渲染、刷新仍在；
 *  - 合并导入验证现有数据保留、全部新 ID、parentId / image.documentId / 正文 imageId 三类关联重映射；
 *  - 坏 ZIP（非 zip / 缺 manifest / 高版本 / 图片缺失 / 正文引用悬空）必须在写库前报错且数据不变；
 *  - 编辑器字号/行高偏好持久化并在刷新后生效。
 *
 * 运行：node e2e/stage4-backup.mjs（需 dev server 在 5173）
 * 每个场景使用独立 browserContext（独立 IndexedDB），可重复运行。
 */
import { chromium } from '@playwright/test';
import JSZip from 'jszip';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASE = process.env.BASE_URL || 'http://localhost:5173/';
const tmpDir = mkdtempSync(join(tmpdir(), 'pd-backup-'));

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const KNOWN_DEV_WARNINGS = ['flushSync was called from inside a lifecycle method'];

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--no-first-run', '--no-default-browser-check'] });

async function makeContext() {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: 'zh-CN',
    acceptDownloads: true,
  });
  const page = await context.newPage();
  const errors = [];
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    if (KNOWN_DEV_WARNINGS.some((w) => text.includes(w))) return;
    errors.push(text.split('\n')[0]);
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForSelector('.app');
  return { context, page, errors };
}

/** 读取 IndexedDB 全量业务数据（Blob 只回传元数据，字节在 Node 端比对）。 */
async function snapshot(page) {
  return page.evaluate(async () => {
    const { db } = await import('/src/db/database.ts');
    const [folders, documents, images, settings] = await Promise.all([
      db.folders.toArray(),
      db.documents.toArray(),
      db.images.toArray(),
      db.settings.toArray(),
    ]);
    return {
      folders: folders.map((f) => ({
        id: f.id, parentId: f.parentId, name: f.name, sortOrder: f.sortOrder,
        createdAt: f.createdAt, updatedAt: f.updatedAt,
      })),
      documents: documents.map((d) => ({
        id: d.id, parentId: d.parentId, title: d.title, sortOrder: d.sortOrder,
        createdAt: d.createdAt, updatedAt: d.updatedAt, textContent: d.textContent, content: d.content,
      })),
      images: images.map((i) => ({
        id: i.id, documentId: i.documentId, mimeType: i.mimeType, fileName: i.fileName,
        size: i.size, createdAt: i.createdAt, blobSize: i.blob?.size, blobType: i.blob?.type,
      })),
      settings: settings.map((s) => ({ key: s.key, sidebarWidth: s.sidebarWidth, editorPrefs: s.editorPrefs })),
    };
  });
}

/** 造一套带层级、文档正文和一张本地图片的备份数据；返回 ID 与原始 PNG 字节。 */
async function seedBackupData(page) {
  const dataUrl = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 320;
    c.height = 180;
    const x = c.getContext('2d');
    const g = x.createLinearGradient(0, 0, 320, 180);
    g.addColorStop(0, '#3370ff');
    g.addColorStop(1, '#34a853');
    x.fillStyle = g;
    x.fillRect(0, 0, 320, 180);
    x.fillStyle = '#fff';
    x.font = 'bold 26px sans-serif';
    x.textAlign = 'center';
    x.fillText('Backup Image', 160, 100);
    return c.toDataURL('image/png');
  });
  const pngBuffer = Buffer.from(dataUrl.split(',')[1], 'base64');

  const ids = await page.evaluate(async (dataUrl) => {
    const ws = await import('/src/services/workspace.ts');
    const { saveImageFile } = await import('/src/services/images.ts');
    const { plainTextToDocJson } = await import('/src/utils/docContent.ts');

    const root = await ws.createFolder(null, '备份测试目录');
    const sub = await ws.createFolder(root.id, '子目录');
    const d1 = await ws.createDocument(root.id, '备份文档A');
    const d2 = await ws.createDocument(sub.id, '备份文档B');

    const blob = await (await fetch(dataUrl)).blob();
    const img = await saveImageFile(d1.id, blob, { fileName: 'shot.png', mimeType: 'image/png' });

    const contentA = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: '这是备份文档A的正文，下面是一张本地图片。' }] },
        { type: 'image', attrs: { imageId: img.id, alt: '测试图', title: null } },
      ],
    };
    await ws.saveDocumentContent(d1.id, {
      title: '备份文档A',
      content: contentA,
      textContent: '这是备份文档A的正文，下面是一张本地图片。',
    });
    await ws.saveDocumentContent(d2.id, {
      title: '备份文档B',
      content: plainTextToDocJson('子目录里的文档B正文，用于校验目录层级与父子关系。'),
      textContent: '子目录里的文档B正文，用于校验目录层级与父子关系。',
    });
    return { root: root.id, sub: sub.id, d1: d1.id, d2: d2.id, image: img.id };
  }, dataUrl);

  await sleep(300);
  return { ids, pngBuffer };
}

async function expandFolder(page, name) {
  const row = page.locator('.tree-row').filter({ has: page.locator('.tree-label', { hasText: new RegExp(`^${escRe(name)}$`) }) }).first();
  await row.waitFor({ state: 'visible', timeout: 5000 });
  if ((await row.locator('svg.caret-open').count()) === 0) await row.click();
  await sleep(180);
}

async function openDoc(page, name) {
  const label = page.locator('.tree-label').filter({ hasText: new RegExp(`^${escRe(name)}$`) }).first();
  await label.waitFor({ state: 'visible', timeout: 5000 });
  await label.click();
  await page.waitForFunction((n) => document.querySelector('.doc-title-input')?.value === n, name, { timeout: 6000 });
  await sleep(250);
}

async function expectImageVisible(page, imageId) {
  await page.waitForFunction(
    (id) => {
      const img = document.querySelector(`.ProseMirror .doc-image-node[data-image-id="${id}"] img`);
      return !!img && img.complete && img.naturalWidth > 0;
    },
    imageId,
    { timeout: 9000 },
  );
}

async function exportZip(page) {
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 20000 }),
    page.locator('button[aria-label="导出备份"]').click(),
  ]);
  const suggested = download.suggestedFilename();
  const savePath = join(tmpDir, suggested);
  await download.saveAs(savePath);
  return { suggested, savePath, buffer: readFileSync(savePath) };
}

async function openImport(page) {
  await page.locator('button[aria-label="导入备份"]').click();
  await page.locator('.import-modal').waitFor({ state: 'visible', timeout: 5000 });
}

async function uploadZip(page, filePath) {
  const input = page.locator('.import-modal input[type="file"]');
  await input.evaluate((el) => { el.value = ''; });
  await input.setInputFiles(filePath);
}

async function waitReady(page) {
  await page.locator('.import-modal .import-summary').waitFor({ state: 'visible', timeout: 10000 });
}
async function waitDone(page) {
  await page.locator('.import-modal .import-done').waitFor({ state: 'visible', timeout: 20000 });
}
async function waitImportError(page, keyword) {
  await page.waitForFunction(
    (kw) => document.querySelector('.import-modal .import-error p')?.textContent?.includes(kw),
    keyword,
    { timeout: 10000 },
  );
  return page.locator('.import-modal .import-error p').textContent();
}
async function chooseReplace(page) {
  await page.locator('.import-modal .import-mode.danger').click();
}
async function clickStart(page, mode) {
  const name = mode === 'replace' ? '完整恢复…' : '开始合并导入';
  await page.getByRole('button', { name }).click();
}
async function confirmDialog(page, confirmText) {
  const dlg = page.locator('[role="alertdialog"]');
  await dlg.waitFor({ state: 'visible', timeout: 5000 });
  await dlg.getByRole('button', { name: confirmText }).click();
  await dlg.waitFor({ state: 'hidden', timeout: 5000 });
}

/* ============================ 场景 A：导出 + 完整恢复 ============================ */
async function runExportAndReplace() {
  const { context, page, errors } = await makeContext();
  let zipPath = '';
  let pngBuffer = null;
  let ids = null;
  try {
    ({ ids, pngBuffer } = await seedBackupData(page));

    // 先打开含图文档，验证图片能从本地库渲染，再导出（同时覆盖导出前 flush）
    await expandFolder(page, '备份测试目录');
    await openDoc(page, '备份文档A');
    await expectImageVisible(page, ids.image);

    const zip = await exportZip(page);
    zipPath = zip.savePath;
    check('导出文件名含日期且符合命名规则', /^personal-docs-backup-\d{8}-\d{6}\.zip$/.test(zip.suggested), zip.suggested);
    const today = new Date();
    const ymd = `${today.getFullYear()}${String(today.getMonth() + 1).padStart(2, '0')}${String(today.getDate()).padStart(2, '0')}`;
    check('导出文件名日期为当天', zip.suggested.includes(`-${ymd}-`), zip.suggested);

    // ---- Node 端校验 ZIP 内部结构与内容 ----
    const z = await JSZip.loadAsync(zip.buffer);
    const manifest = JSON.parse(await z.file('manifest.json').async('string'));
    const zFolders = JSON.parse(await z.file('folders.json').async('string'));
    const zDocs = JSON.parse(await z.file('documents.json').async('string'));

    check('manifest 标识与版本正确', manifest.app === 'personal-docs' && manifest.backupVersion === 1 && manifest.dataStructureVersion === 1,
      `app=${manifest.app} v=${manifest.backupVersion}/${manifest.dataStructureVersion}`);
    check('manifest 导出时间为最近 60 秒', Math.abs(Date.now() - manifest.exportedAtMs) < 60000, manifest.exportedAt);
    check('manifest 计数正确（2 文件夹 / 2 文档 / 1 图片）',
      manifest.counts.folders === 2 && manifest.counts.documents === 2 && manifest.counts.images === 1 && manifest.counts.bytes === pngBuffer.length,
      JSON.stringify(manifest.counts));

    const imgMeta = manifest.images[0];
    const imgEntry = z.file(`images/${ids.image}.png`);
    check('manifest.images 元数据完整且指向 images/<id>.png',
      imgMeta.id === ids.image && imgMeta.documentId === ids.d1 && imgMeta.mimeType === 'image/png' &&
      imgMeta.file === `images/${ids.image}.png` && imgMeta.size === pngBuffer.length,
      JSON.stringify(imgMeta));
    check('ZIP 内存在图片原始文件', !!imgEntry, `images/${ids.image}.png`);
    const imgBytes = await imgEntry.async('nodebuffer');
    check('ZIP 内图片字节与原始 PNG 完全一致', imgBytes.equals(pngBuffer), `${imgBytes.length} vs ${pngBuffer.length}`);

    const snap0 = await snapshot(page);
    check('ZIP folders.json 数量与库一致', zFolders.length === snap0.folders.length && zFolders.length === 2);
    check('ZIP documents.json 数量与库一致', zDocs.length === snap0.documents.length && zDocs.length === 2);

    const zfMap = new Map(zFolders.map((f) => [f.id, f]));
    for (const s of snap0.folders) {
      const zf = zfMap.get(s.id);
      check(`文件夹「${s.name}」ID/父级/排序/时间完整保留`,
        !!zf && zf.parentId === s.parentId && zf.name === s.name && zf.sortOrder === s.sortOrder &&
        zf.createdAt === s.createdAt && zf.updatedAt === s.updatedAt,
        zf ? `${zf.parentId} ${zf.sortOrder} ${zf.createdAt}` : 'missing');
    }
    const zdMap = new Map(zDocs.map((d) => [d.id, d]));
    for (const s of snap0.documents) {
      const zd = zdMap.get(s.id);
      check(`文档「${s.title}」ID/父级/排序/时间/纯文本保留`,
        !!zd && zd.parentId === s.parentId && zd.title === s.title && zd.sortOrder === s.sortOrder &&
        zd.createdAt === s.createdAt && zd.updatedAt === s.updatedAt && zd.textContent === s.textContent);
    }
    const d1InZip = zdMap.get(ids.d1);
    check('ZIP 文档正文只引用 imageId（不内嵌 base64）',
      JSON.stringify(d1InZip.content).includes(ids.image) && !JSON.stringify(d1InZip.content).includes('data:image'),
      'content 含 imageId 且无 data:image');

    // ---- 造「额外垃圾」并改本机偏好，用于验证完整恢复的清空与 settings 保留 ----
    const junk = await page.evaluate(async () => {
      const ws = await import('/src/services/workspace.ts');
      const { saveSettings } = await import('/src/db/database.ts');
      const f = await ws.createFolder(null, '垃圾文件夹');
      const d = await ws.createDocument(null, '垃圾文档');
      await saveSettings({ sidebarWidth: 300 });
      return { f: f.id, d: d.id };
    });
    const snapJunk = await snapshot(page);
    check('造垃圾后为 3 文件夹 / 3 文档 / 1 图片',
      snapJunk.folders.length === 3 && snapJunk.documents.length === 3 && snapJunk.images.length === 1);

    // ---- 完整恢复：二次确认「取消」必须不写库 ----
    await openImport(page);
    await uploadZip(page, zipPath);
    await waitReady(page);
    check('导入向导显示备份摘要（2/2/1）',
      (await page.locator('.import-counts').textContent()).replace(/\s+/g, ' ').includes('2 个文件夹') &&
      (await page.locator('.import-counts').textContent()).includes('2 篇文档') &&
      (await page.locator('.import-counts').textContent()).includes('1 张图片'));
    await chooseReplace(page);
    await clickStart(page, 'replace');
    await page.locator('[role="alertdialog"]').waitFor({ state: 'visible', timeout: 5000 });
    check('完整恢复弹出危险二次确认', (await page.locator('#confirm-title').textContent()).includes('确认完整恢复'));
    await confirmDialog(page, '取消');
    await sleep(300);
    const snapCancel = await snapshot(page);
    check('取消二次确认后数据原样保留（垃圾仍在、备份仍在）',
      snapCancel.folders.length === 3 && snapCancel.documents.length === 3 &&
      snapCancel.folders.some((f) => f.id === junk.f) && snapCancel.documents.some((d) => d.id === junk.d),
      `folders=${snapCancel.folders.length} docs=${snapCancel.documents.length}`);
    check('取消后导入向导仍停留在选择模式页', await page.locator('.import-summary').isVisible());

    // ---- 再次确认，执行完整恢复 ----
    await clickStart(page, 'replace');
    await confirmDialog(page, '全部覆盖并恢复');
    await waitDone(page);
    const doneText = await page.locator('.import-done').textContent();
    check('完整恢复完成文案正确（2/2/1）', doneText.includes('已恢复') && doneText.includes('2') && doneText.includes('1'), doneText.replace(/\s+/g, ' '));
    await page.locator('.import-done button:has-text("完成")').click();
    await page.locator('.import-modal').waitFor({ state: 'hidden', timeout: 5000 });

    const snapR = await snapshot(page);
    check('完整恢复后垃圾被清空、备份数据回来（2/2/1，ID 与备份一致）',
      snapR.folders.length === 2 && snapR.documents.length === 2 && snapR.images.length === 1 &&
      snapR.folders.every((f) => [ids.root, ids.sub].includes(f.id)) &&
      snapR.documents.every((d) => [ids.d1, ids.d2].includes(d.id)) &&
      !snapR.folders.some((f) => f.id === junk.f) && !snapR.documents.some((d) => d.id === junk.d),
      `folders=${snapR.folders.length} docs=${snapR.documents.length}`);
    check('完整恢复保留本机设置（sidebarWidth=300）',
      snapR.settings[0]?.sidebarWidth === 300, JSON.stringify(snapR.settings[0]?.sidebarWidth));
    check('恢复后图片记录元数据与字节大小一致',
      snapR.images[0].id === ids.image && snapR.images[0].documentId === ids.d1 &&
      snapR.images[0].blobSize === pngBuffer.length && snapR.images[0].blobType === 'image/png');

    // UI 打开恢复后的文档，图片可渲染
    await expandFolder(page, '备份测试目录');
    await openDoc(page, '备份文档A');
    await expectImageVisible(page, ids.image);
    check('完整恢复后图片在编辑器中正常显示（objectURL 解码成功）', true);

    // 刷新：数据持久，且 lastOpened 恢复后自动打开该文档、图片仍在
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('.app');
    await page.waitForFunction(() => document.querySelector('.doc-title-input')?.value === '备份文档A', null, { timeout: 8000 });
    await expectImageVisible(page, ids.image);
    const snapReload = await snapshot(page);
    check('刷新后数据仍为 2/2/1 且图片仍可显示',
      snapReload.folders.length === 2 && snapReload.documents.length === 2 && snapReload.images.length === 1);

    check('场景 A 浏览器控制台无未预期 error', errors.length === 0, errors.slice(0, 3).join(' | '));
    return { zipPath, pngBuffer, ids };
  } catch (err) {
    check('场景 A（导出+完整恢复）未抛出异常', false, err?.stack?.split('\n').slice(0, 5).join(' / ') || String(err));
    await page.screenshot({ path: join(tmpDir, 'stage4-backup-a-error.png') }).catch(() => {});
    throw err;
  } finally {
    await context.close();
  }
}

/* ============================ 场景 B：合并导入 ============================ */
async function runMerge(zipPath, pngBuffer, ids) {
  const { context, page, errors } = await makeContext();
  try {
    const existing = await page.evaluate(async () => {
      const ws = await import('/src/services/workspace.ts');
      const { plainTextToDocJson } = await import('/src/utils/docContent.ts');
      const f = await ws.createFolder(null, '我的现有目录');
      const d = await ws.createDocument(null, '我的现有文档');
      await ws.saveDocumentContent(d.id, {
        title: '我的现有文档',
        content: plainTextToDocJson('现有内容不应被删除'),
        textContent: '现有内容不应被删除',
      });
      return { f: f.id, d: d.id };
    });
    const before = await snapshot(page);

    await openImport(page);
    await uploadZip(page, zipPath);
    await waitReady(page);
    // 默认选中合并导入
    check('导入向导默认选中「合并导入」', await page.locator('.import-mode').first().locator('input').isChecked());
    await clickStart(page, 'merge');
    await waitDone(page);
    const doneText = await page.locator('.import-done').textContent();
    check('合并导入完成文案正确（新增 2/2/1）', doneText.includes('合并导入') && doneText.includes('2') && doneText.includes('1'), doneText.replace(/\s+/g, ' '));
    await page.locator('.import-done button:has-text("完成")').click();
    await page.locator('.import-modal').waitFor({ state: 'hidden', timeout: 5000 });

    const after = await snapshot(page);
    check('合并后总数 = 现有 1/1/0 + 备份 2/2/1 = 3/3/1',
      after.folders.length === 3 && after.documents.length === 3 && after.images.length === 1,
      `${after.folders.length}/${after.documents.length}/${after.images.length}`);
    check('现有文件夹与文档原样保留（ID/名称/父级不变）',
      after.folders.some((f) => f.id === existing.f && f.name === '我的现有目录') &&
      after.documents.some((d) => d.id === existing.d && d.title === '我的现有文档'));

    const rRoot = after.folders.find((f) => f.name === '备份测试目录');
    const rSub = after.folders.find((f) => f.name === '子目录');
    const rD1 = after.documents.find((d) => d.title === '备份文档A');
    const rD2 = after.documents.find((d) => d.title === '备份文档B');
    const rImg = after.images[0];
    check('备份节点全部生成新 ID（不与原 ID 冲突）',
      rRoot && rSub && rD1 && rD2 && rImg &&
      ![rRoot.id, rSub.id, rD1.id, rD2.id, rImg.id].includes(ids.root) &&
      rRoot.id !== ids.root && rSub.id !== ids.sub && rD1.id !== ids.d1 && rD2.id !== ids.d2 && rImg.id !== ids.image);

    check('合并后文件夹父子关系正确重映射（子目录→副本根）', rSub.parentId === rRoot.id, `${rSub.parentId} vs ${rRoot.id}`);
    check('合并后文档父级关系正确重映射（A→副本根，B→副本子目录）',
      rD1.parentId === rRoot.id && rD2.parentId === rSub.id);
    check('合并后图片 documentId 重映射到副本文档', rImg.documentId === rD1.id, `${rImg.documentId} vs ${rD1.id}`);
    const contentJson = JSON.stringify(rD1.content);
    check('合并后正文 imageId 已重写为新图片 ID，且不含旧 ID',
      contentJson.includes(rImg.id) && !contentJson.includes(ids.image));
    check('合并后图片字节大小一致', rImg.size === pngBuffer.length && rImg.blobSize === pngBuffer.length);
    check('副本根文件夹排序接到现有根级内容之后（不覆盖原排序）',
      rRoot.sortOrder > before.folders.find((f) => f.id === existing.f).sortOrder,
      `rRoot=${rRoot.sortOrder} existing=${before.folders.find((f) => f.id === existing.f).sortOrder}`);

    // UI 打开副本图片，验证新 imageId 能取到 Blob
    await expandFolder(page, '备份测试目录');
    await openDoc(page, '备份文档A');
    await expectImageVisible(page, rImg.id);
    check('合并副本中的图片可正常显示（关联修复成功）', true);

    check('场景 B 浏览器控制台无未预期 error', errors.length === 0, errors.slice(0, 3).join(' | '));
  } catch (err) {
    check('场景 B（合并导入）未抛出异常', false, err?.stack?.split('\n').slice(0, 5).join(' / ') || String(err));
    await page.screenshot({ path: join(tmpDir, 'stage4-backup-b-error.png') }).catch(() => {});
  } finally {
    await context.close();
  }
}

/* ============================ 场景 C：异常备份，写库前拒绝且数据不变 ============================ */
async function makeBadZips() {
  const paths = {};
  // 1) 根本不是 zip
  paths.notZip = join(tmpDir, 'bad-notzip.zip');
  writeFileSync(paths.notZip, 'this is plain text, not a zip');

  // 2) 缺 manifest
  const z2 = new JSZip();
  z2.file('folders.json', '[]');
  z2.file('documents.json', '[]');
  paths.noManifest = join(tmpDir, 'bad-no-manifest.zip');
  writeFileSync(paths.noManifest, await z2.generateAsync({ type: 'nodebuffer' }));

  // 3) 备份版本过高
  const z3 = new JSZip();
  z3.file('manifest.json', JSON.stringify({
    app: 'personal-docs', backupVersion: 99, dataStructureVersion: 1,
    exportedAt: new Date().toISOString(), exportedAtMs: Date.now(),
    counts: { folders: 0, documents: 0, images: 0, bytes: 0 }, images: [],
  }));
  z3.file('folders.json', '[]');
  z3.file('documents.json', '[]');
  paths.highVersion = join(tmpDir, 'bad-high-version.zip');
  writeFileSync(paths.highVersion, await z3.generateAsync({ type: 'nodebuffer' }));

  // 4) manifest 声明了图片但 ZIP 内缺失
  const z4 = new JSZip();
  z4.file('manifest.json', JSON.stringify({
    app: 'personal-docs', backupVersion: 1, dataStructureVersion: 1,
    exportedAt: new Date().toISOString(), exportedAtMs: Date.now(),
    counts: { folders: 1, documents: 1, images: 1, bytes: 123 },
    images: [{ id: 'imgX', documentId: 'doc1', mimeType: 'image/png', fileName: 'x.png', size: 123, createdAt: 1, file: 'images/imgX.png' }],
  }));
  z4.file('folders.json', JSON.stringify([{ id: 'f1', parentId: null, name: 'F', sortOrder: 0, createdAt: 1, updatedAt: 1 }]));
  z4.file('documents.json', JSON.stringify([{
    id: 'doc1', parentId: 'f1', title: '坏图文档',
    content: { type: 'doc', content: [{ type: 'image', attrs: { imageId: 'imgX' } }] },
    textContent: '', sortOrder: 0, createdAt: 1, updatedAt: 1,
  }]));
  paths.missingImage = join(tmpDir, 'bad-missing-image.zip');
  writeFileSync(paths.missingImage, await z4.generateAsync({ type: 'nodebuffer' }));

  // 5) 正文引用了备份中不存在的图片（悬空引用）
  const z5 = new JSZip();
  z5.file('manifest.json', JSON.stringify({
    app: 'personal-docs', backupVersion: 1, dataStructureVersion: 1,
    exportedAt: new Date().toISOString(), exportedAtMs: Date.now(),
    counts: { folders: 0, documents: 1, images: 0, bytes: 0 }, images: [],
  }));
  z5.file('folders.json', '[]');
  z5.file('documents.json', JSON.stringify([{
    id: 'doc2', parentId: null, title: '悬空图文档',
    content: { type: 'doc', content: [{ type: 'image', attrs: { imageId: 'ghost1234' } }] },
    textContent: '', sortOrder: 0, createdAt: 1, updatedAt: 1,
  }]));
  paths.danglingRef = join(tmpDir, 'bad-dangling-ref.zip');
  writeFileSync(paths.danglingRef, await z5.generateAsync({ type: 'nodebuffer' }));

  return paths;
}

async function runErrors() {
  const { context, page, errors } = await makeContext();
  try {
    const base = await page.evaluate(async () => {
      const ws = await import('/src/services/workspace.ts');
      const f = await ws.createFolder(null, '基线目录');
      const d = await ws.createDocument(null, '基线文档');
      return { f: f.id, d: d.id };
    });
    const before = await snapshot(page);
    const bad = await makeBadZips();

    await openImport(page);
    const cases = [
      ['notZip', '不是有效的 ZIP'],
      ['noManifest', '缺少 manifest.json'],
      ['highVersion', '版本 v99'],
      ['missingImage', '缺少图片文件'],
      ['danglingRef', '引用的图片缺失'],
    ];
    for (const [key, keyword] of cases) {
      await uploadZip(page, bad[key]);
      const msg = await waitImportError(page, keyword);
      check(`异常备份被拒绝：${keyword}`, msg.includes(keyword), msg);
      const now = await snapshot(page);
      const unchanged =
        now.folders.length === before.folders.length &&
        now.documents.length === before.documents.length &&
        now.images.length === before.images.length &&
        now.folders.some((f) => f.id === base.f) && now.documents.some((d) => d.id === base.d);
      check(`「${keyword}」拒绝后数据库保持不变（无半套数据）`, unchanged,
        `folders=${now.folders.length} docs=${now.documents.length} images=${now.images.length}`);
    }
    await page.locator('.import-modal .modal-actions .btn-ghost:has-text("取消")').click();
    await page.locator('.import-modal').waitFor({ state: 'hidden', timeout: 5000 });
    check('场景 C 浏览器控制台无未预期 error', errors.length === 0, errors.slice(0, 3).join(' | '));
  } catch (err) {
    check('场景 C（异常校验）未抛出异常', false, err?.stack?.split('\n').slice(0, 5).join(' / ') || String(err));
    await page.screenshot({ path: join(tmpDir, 'stage4-backup-c-error.png') }).catch(() => {});
  } finally {
    await context.close();
  }
}

/* ============================ 场景 D：设置偏好持久化 ============================ */
async function setRange(page, index, value) {
  await page.locator('.settings-modal input[type="range"]').nth(index).evaluate((el, val) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(el, String(val));
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

async function runSettings() {
  const { context, page, errors } = await makeContext();
  try {
    await page.evaluate(async () => {
      const ws = await import('/src/services/workspace.ts');
      const { plainTextToDocJson } = await import('/src/utils/docContent.ts');
      const d = await ws.createDocument(null, '设置测试文档');
      await ws.saveDocumentContent(d.id, { title: '设置测试文档', content: plainTextToDocJson('字号行高偏好测试正文'), textContent: '字号行高偏好测试正文' });
    });
    await openDoc(page, '设置测试文档');

    await page.locator('button[aria-label="设置"]').click();
    await page.locator('.settings-modal').waitFor({ state: 'visible', timeout: 5000 });
    const privacy = await page.locator('.settings-privacy').textContent();
    check('设置弹窗说明数据仅存本地、不同步', privacy.includes('不会上传') && privacy.includes('不会自动同步'));
    check('全新环境设置默认字号/行高为 16px / 1.80（与数据库默认一致）',
      (await page.locator('.settings-row-value').nth(0).textContent()) === '16px' &&
      (await page.locator('.settings-row-value').nth(1).textContent()) === '1.80',
      `${await page.locator('.settings-row-value').nth(0).textContent()} / ${await page.locator('.settings-row-value').nth(1).textContent()}`);

    await setRange(page, 0, 18);
    await setRange(page, 1, 2);
    await page.waitForFunction(() => document.querySelectorAll('.settings-row-value')[0]?.textContent === '18px', null, { timeout: 3000 });
    check('滑块实时显示 18px / 2.00',
      (await page.locator('.settings-row-value').nth(0).textContent()) === '18px' &&
      (await page.locator('.settings-row-value').nth(1).textContent()) === '2.00');
    await sleep(450); // 防抖 250ms 落库
    await page.locator('.settings-modal button:has-text("完成")').click();
    await page.locator('.settings-modal').waitFor({ state: 'hidden', timeout: 5000 });

    const saved = await snapshot(page);
    check('字号/行高偏好写入 settings（18 / 2）',
      saved.settings[0]?.editorPrefs?.fontSize === 18 && saved.settings[0]?.editorPrefs?.lineHeight === 2,
      JSON.stringify(saved.settings[0]?.editorPrefs));

    await page.waitForFunction(() => getComputedStyle(document.querySelector('.ProseMirror')).fontSize === '18px', null, { timeout: 5000 });
    check('编辑器字号立即应用为 18px', true);

    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('.app');
    await page.waitForFunction(() => document.querySelector('.doc-title-input')?.value === '设置测试文档', null, { timeout: 8000 });
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.ProseMirror')).fontSize === '18px', null, { timeout: 8000 });
    check('刷新后字号偏好仍然生效（持久化）', true);
    check('场景 D 浏览器控制台无未预期 error', errors.length === 0, errors.slice(0, 3).join(' | '));
  } catch (err) {
    check('场景 D（设置）未抛出异常', false, err?.stack?.split('\n').slice(0, 5).join(' / ') || String(err));
    await page.screenshot({ path: join(tmpDir, 'stage4-backup-d-error.png') }).catch(() => {});
  } finally {
    await context.close();
  }
}

/* ============================ 执行 ============================ */
let zipPath = '';
let pngBuffer = null;
let ids = null;
try {
  ({ zipPath, pngBuffer, ids } = await runExportAndReplace());
} catch (err) {
  console.error('基础导出/恢复场景失败，后续合并场景依赖备份文件，终止：', err.message);
  await browser.close();
  process.exit(1);
}
await runMerge(zipPath, pngBuffer, ids);
await runErrors();
await runSettings();

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed；临时目录 ${tmpDir}`);
process.exit(failed.length ? 1 : 0);
