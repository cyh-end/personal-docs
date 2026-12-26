// 跨浏览器进程重启的持久化测试（对应验收：关闭浏览器重新打开后数据仍然存在）。
// 与普通 reload 用例不同：本脚本使用 launchPersistentContext 指定固定 userDataDir，
// 第一次启动完成「文档 + 正文 + 图片 + 文件夹」并保存后彻底关闭浏览器进程，
// 再用同一个 userDataDir 第二次启动，断言 IndexedDB 数据（含图片 Blob）原样恢复。
//
// 默认访问 dev server（http://localhost:5173/），可用 BASE_URL 指向 preview / 线上地址。
// 控制台 error 仅打印参考（dev 可能有开发态警告）；未捕获 pageerror 计入断言，
// 生产包的零 console.error 由 smoke-prod.mjs 严格覆盖。
import { chromium } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASE = process.env.BASE_URL || 'http://localhost:5173/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
};

const MARK = `重启持久化标记-${Date.now()}`;
const DOC_TITLE = '重启持久化文档';
const FOLDER_NAME = '重启文件夹';
const userDataDir = mkdtempSync(join(tmpdir(), 'pd-restart-'));

/** 用原生 IndexedDB API 只读整张表（dev 与 prod 都适用，不 import 源码）。 */
async function idbAll(page, storeName) {
  return page.evaluate(
    (name) =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open('personal-docs-db');
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(name, 'readonly');
          const rq = tx.objectStore(name).getAll();
          rq.onsuccess = () => resolve(rq.result);
          rq.onerror = () => reject(rq.error);
        };
      }),
    storeName,
  );
}

async function idbImageCheck(page) {
  return page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open('personal-docs-db');
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction('images', 'readonly');
          const rq = tx.objectStore('images').getAll();
          rq.onsuccess = () => {
            const rows = rq.result;
            resolve({
              count: rows.length,
              allBlob: rows.every((r) => r.blob instanceof Blob),
              size: rows.reduce((s, r) => s + (r.size ?? r.blob?.size ?? 0), 0),
              mime: rows[0]?.mimeType ?? '',
              id: rows[0]?.id ?? null,
            });
          };
          rq.onerror = () => reject(rq.error);
        };
      }),
  );
}

async function makePngBuffer(page) {
  const dataUrl = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 320;
    c.height = 200;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#0f766e';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 26px sans-serif';
    ctx.fillText('RESTART', 56, 112);
    return c.toDataURL('image/png');
  });
  return Buffer.from(dataUrl.split(',')[1], 'base64');
}

/** 持久化上下文偶发因上一进程锁未释放而启动失败，重试几次。 */
async function launchPersistent() {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await chromium.launchPersistentContext(userDataDir, {
        channel: 'chrome',
        headless: true,
        viewport: { width: 1440, height: 900 },
      });
    } catch (err) {
      lastErr = err;
      await sleep(1200);
    }
  }
  throw lastErr;
}

const firstPageErrors = [];
const secondPageErrors = [];
const firstConsoleErrors = [];
const secondConsoleErrors = [];

try {
  /* ---------------- 第一次启动：造数据并彻底关闭 ---------------- */
  const ctx1 = await launchPersistent();
  const page1 = ctx1.pages()[0] ?? (await ctx1.newPage());
  page1.on('pageerror', (e) => firstPageErrors.push(e.message));
  page1.on('console', (m) => {
    if (m.type() === 'error') firstConsoleErrors.push(m.text().split('\n')[0]);
  });

  await page1.goto(BASE, { waitUntil: 'networkidle' });
  await page1.waitForSelector('.app', { timeout: 10000 });

  // 先在根目录建文档（此时还没有任何文件夹，parentId 必然为 null）
  await page1.locator('.toolbar button:has-text("新建文档")').first().click();
  await page1.waitForFunction(() => document.querySelector('.doc-title-input')?.value === '无标题文档', null, { timeout: 5000 });
  await page1.locator('.doc-title-input').fill(DOC_TITLE);
  await page1.click('.ProseMirror');
  await page1.keyboard.type(MARK, { delay: 6 });
  await page1.waitForSelector('.save-status.saved', { timeout: 8000 });

  // 图片
  const png = await makePngBuffer(page1);
  await page1.setInputFiles('input.hidden-file-input[type="file"]', { name: 'restart.png', mimeType: 'image/png', buffer: png });
  await page1.waitForSelector('.doc-image-node img', { timeout: 8000 });
  await page1.waitForFunction(
    () => {
      const img = document.querySelector('.doc-image-node img');
      return img && img.complete && img.naturalWidth > 0;
    },
    null,
    { timeout: 8000 },
  );
  await page1.waitForSelector('.save-status.saved', { timeout: 8000 });

  // 再建一个根级文件夹（验证 folders 表同样跨进程持久化）
  await page1.locator('.toolbar button:has-text("新建文件夹")').first().click();
  await page1.waitForSelector('.tree-rename-input', { timeout: 5000 });
  await page1.locator('.tree-rename-input').fill(FOLDER_NAME);
  await page1.locator('.tree-rename-input').press('Enter');
  await page1.locator('.tree-label', { hasText: FOLDER_NAME }).first().waitFor({ timeout: 5000 });

  await sleep(700); // 确保 Dexie 事务与 IndexedDB 落盘完成

  const img1 = await idbImageCheck(page1);
  const docs1 = await idbAll(page1, 'documents');
  const folders1 = await idbAll(page1, 'folders');
  const doc1 = docs1.find((d) => d.title === DOC_TITLE);
  const contentStr1 = JSON.stringify(doc1?.content ?? {});
  check(
    '首次会话：文件夹/文档/图片均写入 IndexedDB',
    folders1.some((f) => f.name === FOLDER_NAME) &&
      !!doc1 &&
      (doc1.textContent ?? '').includes(MARK) &&
      img1.count === 1 &&
      img1.allBlob &&
      img1.size > 0,
    `folders=${folders1.length} docs=${docs1.length} images=${img1.count} size=${img1.size}`,
  );
  check(
    '首次会话：正文引用图片 imageId 且未内嵌 base64',
    !!doc1 && !!img1.id && contentStr1.includes(img1.id) && !contentStr1.includes('data:image'),
    `imageId=${img1.id ? img1.id.slice(0, 8) : 'null'}`,
  );

  // 彻底关闭浏览器进程（persistent context.close 会关闭其浏览器）
  await ctx1.close();
  await sleep(1000);

  /* ---------------- 第二次启动：同一 userDataDir 验证恢复 ---------------- */
  const ctx2 = await launchPersistent();
  const page2 = ctx2.pages()[0] ?? (await ctx2.newPage());
  page2.on('pageerror', (e) => secondPageErrors.push(e.message));
  page2.on('console', (m) => {
    if (m.type() === 'error') secondConsoleErrors.push(m.text().split('\n')[0]);
  });

  await page2.goto(BASE, { waitUntil: 'networkidle' });
  await page2.waitForSelector('.app', { timeout: 10000 });

  const folderVisible = await page2.locator('.tree-label', { hasText: FOLDER_NAME }).first().isVisible().catch(() => false);
  check('关闭浏览器重开后：文件夹仍在目录树中', folderVisible);

  const docRow = page2.locator('.tree-label', { hasText: DOC_TITLE }).first();
  await docRow.waitFor({ timeout: 8000 });
  check('关闭浏览器重开后：文档仍在目录树中', await docRow.isVisible());

  await docRow.click();
  await page2.waitForSelector('.ProseMirror', { timeout: 8000 });
  await page2.waitForFunction(
    (mark) => (document.querySelector('.ProseMirror')?.innerText ?? '').includes(mark),
    MARK,
    { timeout: 8000 },
  );
  check('关闭浏览器重开后：文档正文完整恢复', true);

  await page2.waitForSelector('.doc-image-node img', { timeout: 8000 });
  await page2.waitForFunction(
    () => {
      const img = document.querySelector('.doc-image-node img');
      return img && img.complete && img.naturalWidth > 0;
    },
    null,
    { timeout: 8000 },
  );
  check('关闭浏览器重开后：图片正常解码显示', true);

  const img2 = await idbImageCheck(page2);
  const docs2 = await idbAll(page2, 'documents');
  const doc2 = docs2.find((d) => d.title === DOC_TITLE);
  check(
    '关闭浏览器重开后：IndexedDB 中图片 Blob 与正文引用仍在',
    img2.count === 1 && img2.allBlob && img2.size > 0 && !!doc2 && (doc2.textContent ?? '').includes(MARK),
    `images=${img2.count} size=${img2.size} mime=${img2.mime}`,
  );

  check('首次会话无未捕获 pageerror', firstPageErrors.length === 0, firstPageErrors.slice(0, 3).join(' | '));
  check('重开后会话无未捕获 pageerror', secondPageErrors.length === 0, secondPageErrors.slice(0, 3).join(' | '));
  console.log(`  ℹ️ 首次会话 console.error ${firstConsoleErrors.length} 条，重开会话 ${secondConsoleErrors.length} 条（dev 开发态警告不影响断言）`);
  for (const [tag, list] of [['首次', firstConsoleErrors], ['重开', secondConsoleErrors]]) {
    for (const text of list.slice(0, 5)) console.log(`     [console.error:${tag}] ${text.slice(0, 220)}`);
  }

  await ctx2.close();
} catch (err) {
  check('跨重启持久化脚本未抛出异常', false, err?.stack?.split('\n').slice(0, 5).join(' / ') || String(err));
} finally {
  rmSync(userDataDir, { recursive: true, force: true });
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
