// 生产构建（vite preview）冒烟：不 import /src 源码，全部走 UI + 原生 IndexedDB。
// 目的：1) 验证 dist 产物在生产模式可完整跑通 文档/富文本/图片持久化/刷新恢复；
//       2) 佐证 flushSync 警告仅为 React18 开发态噪音，生产包不输出。
import { chromium } from '@playwright/test';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BASE = process.env.BASE_URL || 'http://localhost:4173';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
};

/** 用原生 IndexedDB API 只读整张表（生产包没有 /src 模块可 import）。 */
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

/** 在浏览器侧校验 images 表的 Blob（Blob 不宜跨 evaluate 边界判断 instanceof）。 */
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
              size: rows[0]?.size ?? 0,
              mimeType: rows[0]?.mimeType ?? '',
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
    ctx.fillStyle = '#2563eb';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 28px sans-serif';
    ctx.fillText('PROD IMAGE', 40, 110);
    return c.toDataURL('image/png');
  });
  return Buffer.from(dataUrl.split(',')[1], 'base64');
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  permissions: ['clipboard-read', 'clipboard-write'],
});
const page = await context.newPage();
const messages = [];
const pageErrors = [];
page.on('console', (m) => messages.push({ type: m.type(), text: m.text() }));
page.on('pageerror', (e) => pageErrors.push(e.message));

try {
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForSelector('.app', { timeout: 8000 });
  check('生产包加载并渲染 .app', true);

  // 新建文档
  await page.locator('.toolbar button:has-text("新建文档")').first().click();
  await page.waitForFunction(() => document.querySelector('.doc-title-input')?.value === '无标题文档', null, { timeout: 5000 });
  await page.locator('.doc-title-input').fill('生产冒烟文档');
  await page.click('.ProseMirror');
  await page.keyboard.type('生产包正文内容', { delay: 8 });
  await page.waitForSelector('.save-status.saved', { timeout: 8000 });
  check('新建+输入并自动保存（已保存状态）', true);

  // 上传图片（工具栏 input）
  const png = await makePngBuffer(page);
  await page.setInputFiles('input.hidden-file-input[type="file"]', {
    name: 'prod.png',
    mimeType: 'image/png',
    buffer: png,
  });
  await page.waitForSelector('.doc-image-node img', { timeout: 8000 });
  await page.waitForFunction(
    () => {
      const img = document.querySelector('.doc-image-node img');
      return img && img.complete && img.naturalWidth > 0;
    },
    null,
    { timeout: 8000 },
  );
  await page.waitForSelector('.save-status.saved', { timeout: 8000 });
  check('图片经工具栏插入并正常解码显示', true);

  // 原生 IDB 校验：images 表 1 条 Blob；documents 正文只存 imageId 引用
  await sleep(400);
  const imageMeta = await idbImageCheck(page);
  const docs = await idbAll(page, 'documents');
  const doc = docs.find((d) => d.title === '生产冒烟文档');
  const contentStr = JSON.stringify(doc?.content ?? {});
  check('images 表存 1 条 Blob', imageMeta.count === 1 && imageMeta.allBlob && imageMeta.size > 0, `count=${imageMeta.count} blob=${imageMeta.allBlob} size=${imageMeta.size} mime=${imageMeta.mimeType}`);
  check('正文 JSON 引用 imageId 且未内嵌 base64', !!doc && contentStr.includes(imageMeta.id) && !contentStr.includes('data:image'), '');

  // 刷新恢复
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('.ProseMirror', { timeout: 8000 });
  await page.waitForFunction(
    () => (document.querySelector('.ProseMirror')?.innerText ?? '').includes('生产包正文内容'),
    null,
    { timeout: 8000 },
  );
  await page.waitForSelector('.doc-image-node img', { timeout: 8000 });
  await page.waitForFunction(
    () => {
      const img = document.querySelector('.doc-image-node img');
      return img && img.complete && img.naturalWidth > 0;
    },
    null,
    { timeout: 8000 },
  );
  const imageMetaAfter = await idbImageCheck(page);
  check('刷新后正文与图片均恢复显示', imageMetaAfter.count === 1 && imageMetaAfter.allBlob, `images=${imageMetaAfter.count} blob=${imageMetaAfter.allBlob}`);

  // 控制台检查
  const flushSync = messages.filter((m) => m.text.includes('flushSync'));
  const errors = messages.filter((m) => m.type === 'error');
  const warnings = messages.filter((m) => m.type === 'warning');
  check('生产包不输出 flushSync 开发态警告', flushSync.length === 0, `flushSync=${flushSync.length}`);
  check('生产包无 pageerror', pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '));
  check('生产包无 console.error', errors.length === 0, errors.slice(0, 3).map((e) => e.text).join(' || '));
  console.log(`  ℹ️ 控制台 warning 共 ${warnings.length} 条：`);
  for (const w of warnings.slice(0, 8)) console.log(`     [warn] ${w.text.slice(0, 160)}`);
} catch (err) {
  check('冒烟脚本未抛异常', false, err?.stack?.split('\n').slice(0, 3).join(' / ') || String(err));
  await page.screenshot({ path: resolve(__dirname, 'screenshots', 'preview-smoke-error.png') }).catch(() => {});
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
