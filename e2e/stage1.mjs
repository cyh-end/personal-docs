/**
 * 阶段一冒烟测试：基础框架 + Dexie + 目录树。
 * 用本机已安装的 Google Chrome（channel: chrome），独立临时 profile，不影响用户浏览器。
 * 运行：node e2e/stage1.mjs
 */
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SHOT_DIR = resolve(__dirname, 'screenshots');
mkdirSync(SHOT_DIR, { recursive: true });

const BASE = process.env.BASE_URL || 'http://localhost:5173/';
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
}

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--no-first-run', '--no-default-browser-check'],
});
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  locale: 'zh-CN',
});
const page = await context.newPage();

const consoleErrors = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') consoleErrors.push(msg.text());
});
page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));

try {
  await page.goto(BASE, { waitUntil: 'networkidle' });

  // 1. 初始空状态
  await page.waitForSelector('.app', { timeout: 10000 });
  check('应用外壳渲染', await page.locator('.app').isVisible());
  check('品牌名显示', (await page.locator('.brand-name').innerText()).includes('Personal Docs'));
  check('空目录提示出现', await page.locator('.tree-empty').isVisible());
  await page.screenshot({ path: resolve(SHOT_DIR, 'stage1-01-empty.png') });

  // 2. 新建文件夹（阶段二起创建后进入内联重命名，回车提交默认名）
  await page.locator('.toolbar button:has-text("新建文件夹")').click();
  await page.waitForSelector('.tree-rename-input');
  await page.locator('.tree-rename-input').press('Enter');
  await page.waitForSelector('.tree-row.is-folder:has-text("新建文件夹")');
  check('新建文件夹出现在目录树', true);

  // 3. 新建文档
  await page.locator('.toolbar button:has-text("新建文档")').click();
  await page.waitForSelector('.doc-title-input');
  check('新建文档后右侧显示标题输入框', (await page.locator('.doc-title-input').inputValue()) === '无标题文档');
  check('目录树出现文档节点', await page.locator('.tree-row.is-doc').count() === 1);

  // 4. 再建一个文件夹，用于展开/收起
  await page.locator('.toolbar button:has-text("新建文件夹")').click();
  await page.waitForSelector('.tree-rename-input');
  await page.locator('.tree-rename-input').press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('.tree-row.is-folder').length === 2);
  check('第二个文件夹创建成功', true);

  // 5. 展开 / 收起文件夹（空文件夹显示提示）
  const firstFolder = page.locator('.tree-row.is-folder').first();
  await firstFolder.click();
  await page.waitForSelector('.tree-empty-folder');
  check('点击文件夹可展开（空文件夹提示）', (await page.locator('.tree-empty-folder').count()) === 1);
  await firstFolder.click();
  await page.waitForSelector('.tree-empty-folder', { state: 'detached' });
  check('再次点击可收起', true);

  // 6. 选中文档
  await page.locator('.tree-row.is-doc .tree-label').click();
  await page.waitForSelector('.tree-row.is-doc.is-selected');
  check('点击文档出现选中态', await page.locator('.tree-row.is-doc.is-selected').count() === 1);
  await page.screenshot({ path: resolve(SHOT_DIR, 'stage1-02-selected.png') });

  // 7. 侧栏拖拽调宽
  const sidebar = page.locator('.sidebar');
  const before = (await sidebar.boundingBox()).width;
  const resizer = page.locator('.resizer');
  const rb = await resizer.boundingBox();
  await page.mouse.move(rb.x + rb.width / 2, rb.y + rb.height / 2);
  await page.mouse.down();
  await page.mouse.move(rb.x + rb.width / 2 + 70, rb.y + rb.height / 2, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  const after = (await sidebar.boundingBox()).width;
  check('拖拽分隔条可加宽侧栏', after > before + 40, `${Math.round(before)} -> ${Math.round(after)}`);
  await page.screenshot({ path: resolve(SHOT_DIR, 'stage1-03-resized.png') });

  // 8. 刷新后数据与选中态持久化（IndexedDB）
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('.tree-row');
  const folderCount = await page.locator('.tree-row.is-folder').count();
  const docCount = await page.locator('.tree-row.is-doc').count();
  check('刷新后文件夹仍在（IndexedDB）', folderCount === 2, `folders=${folderCount}`);
  check('刷新后文档仍在（IndexedDB）', docCount === 1, `docs=${docCount}`);
  await page.waitForSelector('.doc-title-input', { timeout: 5000 });
  check('刷新后恢复上次打开的文档', (await page.locator('.doc-title-input').inputValue()) === '无标题文档');
  await page.screenshot({ path: resolve(SHOT_DIR, 'stage1-04-reloaded.png') });

  // 9. 展开状态持久化：展开第一个文件夹后刷新
  await page.locator('.tree-row.is-folder').first().click();
  await page.waitForSelector('.tree-empty-folder');
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('.tree-row');
  await page.waitForSelector('.tree-empty-folder', { timeout: 5000 });
  check('刷新后文件夹展开状态保留', await page.locator('.tree-empty-folder').isVisible());

  check('浏览器控制台无 error', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));
} catch (err) {
  check('测试流程未抛异常', false, err.stack || String(err));
  await page.screenshot({ path: resolve(SHOT_DIR, 'stage1-error.png'), fullPage: true }).catch(() => {});
} finally {
  await context.close();
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
